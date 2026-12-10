import { Actor, newLetter, newOwner, upload } from "../support/api";
import { REGION } from "../support/env";
import { resetServerTime, setServerTime, sql } from "../support/infra";
import { arriveFromElsewhereFast, attachJson, fixtureBytes, gaEvents, kmsFailOneCall, stubGtag } from "../support/d-helpers";
import { expect, test } from "../support/ui";

/**
 * d 범위 중 12/25 개봉 뒤 서버 시각이 필요한 케이스. clock 프로젝트에서만(한 줄로) 돌려요.
 * 준비(편지 봉인)는 지금 시각(수집 중)에 하고, 그다음 서버 시각을 오픈 뒤로 옮겨요. 끝나면 꼭 되돌려요.
 * 주의: QA 시계는 8080 에만 붙어요. 8081(쓰기 제한 서버)은 못 옮겨서 TC-224 의 「제한 중 개봉 성공」은 여기서도 못 봐요
 *       (tests/api/d-ops.spec.ts 에서 열기가 429 없이 컨트롤러까지 닿는 것만 확인).
 */
const AFTER_OPEN = "2026-12-25T09:00:00+09:00";

test.afterEach(async () => {
  await resetServerTime();
});

/** 수집 중에 편지 n 통 봉인 → 서버 시각을 오픈 뒤로 */
async function arrived(n = 2, owner = "QA개봉", opts: { content?: string; region?: string } = {}) {
  await resetServerTime();
  const o = await newOwner(owner, REGION.마포구);
  const letters = [];
  for (let i = 0; i < n; i++) letters.push(await newLetter(o.map.milemapId, { content: opts.content ?? `개봉 QA ${i + 1}`, region: opts.region ?? REGION.해운대구, seal: true }));
  await setServerTime(AFTER_OPEN);
  return { ...o, letters };
}

/** 이 브라우저를 주인으로 */
async function ownerBrowser(page: import("@playwright/test").Page, token: string) {
  const me = new Actor(page.request, "owner-browser");
  expect((await me.recover(token)).status).toBe(200);
  return me;
}

test.describe("개봉 뒤 (서버 시각 이동)", () => {
  test("[TC-232] 편지 보기(C06)에서 브라우저 뒤로 가기: 뷰어만 닫히고 마일맵 화면에 남는다", async ({ page }) => {
    const { token } = await arrived(2, "QA뷰어뒤로");
    await ownerBrowser(page, token);
    await arriveFromElsewhereFast(page, "/map");
    await expect(page).toHaveURL(/\/map\/open/);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByRole("progressbar", { name: "읽은 편지" })).toBeVisible();
    await page.goBack({ waitUntil: "commit" }).catch(() => undefined);
    await page.waitForTimeout(1_000);
    expect(page.url(), "뷰어만 닫히고 /map 에 남아야 함 — LetterViewer 는 OpenPage.tsx 의 reading 상태라 history 항목이 없어 뒤로 가기가 이전 사이트로 나감").toMatch(/localhost:\d+\/map/);
    await expect(page.getByRole("progressbar", { name: "읽은 편지" })).toBeHidden();
    await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
  });

  test("[TC-235] (주인 지도) 개봉 뒤 핀 팝업에서 브라우저 뒤로 가기: 팝업만 닫히고 지도에 남는다", async ({ page }) => {
    // 지도는 주인 지역(마포)을 가운데 두고 열려서 먼 해운대 핀은 화면 밖(DOM 에도 없음)이에요. 주인과 같은 구에서 보낸 편지로
    const { token, letters } = await arrived(1, "QA팝업뒤로", { region: REGION.마포구 });
    const me = await ownerBrowser(page, token);
    for (const l of letters) expect((await me.open(l.letterId)).status).toBe(200); // 다 읽어서 OPENED → 지도
    const pin = page.getByRole("button", { name: `${letters[0].nickname} 편지 보기` });
    await page.goto("/map"); // 다 읽음(C07) → 「내 마일맵으로」 한 번 보면 다음부터 지도
    await page.getByRole("button", { name: "내 마일맵으로" }).click();
    await expect(pin).toBeVisible();
    await arriveFromElsewhereFast(page, "/map");
    await expect(pin).toBeVisible();
    await pin.click();
    const popup = page.getByRole("dialog", { name: "받은 편지" });
    await expect(popup).toBeVisible();
    await page.goBack({ waitUntil: "commit" }).catch(() => undefined);
    await page.waitForTimeout(1_000);
    expect(page.url(), "팝업만 닫히고 /map 에 남아야 함 — LetterPopup 은 MyMapPage.tsx rereadIds 상태라 history 항목이 없음").toMatch(/localhost:\d+\/map/);
    await expect(popup).toBeHidden();
  });

  test("[TC-212] (뷰어) 동작 줄이기에서도 편지 열기와 넘기기를 계속 쓸 수 있다", async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", baseURL: "http://localhost:3100" });
    const page = await ctx.newPage();
    await page.route("https://tiles.openfreemap.org/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    const { token } = await arrived(2, "QA동작뷰어");
    await ownerBrowser(page, token);
    await page.goto("/map/open");
    await page.getByRole("button", { name: "편지 열기" }).click();
    const progress = page.getByRole("progressbar", { name: "읽은 편지" });
    await expect(progress).toHaveAttribute("aria-valuenow", "1");
    const anim = await page.evaluate(() => [...document.querySelectorAll("*")].map((e) => getComputedStyle(e)).filter((s) => s.animationName !== "none" && parseFloat(s.animationDuration) > 0.01).length);
    expect(anim, "동작 줄이기면 0.01ms 넘는 애니메이션이 없어야 함").toBe(0);
    await page.keyboard.press("ArrowRight");
    await expect(progress).toHaveAttribute("aria-valuenow", "2");
    await ctx.close();
  });

  test("[TC-220] (개봉 왕복) 암호화 저장된 본문·사진 배치가 받는 사람 개봉에서 원래대로 복원된다", async () => {
    await resetServerTime();
    const o = await newOwner("QA암호개봉");
    const l = await newLetter(o.map.milemapId, { content: "QA-암호화-072", region: REGION.해운대구 });
    const up = await upload(l.b, l.letterId, "LETTER_PHOTO", fixtureBytes("snow.jpg"), "image/jpeg");
    const layout = { x: 0.1, y: 0.2, scale: 1.2 };
    expect((await l.b.patch(l.letterId, { photoKey: up.key, photoLayout: layout })).status).toBe(204);
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    expect(sql(`select letter_data::text from letters where letter_id = ${l.letterId}`)[0]).not.toContain("QA-암호화-072");
    await setServerTime(AFTER_OPEN);
    const r = await o.a.open(l.letterId);
    expect(r.status).toBe(200);
    expect(r.body.content).toBe("QA-암호화-072");
    expect(r.body.photo?.layout).toEqual(layout);
    expect(r.headers["cache-control"] ?? "", "[TC-222] 편지 열기 응답 no-store").toContain("no-store");
  });

  test("[TC-221] (개봉) 복호화 실패 시 성공으로 응답하지 않고, 정상화 뒤 같은 편지를 연다", async () => {
    const { a, letters } = await arrived(1, "QA복호실패", { content: "복호 QA" });
    const id = letters[0].letterId;
    const before = sql(`select letter_data::text, first_opened_at from letters where letter_id = ${id}`)[0];
    const inj = await kmsFailOneCall("Decrypt");
    const fail = await a.open(id);
    await inj.cleanup();
    expect(fail.status).toBeGreaterThanOrEqual(500);
    expect(fail.text).not.toContain("복호 QA");
    expect(sql(`select letter_data::text, first_opened_at from letters where letter_id = ${id}`)[0], "실패한 개봉이 암호문·연 시각을 바꾸면 안 됨").toBe(before);
    const ok = await a.open(id);
    expect(ok.status).toBe(200);
    expect(ok.body.content).toBe("복호 QA");
  });

  test("[TC-227] (개봉) 개봉 중 5xx 응답에 본문·스택이 없고 화면은 다시 시도 안내를 보인다", async ({ page }) => {
    const { token, letters } = await arrived(1, "QA개봉에러", { content: "QA-에러-072" });
    const me = await ownerBrowser(page, token);
    const inj = await kmsFailOneCall("Decrypt");
    const r = await me.open(letters[0].letterId);
    await inj.cleanup();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ code: "INTERNAL_ERROR", message: expect.any(String) });
    expect(r.text).not.toMatch(/QA-에러-072|Exception|at com\./);

    await page.route(/\/api\/letters\/\d+\/open$/, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "서버에 문제가 생겼습니다. 잠시 후 다시 시도해 주세요." }) }));
    await page.goto("/map/open");
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText(/다시/).first(), "다시 시도 안내").toBeVisible();
    expect(await page.content()).not.toContain(token);
  });
});

test.describe("개봉 GA 이벤트 (GA 켠 dev 서버 3110)", () => {
  test.use({ baseURL: "http://localhost:3110" });

  test("[TC-215] open_view, story_share, letter_open, open_all_read 가 대응 행동에 기록된다", async ({ page, context }) => {
    const up = await fetch("http://localhost:3110").then((r) => r.ok).catch(() => false);
    test.skip(!up, "GA 켠 dev 서버(3110)를 띄우고 돌려요 (tests/ui/d-ga.spec.ts 참고)");
    await stubGtag(page);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost:3110" });
    const { token } = await arrived(2, "QAGA개봉");
    await ownerBrowser(page, token);
    await page.goto("/map/open");
    await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
    await page.getByRole("button", { name: "스토리에 자랑하기" }).click();
    await page.getByRole("button", { name: "링크 복사" }).click();
    await expect(page.getByText("링크 복사 완료")).toBeVisible();
    await page.getByRole("button", { name: /닫기|뒤로/ }).first().click();
    await page.getByRole("button", { name: "편지 열기" }).click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: /2통,\s*다 읽었어요/ })).toBeVisible();
    const ev = await gaEvents(page);
    await attachJson("GA 이벤트", ev.map((h) => [h.name, h.params]));
    const count = (n: string) => ev.filter((h) => h.name === n).length;
    expect.soft(count("open_view"), "C05 진입마다 open_view").toBeGreaterThanOrEqual(1);
    expect.soft(ev.find((h) => h.name === "open_view")?.params?.letter_count).toBe(2);
    expect.soft(count("story_share")).toBe(1);
    expect.soft(count("letter_open"), "한 통씩 열 때마다").toBe(2);
    expect.soft(count("open_all_read")).toBe(1);
    expect(test.info().errors).toHaveLength(0);
  });
});
