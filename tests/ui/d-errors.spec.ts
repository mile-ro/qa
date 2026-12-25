import type { Page, Route } from "@playwright/test";
import { newOwner } from "../support/api";
import { collectPageErrors, fixture, report } from "../support/d-helpers";
import { expect, startWritingUI, test } from "../support/ui";

/** 주인 쿠키를 이 브라우저에 심고 마일섬을 만들어요 */
async function ownerInBrowser(api: import("../support/api").Actor, name = "QA주인") {
  await api.session();
  const r = await api.createMap(name);
  expect(r.status).toBe(201);
  return r.body as { milemapId: string; manageUrl: string; shareUrl: string };
}

/** 응답을 주지 않고 붙잡아 두는 route. 끝날 때 release() */
function holdRoutes() {
  const held: Route[] = [];
  return {
    handler: async (route: Route) => {
      held.push(route);
    },
    held,
    release: async () => {
      for (const r of held.splice(0)) await r.abort().catch(() => undefined);
    },
  };
}

/** 렌더 중 throw 를 끼워 넣는 장치. MyMapPage 가 렌더마다 부르는 useSearchParams().get("new") 에서 던져요 */
const installRenderFault = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { __qaFault?: string | null };
    const original = URLSearchParams.prototype.get;
    URLSearchParams.prototype.get = function (this: URLSearchParams, key: string) {
      const mode = w.__qaFault ?? sessionStorage.getItem("qa-fault");
      if (key === "new" && mode === "render") throw new Error("QA 렌더 오류 주입");
      if (key === "new" && mode === "chunk") {
        const e = new Error("Loading chunk 4242 failed. (QA 주입)");
        e.name = "ChunkLoadError";
        throw e;
      }
      return original.call(this, key);
    };
  });

test.describe("오류 화면·네트워크 복구", () => {
  test("[TC-198] 지도 조회가 15초 넘게 멈추면 유한 시간 안에 오류·재시도가 보이고, 정상 응답 뒤 복구된다", async ({ page }) => {
    test.setTimeout(120_000);
    const { map } = await newOwner("QA타임아웃");
    const hold = holdRoutes();
    const re = new RegExp(`/api/milemaps/${map.milemapId}$`);
    await page.route(re, hold.handler);
    const t0 = Date.now();
    await page.goto(`/c/${map.milemapId}`);
    const retry = page.getByRole("button", { name: "다시 불러오기" });
    await expect(retry).toBeVisible({ timeout: 45_000 });
    const elapsed = Date.now() - t0;
    report("지도 조회 멈춤 → 오류 화면", elapsed);
    await expect(page.getByText(/마일섬을\s*불러오지 못했어요/)).toBeVisible();
    expect(elapsed, "15초 제한 + 재시도 1번 안에 오류가 떠야 함").toBeLessThan(40_000);

    await page.unroute(re);
    await hold.release();
    await retry.click();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "QA타임아웃의 마일섬" })).toBeVisible();
  });

  test("[TC-199] 사진 업로드(PUT)가 120초 넘게 멈추면 업로드 중 상태가 풀리고 다시 첨부할 수 있다", async ({ page }) => {
    test.setTimeout(240_000);
    const { map } = await newOwner("QA업로드");
    const body = await startWritingUI(page, map.milemapId, "QA업로드");
    await body.fill("업로드 타임아웃 QA");
    const hold = holdRoutes();
    const putRe = /\/letters\/\d+\/photo\//;
    await page.route(putRe, (route) => (route.request().method() === "PUT" ? hold.handler(route) : route.continue()));

    const t0 = Date.now();
    await page.locator("input[type=file]").setInputFiles(fixture("snow.jpg"));
    await expect(page.getByRole("button", { name: /사진 올리는 중/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "사진 붙이기 (선택)" })).toBeVisible({ timeout: 150_000 });
    report("업로드 멈춤 → 업로드 중 해제", Date.now() - t0);
    await expect(page.getByText(/사진을 붙이지 못했어요|다시 골라/)).toBeVisible();

    await page.unroute(putRe);
    await hold.release();
    await page.locator("input[type=file]").setInputFiles(fixture("snow.jpg"));
    await expect(page.getByRole("img", { name: "편지에 붙인 사진" })).toBeVisible({ timeout: 30_000 });
  });

  test("[TC-200] 오프라인: 첫 지도 진입은 오류·다시 불러오기, 편지 저장은 실패 표시 후 복귀하면 다시 저장되고 작성 내용이 남는다", async ({ page, api, context }) => {
    test.setTimeout(120_000);
    // ① 첫 지도 진입: API 가 끊긴 상태(오프라인과 같은 net::ERR_INTERNET_DISCONNECTED)
    const mine = await ownerInBrowser(api, "QA오프라인");
    await page.route("**/api/**", (r) => r.abort("internetdisconnected"));
    await page.goto("/map");
    const reload = page.getByRole("button", { name: "다시 불러오기" });
    await expect(reload, "무한 로딩 대신 오류와 다시 불러오기").toBeVisible({ timeout: 40_000 });
    await page.unroute("**/api/**");
    await reload.click();
    await expect(page.getByRole("heading", { name: "QA오프라인의 마일섬" })).toBeVisible();

    // ② 편지 저장: 다른 사람(친구) 마일섬에 쓰는 중 오프라인
    const { map } = await newOwner("QA친구");
    expect(mine.milemapId).not.toBe(map.milemapId);
    await context.clearCookies();
    const body = await startWritingUI(page, map.milemapId, "QA친구");
    await body.fill("오프라인 첫 줄");
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    await context.setOffline(true);
    await body.fill("오프라인 중에 고친 본문");
    await expect(page.getByText("저장하지 못했어요")).toBeVisible({ timeout: 30_000 });
    await context.setOffline(false);
    await page.getByRole("button", { name: "다시 시도" }).click();
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    await expect(body).toHaveValue("오프라인 중에 고친 본문");
    const draft = await api.createLetter({ milemapId: map.milemapId });
    expect((await api.getLetter(draft.body.letterId)).body.content).toBe("오프라인 중에 고친 본문");
  });

  test("[TC-201] 5xx 응답에 메시지가 없어도(JSON null · 일반 텍스트) 런타임 오류 없이 한글 안내와 재시도가 나온다", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectPageErrors(page);
    const { map } = await newOwner("QA빈오류");
    const re = new RegExp(`/api/milemaps/${map.milemapId}$`);
    // 지도: 500 + JSON null
    await page.route(re, (r) => r.fulfill({ status: 500, contentType: "application/json", body: "null" }));
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByText(/마일섬을\s*불러오지 못했어요/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "다시 불러오기" })).toBeVisible();
    // 지도: 503 + 일반 텍스트
    await page.unroute(re);
    await page.route(re, (r) => r.fulfill({ status: 503, contentType: "text/plain", body: "upstream down" }));
    await page.getByRole("button", { name: "다시 불러오기" }).click();
    await expect(page.getByText(/마일섬을\s*불러오지 못했어요/)).toBeVisible();
    await page.unroute(re);
    await page.getByRole("button", { name: "다시 불러오기" }).click();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();

    // 저장: PATCH 500 본문 없음
    const body = await startWritingUI(page, map.milemapId, "QA빈오류");
    const patchRe = /\/api\/letters\/\d+$/;
    await page.route(patchRe, (r) => (r.request().method() === "PATCH" ? r.fulfill({ status: 500, body: "" }) : r.continue()));
    await body.fill("빈 오류 QA");
    await expect(page.getByText("저장하지 못했어요")).toBeVisible({ timeout: 20_000 });
    await page.unroute(patchRe);
    await page.getByRole("button", { name: "다시 시도" }).click();
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    expect(errors, "런타임 오류(pageerror)가 없어야 함").toEqual([]);
  });

  test("[TC-202] 화면 렌더 오류가 나면 오류 화면의 「다시 시도」로 정상 화면에 돌아간다", async ({ page, api }) => {
    await installRenderFault(page);
    await ownerInBrowser(api, "QA렌더");
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "QA렌더의 마일섬" })).toBeVisible();
    await page.evaluate(() => { (window as unknown as { __qaFault: string }).__qaFault = "render"; });
    // 다시 그리기 → 렌더 중 throw. 카운트다운이 1초마다 다시 그려서 누르기 전에 이미 오류 화면일 수 있어요
    const menu = page.getByRole("button", { name: "내 마일섬 메뉴" });
    if (await menu.isVisible()) await menu.click({ timeout: 2_000 }).catch(() => {});
    await expect(page.getByText("문제가 생겼어요")).toBeVisible();
    const retry = page.getByRole("button", { name: "다시 시도" });
    await expect(retry).toBeVisible();
    await page.evaluate(() => { (window as unknown as { __qaFault: string | null }).__qaFault = null; }); // 1회만 실패
    await retry.click();
    await expect(page.getByRole("heading", { name: "QA렌더의 마일섬" }), "다시 시도 뒤 정상 화면").toBeVisible();
    await expect(page.getByText("문제가 생겼어요")).toBeHidden();
  });

  test("[TC-203] 청크 오류는 한 번만 새로 불러오고, 10초 안에 반복되면 재로드 루프를 만들지 않는다", async ({ page, api }) => {
    test.setTimeout(60_000);
    await installRenderFault(page);
    await ownerInBrowser(api, "QA청크");
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "QA청크의 마일섬" })).toBeVisible();
    let loads = 0;
    page.on("load", () => loads++);
    // 새로 불러온 뒤에도 계속 실패하게(배포 전환 중 옛 청크가 계속 없는 상황) sessionStorage 로 유지
    // 카운트다운이 1초마다 다시 그려서 곧바로 렌더 중 ChunkLoadError 가 나요
    await page.evaluate(() => sessionStorage.setItem("qa-fault", "chunk"));
    await expect.poll(() => loads, { message: "청크 오류에서 한 번 새로 불러와야 함", timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect(page.getByText("문제가 생겼어요")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(6_000); // 루프가 있으면 이 사이에 또 불러와요
    report("청크 오류 뒤 새로 불러온 횟수", loads, "회");
    expect(loads, "10초 안 두 번째 청크 오류에는 다시 불러오지 않아야 함").toBe(1);
    await expect(page.getByRole("button", { name: "다시 시도" })).toBeVisible();
    await page.evaluate(() => sessionStorage.removeItem("qa-fault"));
  });
});
