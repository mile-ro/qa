import { Actor, newLetter, newOwner, upload } from "../support/api";
import { OPEN, REGION } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { expect, recordApi, test } from "../support/ui";
import { attachPhoto, avgColorOf, deliveriesOf, fixture, letterRow } from "../support/c-helpers";

/**
 * c 범위 중 서버 시각을 옮겨야 하는 케이스(12/25 개봉 · 0시 경계).
 * 서버 시계가 하나라 clock 프로젝트에서 한 줄로 돌려요. 끝나면 꼭 되돌려요.
 */
test.afterEach(async () => {
  await resetServerTime();
});

const AFTER_OPEN = "2026-12-25T00:01:00+09:00";
const PHOTO = (page: import("@playwright/test").Page) => page.getByRole("img", { name: "편지에 붙인 사진" });

/** 수집 중에 친구 B 가 사진 붙인 편지를 봉인 → 서버 시각을 오픈 뒤로 */
async function sealedWithPhoto(file = "grid.jpg", layout = { x: 0.2, y: 0.3, scale: 1.5 }) {
  await resetServerTime();
  const o = await newOwner("민지", REGION.마포구);
  const l = await newLetter(o.map.milemapId, { content: "열어 보세요", region: REGION.해운대구 });
  const key = await attachPhoto(l.b, l.letterId, file, "image/jpeg", layout);
  expect((await l.b.seal(l.letterId)).status).toBe(200);
  return { ...o, ...l, key };
}

/** 이 브라우저를 주인으로(관리 링크로 세션 받기) 만들고 C05 → C06 */
async function openViewerAsOwner(page: import("@playwright/test").Page, token: string) {
  const me = new Actor(page.request, "owner-browser");
  expect((await me.recover(token)).status).toBe(200);
  await page.goto("/map/open");
  await page.getByRole("button", { name: "편지 열기" }).click();
  return me;
}

test.describe("개봉 화면의 사진 (서버 시각 이동)", () => {
  test("[TC-119] 작성 때 저장한 사진 배치와 16:9 틀이 개봉 화면에서도 같다", async ({ page }) => {
    const { token } = await sealedWithPhoto("grid.jpg", { x: 0.2, y: 0.3, scale: 1.5 });
    await setServerTime(AFTER_OPEN);
    await openViewerAsOwner(page, token);
    await expect(PHOTO(page)).toBeVisible();
    const style = (await PHOTO(page).getAttribute("style")) ?? "";
    expect(style).toContain("object-position: 20% 30%");
    expect(style).toContain("scale(1.5)");
    // 편지지가 1.5도 기울어 있어(LetterPaper) boundingBox 는 기운 만큼 커져요. 변형 전 크기(offsetWidth/Height)로 비율을 봐요
    const ratio = await PHOTO(page).locator("..").evaluate((el: HTMLElement) => el.offsetWidth / el.offsetHeight);
    expect(Math.abs(ratio - 16 / 9), "16:9 틀").toBeLessThan(0.03);
  });

  test("[TC-120] 사진을 바꾼 편지는 개봉 때 새 사진(P2) 한 장만 보인다", async ({ page }) => {
    await resetServerTime();
    const o = await newOwner("민지");
    const l = await newLetter(o.map.milemapId, { content: "교체", region: REGION.해운대구 });
    await attachPhoto(l.b, l.letterId, "red.jpg");
    await l.b.deletePhoto(l.letterId);
    const p2 = await attachPhoto(l.b, l.letterId, "blue.jpg");
    await l.b.seal(l.letterId);
    await setServerTime(AFTER_OPEN);
    await openViewerAsOwner(page, o.token);
    await expect(PHOTO(page)).toHaveCount(1);
    const src = (await PHOTO(page).getAttribute("src"))!;
    expect(src).toContain(p2);
    const [r, , b] = await avgColorOf(page, src);
    expect(b).toBeGreaterThan(r);
  });

  test("[TC-121] 사진을 뺀 편지의 개봉 응답 photo 는 null 이고 본문은 남는다", async () => {
    await resetServerTime();
    const o = await newOwner("민지");
    const l = await newLetter(o.map.milemapId, { content: "사진 삭제 후 보존", region: REGION.해운대구 });
    await attachPhoto(l.b, l.letterId, "snow.jpg");
    expect((await l.b.deletePhoto(l.letterId)).status).toBe(204);
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    await setServerTime(AFTER_OPEN);
    const opened = await o.a.open(l.letterId);
    expect(opened.status).toBe(200);
    expect(opened.body.photo).toBeNull();
    expect(opened.body.content).toBe("사진 삭제 후 보존");
  });

  test("[TC-240] 스티커 뒤 트리로 바꿔 봉인한 편지는 개봉 응답·화면에 트리, 옛 스티커는 안 보임", async ({ page }) => {
    await resetServerTime();
    const o = await newOwner("민지");
    const l = await newLetter(o.map.milemapId, { content: "트리로", region: REGION.마포구 });
    const st = await upload(l.b, l.letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    await l.b.patch(l.letterId, { envelopeImageKey: st.key, envelopeDesign: "PHOTO" });
    await l.b.patch(l.letterId, { envelopeDesign: "TREE" });
    await l.b.seal(l.letterId);
    await setServerTime(AFTER_OPEN);
    await openViewerAsOwner(page, o.token);
    await expect(page.getByText("트리로")).toBeVisible();
    await expect(page.locator(`img[src*="${st.key}"]`), "개봉 화면에 옛 스티커 없음").toHaveCount(0);
    const opened = await o.a.open(l.letterId);
    expect(opened.body.envelopeDesign).toBe("TREE");
  });

  test("[TC-139] 4분 안에 다시 열면 응답을 재사용, 4분이 지나면 새로 받고, 사진이 계속 깨져도 편지는 남는다", async ({ page }) => {
    const { token, key } = await sealedWithPhoto("snow.jpg");
    await setServerTime(AFTER_OPEN);
    await page.clock.install(); // 프론트 캐시(staleTime 4분)는 브라우저 시계라 브라우저 시계를 옮겨요
    const log = recordApi(page);
    const opens = () => log.filter((r) => r.method === "POST" && /\/open$/.test(r.url)).length;
    await openViewerAsOwner(page, token);
    await expect(PHOTO(page)).toBeVisible();
    expect(opens()).toBe(1);
    const first = await PHOTO(page).getAttribute("src");

    // 4분 안: 닫았다 다시 열면 그대로
    await page.keyboard.press("Escape");
    await page.clock.fastForward("03:00");
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(PHOTO(page)).toBeVisible();
    expect(opens(), "신선한 응답 재사용").toBe(1);

    // 4분 넘음: 새로 받음. 읽기 주소 서명 시각(X-Amz-Date)은 서버의 실제 초 단위라, 같은 초에 다시 받으면 주소가 똑같아요.
    // 실제 시간도 1초 넘게 흘려서 새 응답이면 주소가 달라지게 해요
    await page.waitForTimeout(1_100);
    await page.keyboard.press("Escape");
    await page.clock.fastForward("02:00");
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect.poll(opens, { message: "오래된 응답은 새로 받음" }).toBe(2);
    await expect.poll(() => PHOTO(page).getAttribute("src")).not.toBe(first);

    // 5분 지난 읽기 주소: S3 가 만료로 거절 → 한 번 다시 열고, 계속 실패해도 편지(본문)는 남음
    await page.route(/s3\.localhost:4600/, (route) =>
      route.request().url().includes(key) ? route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, body: "Request has expired" }) : route.continue());
    await page.keyboard.press("Escape");
    await page.clock.fastForward("05:00");
    await page.getByRole("button", { name: "편지 열기" }).click();
    await page.waitForTimeout(3000);
    expect(opens(), "무한 재요청 없음").toBeLessThanOrEqual(4);
    await expect(page.getByText("열어 보세요"), "사진이 깨져도 편지 본문은 보임").toBeVisible();
    const usable = await PHOTO(page).evaluate((i: HTMLImageElement) => i.naturalWidth).catch(() => 0);
    expect(usable > 0 || (await PHOTO(page).count()) === 0, "기대: 사진 실패 시 대체 화면. 실제: 깨진 사진 이미지가 그대로 남음(fe src/shared/ui/RemoteImage.tsx 대체 그림 없음)").toBe(true);
  });
});

test.describe("0시 경계 봉인 (서버 시각 이동)", () => {
  test("[TC-157] 12/24 23:59:59 대 봉인은 성공, 12/25 00:00 봉인은 409 MAILBOX_CLOSED 이고 지도 수에 안 들어감", async () => {
    await resetServerTime();
    const o = await newOwner("민지");
    const l1 = await newLetter(o.map.milemapId, { content: "직전", region: REGION.해운대구 });
    const l2 = await newLetter(o.map.milemapId, { content: "정각", region: REGION.해운대구 });
    // 서버 시계는 설정한 시각부터 흘러서, .999 로 두면 요청이 닿을 때 이미 0시를 넘어요. 1초 전으로 두고 바로 보내요
    await setServerTime("2026-12-24T23:59:59.000+09:00");
    const before = await l1.b.seal(l1.letterId);
    expect(before.status, "자정 직전 봉인 성공").toBe(200);
    await setServerTime(OPEN);
    const at = await l2.b.seal(l2.letterId);
    expect(at.status).toBe(409);
    expect(at.body.code).toBe("MAILBOX_CLOSED");
    expect(letterRow(l2.letterId).status).toBe("DRAFT");
    expect(deliveriesOf(l2.letterId)).toHaveLength(0);
    expect((await o.a.getMap(o.map.milemapId)).body.letterCount, "실패한 초안은 지도 수에서 빠짐").toBe(1);
  });
});
