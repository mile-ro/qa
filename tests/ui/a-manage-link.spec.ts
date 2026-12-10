import type { Page } from "@playwright/test";
import { Actor, newOwner, tokenOf } from "../support/api";
import { createMapUI, expect, recordApi, test } from "../support/ui";
import {
  blockClipboard, browserSession, formAlert, gotoC09, ownerHeader, ownerInBrowser, ownerOfMap, pasteManage, userIdOf,
} from "../support/a-helpers";

const sheetOf = (page: Page) => page.getByRole("dialog", { name: "관리 링크 저장" });
const recoveredToast = (page: Page) => page.getByText("내 마일맵을 찾았어요");
const OPEN_ERR = "열 수 없는 링크예요. 가장 최근에 받은 링크인지 확인해 주세요";

/** 지금 브라우저 쿠키가 이 마일맵 주인 것인지 */
async function expectOwnerOf(page: Page, milemapId: string) {
  expect(userIdOf(await browserSession(page.context())), "브라우저 세션이 원래 주인 사용자여야 함").toBe(ownerOfMap(milemapId));
}

/** C03 메뉴 → 관리 링크 새로 받기 → 확인 대화상자 */
async function openRenewDialog(page: Page) {
  await page.getByRole("button", { name: "내 마일맵 메뉴" }).click();
  await page.getByRole("button", { name: /관리 링크 새로 받기/ }).click();
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toBeVisible();
  return dlg;
}

test.describe("관리 링크 저장 C00 (화면)", () => {
  test("[TC-036] 「링크만 복사」 → /m/ 관리 링크 복사 · 완료 안내 · 지도로, /c/ 와 구분", async ({ page, context, api }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await createMapUI(page, "민지");
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "링크만 복사" }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText("관리 링크 복사 완료")).toBeVisible();
    await expect(page).toHaveURL(/\/map$/);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/\/m\/[A-Za-z0-9_-]{20,}$/);
    const me = await api.me();
    const map = await api.getMap(me.body.milemapId);
    expect(map.body.shareUrl).toContain("/c/");
    expect(copied).not.toBe(map.body.shareUrl);
    expect(copied).not.toContain("/c/");
  });

  test("[TC-038] 카카오 공유를 못 열면 링크를 복사하고 안내, 시트는 남아 직접 닫는다", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("**/kakao_js_sdk/**", (r) => r.abort());
    await createMapUI(page, "민지");
    const sheet = sheetOf(page);
    const shown = ((await sheet.getByText(/\/m\//).first().textContent()) ?? "").trim();
    await sheet.getByRole("button", { name: "카카오톡 나에게 보내기" }).click();
    await expect(sheet.getByRole("status")).toHaveText(/카톡을 열지 못해 링크를 복사했어요/);
    await expect(sheet).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/\/m\/[A-Za-z0-9_-]{20,}$/);
    expect(copied.endsWith(shown.split("/m/")[1])).toBe(true);
    await sheet.getByRole("button", { name: "닫기" }).click();
    await expect(sheet).toBeHidden();
  });

  test("[TC-039] 복사가 모두 막히면 성공 표시 없이 시트에 남고, 수동 복사 경로가 보인다", async ({ page }) => {
    await blockClipboard(page);
    await createMapUI(page, "민지");
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    // 복사 전 Esc · 딤 → 닫히지 않음
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("alert")).toHaveText(/먼저 링크를 저장해 주세요/);
    // 복사 실패
    await sheet.getByRole("button", { name: "링크만 복사" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(/복사가 안 되는 브라우저예요. 위 링크를 길게 눌러 복사해 주세요/);
    await expect(page.getByText("관리 링크 복사 완료")).toHaveCount(0);
    await expect(sheet.getByText(/\/m\/[A-Za-z0-9_-]{20,}/)).toBeVisible(); // 원문 링크(길게 눌러 복사)
    // 복사 실패 뒤 Esc · 딤으로 닫기 시도 → 원문을 잃지 않게 시트에 남아야 함
    await page.keyboard.press("Escape");
    await expect(sheet, "복사 실패 뒤 Esc 로 시트가 닫혀 관리 링크 원문을 잃음").toBeVisible({ timeout: 2_000 });
    await page.mouse.click(195, 40);
    await expect(sheet, "복사 실패 뒤 딤 클릭으로 시트가 닫혀 관리 링크 원문을 잃음").toBeVisible({ timeout: 2_000 });
  });

  test("[TC-040] C00 에서 복사 전 새로고침 → 빈 링크 없이 지도 + 새로 받기 안내", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await createMapUI(page, "민지");
    await expect(sheetOf(page)).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByText("관리 링크를 새로 받아 두세요. 메뉴에서 받을 수 있어요")).toBeVisible();
    await expect(sheetOf(page)).toBeHidden();
    await expect(ownerHeader(page, "민지")).toBeVisible();
    // 메뉴에서 새로 받을 수 있음
    const dlg = await openRenewDialog(page);
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    const sheet = sheetOf(page);
    await expect(sheet.getByText("새 관리 링크, 꼭 챙겨요")).toBeVisible();
    await expect(sheet.getByText(/\/m\/[A-Za-z0-9_-]{20,}/)).toBeVisible();
  });
});

test.describe("관리 링크로 되찾기 C09·C10 (화면)", () => {
  test("[TC-041] 쿠키 없는 브라우저에서 /m/ 링크 → 같은 지도를 주인으로, 안내 한 번", async ({ page }) => {
    const { map, token } = await newOwner("민지");
    const log = recordApi(page);
    await page.goto(`/m/${token}`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(ownerHeader(page, "민지")).toBeVisible();
    await expect(recoveredToast(page)).toHaveCount(1);
    await expectOwnerOf(page, map.milemapId);
    expect(log.filter((r) => r.method === "POST" && /\/api\/(sessions|milemaps)$/.test(r.url)), "새 사용자 · 새 지도 요청 없음").toHaveLength(0);
    await page.reload();
    await expect(ownerHeader(page, "민지")).toBeVisible();
    await page.waitForTimeout(800);
    await expect(recoveredToast(page), "복구 안내는 한 번만").toHaveCount(0);
  });

  test("[TC-042] C09 에 관리 링크 전체 URL 붙여넣기 → 같은 지도 · 유효 세션", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    await gotoC09(page);
    await pasteManage(page, map.manageUrl);
    await expect(recoveredToast(page)).toBeVisible();
    await expect(ownerHeader(page, "민지")).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
    await expectOwnerOf(page, map.milemapId);
  });

  test("[TC-043] 채팅 문구가 앞뒤로 붙은 관리 링크 → 같은 지도", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    await gotoC09(page);
    await pasteManage(page, `보관해 주세요 ${map.manageUrl}.고마워요`);
    await expect(recoveredToast(page)).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-044] 스킴 없는 주소 · 토큰만 입력 → 둘 다 같은 지도", async ({ page, api, context }) => {
    const { map, token } = await newOwner("민지");
    for (const input of [map.manageUrl.replace(/^https?:\/\//, ""), token]) {
      await context.clearCookies();
      await gotoC09(page);
      await pasteManage(page, input);
      await expect(recoveredToast(page), `입력 ${input.slice(0, 30)}…`).toBeVisible();
      expect((await api.me()).body.milemapId).toBe(map.milemapId);
    }
  });

  test("[TC-045] 앞뒤 공백 · ?qa=1#notes 가 붙은 주소 → 쿼리 · 프래그먼트 빼고 복구", async ({ page, api }) => {
    const { map, token } = await newOwner("민지");
    const sent: any[] = [];
    page.on("request", (r) => { if (r.url().endsWith("/api/milemaps/sessions")) sent.push(r.postDataJSON()); });
    await gotoC09(page);
    await pasteManage(page, `   ${map.manageUrl}?qa=1#notes   `);
    await expect(recoveredToast(page)).toBeVisible();
    expect(sent[0]).toEqual({ token });
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-046] 한 메시지에 옛 링크 → 새 링크 순서 → 마지막(새) 링크로 성공", async ({ page, api }) => {
    const { a, map } = await newOwner("민지");
    const renewed = await a.renewLink(map.milemapId);
    await gotoC09(page);
    await pasteManage(page, `옛 링크 ${map.manageUrl} 이고 새 링크는 ${renewed.body.manageUrl} 이에요`);
    await expect(recoveredToast(page)).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-047] 친구용 /c/ 공유 링크 → 전용 안내, 주인 세션 없음", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    const log = recordApi(page);
    await gotoC09(page);
    await pasteManage(page, map.shareUrl);
    await expect(formAlert(page)).toHaveText(/친구에게 보내는 공유 링크예요/);
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toHaveValue(map.shareUrl);
    expect(log.filter((r) => r.url.endsWith("/api/milemaps/sessions"))).toHaveLength(0);
    const me = await api.me();
    expect(me.status === 401 || me.body.milemapId === null).toBe(true);
  });

  test("[TC-048] 빈값 · 공백 · 「안녕하세요」 → 유효한 관리 링크가 필요하다는 안내, 폼 유지", async ({ page }) => {
    const log = recordApi(page);
    await gotoC09(page);
    for (const [input, msg] of [["", /관리 링크를 붙여넣어 주세요/], ["   ", /관리 링크를 붙여넣어 주세요/], ["안녕하세요", /관리 링크가 아닌 것 같아요/]] as const) {
      await pasteManage(page, input);
      await expect(formAlert(page), `입력 ${JSON.stringify(input)}`).toHaveText(msg);
      await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    }
    expect(log.filter((r) => r.url.endsWith("/api/milemaps/sessions"))).toHaveLength(0);
  });

  test("[TC-049] 잘린 % 주소 → 예외 없이 열 수 없다는 안내, 이후 정상 링크로 복구", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await gotoC09(page);
    for (const input of ["https://milero.kr/m/qa-example%", "https://milero.kr/m/%E0%A4%A"]) {
      await pasteManage(page, input);
      await expect(formAlert(page), input).toHaveText(new RegExp(`${OPEN_ERR.slice(0, 12)}|관리 링크가 아닌 것 같아요`));
      await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    }
    await pasteManage(page, map.manageUrl);
    await expect(recoveredToast(page)).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
    expect(errors).toEqual([]);
  });

  test("[TC-050] 메뉴에서 교체 → 새 프로필에서 옛 링크는 C10-b, 새 링크는 같은 지도", async ({ page, context, browser }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { map, token: oldToken } = await ownerInBrowser(page, "민지");
    await page.goto("/map");
    const dlg = await openRenewDialog(page);
    await expect(dlg.getByText("옛 링크는 바로 막혀요")).toBeVisible();
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    const sheet = sheetOf(page);
    await expect(sheet.getByText("새 관리 링크, 꼭 챙겨요")).toBeVisible();
    const shown = ((await sheet.getByText(/\/m\//).first().textContent()) ?? "").trim();
    const newToken = shown.split("/m/")[1];
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(oldToken);
    await sheet.getByRole("button", { name: "링크만 복사" }).click();
    await expect(sheet).toBeHidden();

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ko-KR", baseURL: "http://localhost:3100" });
    const p2 = await ctx.newPage();
    await p2.goto(`/m/${oldToken}`);
    await expect(p2.getByRole("heading", { name: /만료된\s*링크예요/ })).toBeVisible();
    const r = await new Actor(p2.request).recover(oldToken);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("INVALID_MANAGE_TOKEN");
    await p2.goto(`/m/${newToken}`);
    await expect(p2).toHaveURL(/\/map$/);
    await expect(ownerHeader(p2, "민지")).toBeVisible();
    expect((await new Actor(p2.request).me()).body.milemapId).toBe(map.milemapId);
    await ctx.close();
  });

  test("[TC-051] A-1 에서 교체하면 A-2 브라우저는 C09 로 전환", async ({ page }) => {
    const { a: a1, map, token } = await newOwner("민지");
    await page.goto(`/m/${token}`);
    await expect(ownerHeader(page, "민지")).toBeVisible();
    expect((await a1.renewLink(map.milemapId)).status).toBe(201);
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: /이 기기엔\s*마일맵이 없어요/ })).toBeVisible();
    const me = await a1.me();
    expect(me.body.milemapId).toBe(map.milemapId);
  });

  test("[TC-052] 교체 취소 · 교체 실패 → 기존 링크 유지, 다시 시도 가능", async ({ page }) => {
    const { map, token } = await ownerInBrowser(page, "민지");
    await page.goto("/map");
    let dlg = await openRenewDialog(page);
    await dlg.getByRole("button", { name: "취소" }).click();
    await expect(dlg).toBeHidden();
    expect((await (await Actor.fresh()).recover(token)).status, "취소 뒤 기존 링크 유효").toBe(200);

    await page.route("**/api/milemaps/*/manage-link", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) }));
    dlg = await openRenewDialog(page);
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    await expect(page.getByText("새로 받지 못했어요. 다시 눌러 주세요")).toBeVisible();
    expect((await (await Actor.fresh()).recover(token)).status, "실패 뒤 기존 링크 유효").toBe(200);
    await page.unroute("**/api/milemaps/*/manage-link");
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    await expect(sheetOf(page).getByText("새 관리 링크, 꼭 챙겨요")).toBeVisible();
    void map;
  });

  test("[TC-055] B 쿠키가 있는 브라우저에서 A 관리 링크 → 세션이 A 로 바뀌어 A 지도만", async ({ page, api }) => {
    await ownerInBrowser(page, "비비");
    const bUser = userIdOf(await browserSession(page.context()));
    const { map, token } = await newOwner("민지");
    await page.goto(`/m/${token}`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(ownerHeader(page, "민지")).toBeVisible();
    await expect(ownerHeader(page, "비비")).toHaveCount(0);
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
    const now = userIdOf(await browserSession(page.context()));
    expect(now).not.toBe(bUser);
    expect(now).toBe(ownerOfMap(map.milemapId));
  });

  test("[TC-056] 첫 복구 요청 5xx → 입력과 오류가 남고 재시도로 같은 지도", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    let n = 0;
    await page.route("**/api/milemaps/sessions", (r) => (n++ === 0
      ? r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) })
      : r.continue()));
    await gotoC09(page);
    await pasteManage(page, map.manageUrl);
    await expect(formAlert(page)).toHaveText("열지 못했어요. 다시 눌러 주세요");
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toHaveValue(map.manageUrl);
    await page.getByRole("button", { name: "열기" }).click();
    await expect(recoveredToast(page)).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-058] 토큰 원문은 시트에서만: 다시 방문한 화면 · 사이트 저장소 · 응답에 없음", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const bodies: string[] = [];
    page.on("response", async (r) => {
      if (r.url().includes("/api/") && r.request().method() === "GET") bodies.push(await r.text().catch(() => ""));
    });
    await createMapUI(page, "민지");
    const sheet = sheetOf(page);
    const token = (((await sheet.getByText(/\/m\//).first().textContent()) ?? "").trim()).split("/m/")[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    await sheet.getByRole("button", { name: "링크만 복사" }).click();
    await expect(sheet).toBeHidden();
    await page.goto("/map");
    await expect(ownerHeader(page, "민지")).toBeVisible();
    expect(await page.content(), "다시 방문한 화면에 토큰").not.toContain(token);
    const storage = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
    expect(storage, "사이트 저장소에 토큰").not.toContain(token);
    const cookies = await context.cookies();
    expect(JSON.stringify(cookies)).not.toContain(token);
    expect(bodies.join("\n"), "GET 응답에 토큰").not.toContain(token);
  });

  test("[TC-059] 없는 43자 토큰 → 최신 링크 확인 안내, 같은 화면에서 올바른 링크로 재시도", async ({ page, api }) => {
    const { map } = await newOwner("민지");
    const statuses: number[] = [];
    page.on("response", (r) => { if (r.url().endsWith("/api/milemaps/sessions")) statuses.push(r.status()); });
    await gotoC09(page);
    await pasteManage(page, `https://milero.kr/m/${"Qa_" + "x".repeat(37) + "-9Z"}`);
    await expect(formAlert(page)).toHaveText(OPEN_ERR);
    expect(statuses).toEqual([404]);
    await pasteManage(page, map.manageUrl);
    await expect(recoveredToast(page)).toBeVisible();
    expect((await api.me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-060] 복구 API 는 본문 token 으로, 복구 후 주소에 토큰이 남지 않는다", async ({ page }) => {
    const { token } = await newOwner("민지");
    const reqs: { url: string; body: any }[] = [];
    page.on("request", (r) => { if (r.url().includes("/api/")) reqs.push({ url: r.url(), body: r.postDataJSON?.() ?? null }); });
    const navs: string[] = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && navs.push(f.url()));
    await page.goto(`/m/${token}`);
    await expect(ownerHeader(page, "민지")).toBeVisible();
    await expect(page).toHaveURL(/\/map$/);
    const rec = reqs.filter((r) => r.url.endsWith("/api/milemaps/sessions"));
    expect(rec).toHaveLength(1);
    expect(rec[0].body).toEqual({ token });
    expect(reqs.filter((r) => r.url.includes(token)), "API 주소에 토큰").toHaveLength(0);
    const after = navs.filter((u) => !u.includes("/m/"));
    expect(after.filter((u) => u.includes(token)), "복구 뒤 이동 주소에 토큰").toHaveLength(0);
    expect(page.url()).not.toContain(token);
  });

  test("[TC-231] 새 관리 링크 시트에서 복사하지 않고 뒤로 가기 → 새로 받아 두라는 안내 @webkit", async ({ page }) => {
    await ownerInBrowser(page, "민지");
    await page.goto("about:blank");
    await page.goto("/map");
    const dlg = await openRenewDialog(page);
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    await expect(sheetOf(page).getByText("새 관리 링크, 꼭 챙겨요")).toBeVisible();
    await page.goBack();
    await page.waitForTimeout(1000);
    if (!/\/map/.test(page.url())) await page.goto("/map"); // 사이트 밖으로 나갔으면 /map 다시 열기
    await expect(ownerHeader(page, "민지")).toBeVisible();
    const notice = page.getByText(/관리 링크를 새로 받아/);
    const sheetStill = sheetOf(page).getByText("새 관리 링크, 꼭 챙겨요");
    await expect
      .poll(async () => (await notice.isVisible()) || (await sheetStill.isVisible()), { message: "저장 안 한 새 링크 시트가 닫혔는데 「관리 링크를 새로 받아 두세요」 안내가 없음", timeout: 5_000 })
      .toBe(true);
  });
});

void tokenOf;
