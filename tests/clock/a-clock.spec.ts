import { readFileSync } from "node:fs";
import path from "node:path";
import { Actor, newLetter, newOwner, upload } from "../support/api";
import { OPEN, REGION } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { expect, test } from "../support/ui";
import { ownerHeader, ownerInBrowser } from "../support/a-helpers";

/**
 * 서버 시각을 옮기는 a 범위 케이스. run.sh 에서 clock 프로젝트로 --workers=1 로 돌려요.
 * 시계는 설정한 시각부터 실제처럼 흘러서 「직전」은 1초 여유를 둬요(.999 로 두면 요청이 닿기 전에 경계를 넘어요).
 */
const FIXTURES = path.join(__dirname, "..", "..", "fixtures");
const AFTER_OPEN = "2026-12-25T00:00:05+09:00";
const COLLECTING = "2026-12-10T12:00:00+09:00";

test.afterEach(async () => {
  await resetServerTime();
});

async function freshWithSession() {
  const b = await Actor.fresh();
  await b.session();
  return b;
}

test("[TC-001] 두 사람의 기본 편지 여정: 정각 전 핀 1개 · 카운트다운, 정각 뒤 A 만 열고 C07", async ({ page }) => {
  await setServerTime(COLLECTING);
  const { a, map } = await ownerInBrowser(page, "민지", REGION.마포구);
  const { b, letterId } = await newLetter(map.milemapId, { content: "메리 크리스마스", region: REGION.해운대구, seal: true });

  // 정각 전: 봉인 핀 1개 + 카운트다운
  await page.goto("/map");
  await expect(ownerHeader(page, "민지")).toBeVisible();
  await expect(page.getByText("편지 1통")).toBeVisible();
  await expect(page.getByRole("timer")).toBeVisible();
  const before = await a.getMap(map.milemapId);
  expect(before.body.pins).toHaveLength(1);
  expect(before.body.pins[0].departureSigunguCode).toBe(REGION.해운대구);
  expect((await a.open(letterId)).body.code).toBe("NOT_YET_ARRIVED");

  // 정각 이후
  await setServerTime(AFTER_OPEN);
  const byB = await b.open(letterId);
  expect(byB.status, "보낸 사람 B 는 열 수 없음").toBe(403);
  expect(byB.text).not.toContain("메리 크리스마스");
  await page.goto("/map");
  await expect(page).toHaveURL(/\/map\/open/);
  await page.getByRole("button", { name: "편지 열기" }).click();
  await expect(page.getByText("메리 크리스마스").first()).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("heading", { name: /1통,\s*다 읽었어요/ })).toBeVisible();
});

test("[TC-002] 사진 · 누끼 · 관리 복구 여정: 같은 지도 · 편지 수, 스티커 핀, 개봉 화면에 사진 배치", async ({ page, browser }) => {
  await setServerTime(COLLECTING);
  const { a, map, token } = await newOwner("민지", REGION.마포구);
  const { b, letterId } = await newLetter(map.milemapId, { content: "사진 편지 QA", region: REGION.해운대구 });
  const snow = readFileSync(path.join(FIXTURES, "snow.jpg"));
  const portrait = readFileSync(path.join(FIXTURES, "portrait.png"));
  const photo = await upload(b, letterId, "LETTER_PHOTO", snow, "image/jpeg");
  expect(photo.put).toBe(200);
  const sticker = await upload(b, letterId, "ENVELOPE_IMAGE", portrait, "image/png");
  expect(sticker.put).toBe(200);
  const layout = { x: 0.1, y: 0.2, scale: 1.2 };
  expect((await b.patch(letterId, { photoKey: photo.key, photoLayout: layout, envelopeImageKey: sticker.key, envelopeDesign: "PHOTO" })).status).toBe(204);
  expect((await b.seal(letterId)).status).toBe(200);
  await a.dispose(); // A 쿠키 초기화

  // 별도 기기(쿠키 없는 브라우저)에서 관리 링크로 복구
  await page.goto(`/m/${token}`);
  await expect(ownerHeader(page, "민지")).toBeVisible();
  await expect(page.getByText("편지 1통")).toBeVisible();
  const owner = new Actor(page.request);
  const m = await owner.getMap(map.milemapId);
  expect(m.body.letterCount).toBe(1);
  expect(m.body.pins[0].envelopeDesign).toBe("PHOTO");
  expect(m.body.pins[0].envelopeImageUrl, "스티커가 지도 핀에").toBeTruthy();

  await setServerTime(AFTER_OPEN);
  // 화면으로 먼저 열어요(API 로 먼저 열면 1통뿐이라 OPENED → C07 이 떠서 「편지 열기」가 없어요)
  await page.goto("/map");
  await page.getByRole("button", { name: "편지 열기" }).click();
  await expect(page.getByText("사진 편지 QA").first()).toBeVisible();
  await expect(page.getByRole("img", { name: "편지에 붙인 사진" })).toBeAttached();
  const opened = await owner.open(letterId);
  expect(opened.status).toBe(200);
  expect(opened.body.content).toBe("사진 편지 QA");
  expect(opened.body.photo.layout).toEqual(layout);
  void browser;
});

test("[TC-025] 생성 허용 개시: 11/30 23:59:59 는 403 SEASON_CLOSED, 12/1 00:00 은 201", async () => {
  await setServerTime("2026-11-30T23:59:59.000+09:00");
  const r1 = await (await freshWithSession()).createMap("민지", REGION.마포구);
  expect(r1.status).toBe(403);
  expect(r1.body.code).toBe("SEASON_CLOSED");
  await setServerTime("2026-12-01T00:00:00.000+09:00");
  const r2 = await (await freshWithSession()).createMap("민지", REGION.마포구);
  expect(r2.status).toBe(201);
});

test("[TC-026] 생성 허용 종료: 12/24 23:59:59 는 201, 12/25 00:00 과 이후는 403 SEASON_CLOSED", async () => {
  await setServerTime("2026-12-24T23:59:59.000+09:00");
  const r1 = await (await freshWithSession()).createMap("민지", REGION.마포구);
  expect(r1.status).toBe(201);
  await setServerTime(OPEN);
  const r2 = await (await freshWithSession()).createMap("민지", REGION.마포구);
  expect(r2.status).toBe(403);
  expect(r2.body.code).toBe("SEASON_CLOSED");
  await setServerTime("2026-12-26T10:00:00+09:00");
  const r3 = await (await freshWithSession()).createMap("민지", REGION.마포구);
  expect(r3.status).toBe(403);
  expect(r3.body.code).toBe("SEASON_CLOSED");
});

test("[TC-057] 정각 이후 관리 링크 복구 → C05 까지 복구 안내 한 번, 편지 열기", async ({ page }) => {
  await setServerTime(COLLECTING);
  const { map, token } = await newOwner("민지", REGION.마포구);
  await newLetter(map.milemapId, { content: "정각 뒤 복구 QA", region: REGION.해운대구, seal: true });
  await setServerTime(AFTER_OPEN);
  const navs: string[] = [];
  page.on("framenavigated", (f) => f === page.mainFrame() && navs.push(f.url()));
  await page.goto(`/m/${token}`);
  await expect(page).toHaveURL(/\/map\/open$/);
  await expect(page.getByText("내 마일맵을 찾았어요")).toHaveCount(1);
  expect(navs.some((u) => u.includes("/map/open?recovered=1")), "C05 까지 복구 상태 전달").toBe(true);
  await page.getByRole("button", { name: "편지 열기" }).click();
  await expect(page.getByText("정각 뒤 복구 QA").first()).toBeVisible();
});
