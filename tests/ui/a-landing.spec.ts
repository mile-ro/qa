import { expireSessionByToken } from "../support/infra";
import { arriveFromElsewhere, expect, recordApi, test } from "../support/ui";
import { browserSession, ownerHeader, ownerInBrowser, userIdOf } from "../support/a-helpers";

const landingTitle = (page: import("@playwright/test").Page) => page.getByText(/크리스마스 자정/);
const nameBox = (page: import("@playwright/test").Page) => page.getByRole("textbox", { name: "내 이름" });

test.describe("랜딩·세션 (화면)", () => {
  test("[TC-003] 처음 방문: 랜딩 → 만들기 누르면 세션을 만들고 /start 이름 입력으로", async ({ page }) => {
    const api = recordApi(page);
    await page.goto("/");
    await expect(landingTitle(page)).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(nameBox(page)).toBeVisible();
    const sessions = api.filter((r) => r.method === "POST" && r.url.endsWith("/api/sessions"));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].status).toBe(201);
    expect(await browserSession(page.context())).toBeTruthy();
  });

  test("[TC-004] 세션만 있는 사용자: 랜딩 유지 → /start, 같은 익명 사용자 재사용", async ({ page, api }) => {
    expect((await api.session()).status).toBe(201);
    const before = userIdOf(await browserSession(page.context()));
    const log = recordApi(page);
    await page.goto("/");
    await expect(landingTitle(page)).toBeVisible();
    await page.waitForTimeout(800); // 랜딩이 다른 곳으로 튀지 않는지
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(nameBox(page)).toBeVisible();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/sessions") && r.status === 201), "새 사용자 발급(201) 없음").toHaveLength(0);
    expect(userIdOf(await browserSession(page.context()))).toBe(before);
  });

  test("[TC-005] 기존 주인이 / 에 오면 자기 마일섬(C03 · 카운트다운)으로", async ({ page }) => {
    const { map } = await ownerInBrowser(page, "민지");
    await page.goto("/");
    await expect(page).toHaveURL(/\/map$/);
    await expect(ownerHeader(page, map.name)).toBeVisible();
    await expect(page.getByText("편지 0통", { exact: true })).toBeVisible(); // 장식 창의 「편지 0통 · 누적 …」과 구분
    await expect(page.getByRole("timer")).toBeVisible(); // 수집 중 = 카운트다운
  });

  test("[TC-006] 쿠키 없는 주인이 「이미 있어요」 → /map 의 관리 링크 입력(C09)", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /이미 (마일섬이 )?있어요/ }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("heading", { name: /이 기기엔\s*마일섬이 없어요/ })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
  });

  test("[TC-007] 만들기 연속 탭: 세션 요청 · /start 이동 한 번만", async ({ page }) => {
    await page.route("**/api/sessions", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    const log = recordApi(page);
    const navs: string[] = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && navs.push(f.url()));
    await page.goto("/");
    const btn = page.getByRole("button", { name: "내 마일섬 만들기" });
    await btn.click();
    await btn.click({ timeout: 2000 }).catch(() => undefined);
    await expect(page).toHaveURL(/\/start$/);
    await page.waitForTimeout(1500);
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/sessions")), "세션 요청 수").toHaveLength(1);
    const historyLen = await page.evaluate(() => history.length);
    expect(navs.filter((u) => /\/start$/.test(u)).length, "/start 이동 수").toBeLessThanOrEqual(1);
    await page.goBack();
    await expect(page, `뒤로 한 번에 랜딩이어야 함(history ${historyLen})`).toHaveURL(/\/$/);
  });

  test("[TC-008] 랜딩으로 뒤로 간 뒤 만들기 다시 누르면 /start 로 @webkit", async ({ page }) => {
    await arriveFromElsewhere(page, "/");
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page).toHaveURL(/\/start$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(landingTitle(page)).toBeVisible();
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page, "뒤로 온 랜딩에서 만들기 버튼이 반응해야 함").toHaveURL(/\/start$/, { timeout: 8_000 });
    await expect(nameBox(page)).toBeVisible();
  });

  test("[TC-009] 첫 세션 요청 실패 → 안내, 다시 누르면 /start", async ({ page }) => {
    let failed = 0;
    await page.route("**/api/sessions", async (route) => {
      if (failed++ === 0) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) });
      return route.continue();
    });
    await page.goto("/");
    const btn = page.getByRole("button", { name: "내 마일섬 만들기" });
    await btn.click();
    await expect(page.getByText("시작하지 못했어요. 다시 눌러 주세요")).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await btn.click();
    await expect(page).toHaveURL(/\/start$/);
    await expect(nameBox(page)).toBeVisible();
  });

  test("[TC-011] 만료 세션 쿠키로 랜딩에서 만들기 → 새 세션 발급 후 /start", async ({ page, api }) => {
    await api.session();
    const old = await browserSession(page.context());
    expect(expireSessionByToken(old!)).toHaveLength(1);
    expect((await api.me()).status).toBe(401);
    const log = recordApi(page);
    await page.goto("/");
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page).toHaveURL(/\/start$/);
    expect(log.find((r) => r.method === "POST" && r.url.endsWith("/api/sessions"))?.status).toBe(201);
    const now = await browserSession(page.context());
    expect(now).not.toBe(old);
    expect((await api.me()).status).toBe(200);
  });

  test("[TC-013] 기존 주인이 /start 직접 진입 → 새 지도 없이 /map", async ({ page }) => {
    const { map } = await ownerInBrowser(page, "민지");
    const log = recordApi(page);
    await page.goto("/start");
    await expect(page).toHaveURL(/\/map$/);
    await expect(ownerHeader(page, map.name)).toBeVisible();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
  });
});
