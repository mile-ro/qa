import { expect, test as base, type Page } from "@playwright/test";
import { Actor } from "./api";

/**
 * 화면 테스트 공통.
 * - 지도 타일(외부 OpenFreeMap)은 빈 타일로 바꿔요. 핀(오버레이)은 그대로 떠요(커비 e2e 와 같은 방식)
 * - dev 서버라 hydration 전에 누르면 클릭이 사라져요. goto 뒤에 main 안의 버튼이 다 hydrate 될 때까지 기다려요
 * - page.request 는 브라우저와 쿠키를 같이 써요. as(page) 로 그 브라우저 사용자 그대로 API 를 부를 수 있어요
 */
const tileJson = (origin: string) =>
  JSON.stringify({ tilejson: "3.0.0", tiles: [`${origin}/e2e-tiles/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14, vector_layers: [{ id: "water", fields: {} }, { id: "boundary", fields: {} }] });

export async function waitHydrated(page: Page) {
  await page
    .waitForFunction(() => {
      const main = document.querySelector("main");
      const hydrated = (el: Element) => Object.keys(el).some((k) => k.startsWith("__reactProps$"));
      const controls = [...document.querySelectorAll("main :is(button, a[href], input, textarea)")].filter((e) => !e.matches('[class*="maplibregl"]'));
      return !!main && Object.keys(main).some((k) => k.startsWith("__reactFiber$")) && controls.every(hydrated);
    }, undefined, { timeout: 30_000 })
    .catch(() => undefined);
}

export const test = base.extend<{ api: Actor }>({
  page: async ({ page }, run) => {
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: tileJson("https://tiles.openfreemap.org") }));
    await page.route("**/e2e-tiles/**", (route) => route.fulfill({ status: 200, contentType: "application/x-protobuf", headers: { "access-control-allow-origin": "*" }, body: "" }));
    const goto = page.goto.bind(page);
    page.goto = async (to, options) => {
      const res = await goto(to, options);
      await waitHydrated(page);
      return res;
    };
    await run(page);
  },
  /** 이 브라우저(쿠키)로 부르는 API */
  api: async ({ page }, run) => {
    await run(new Actor(page.request, "browser"));
  },
});
export { expect };

/** 다른 사이트에서 들어온 것처럼(뒤로 가기가 사이트 밖으로 나가는지 보려고) */
export async function arriveFromElsewhere(page: Page, path: string) {
  await page.goto("about:blank");
  await page.goto(path);
}

export async function pickRegion(page: Page, query: string, label: string | RegExp) {
  await page.getByRole("searchbox", { name: "동네, 구 이름" }).fill(query);
  await page.getByRole("button", { name: label }).first().click();
}

/** /start 에서 이름 · 지역으로 마일맵 만들기 → /map?new=1 */
export async function createMapUI(page: Page, name = "QA민지", query = "마포", label: string | RegExp = /서울 마포구/) {
  await page.goto("/start");
  await page.getByRole("textbox", { name: "내 이름" }).fill(name);
  await page.getByRole("button", { name: "다음" }).click();
  await pickRegion(page, query, label);
  await page.getByRole("button", { name: /마일맵 만들기/ }).click();
  await expect(page).toHaveURL(/\/map/);
}

/** 친구 지도에서 「편지 쓰기」 → 작성 화면 */
export async function startWritingUI(page: Page, milemapId: string, ownerName: string) {
  await page.goto(`/c/${milemapId}`);
  await page.getByRole("button", { name: "편지 쓰기" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${milemapId}/write$`));
  const body = page.getByRole("textbox", { name: `${ownerName}에게 쓸 편지` });
  await expect(body).toBeVisible();
  return body;
}

/** 작성 → 오브제(기본) → 위치 → 봉인 확인 단계까지 */
export async function writeToSealUI(page: Page, milemapId: string, ownerName: string, content = "메리 크리스마스!") {
  const body = await startWritingUI(page, milemapId, ownerName);
  await body.fill(content);
  await page.getByRole("button", { name: "다 썼어요" }).click();
  await page.getByRole("button", { name: /에 담기$/ }).first().click();
  await pickRegion(page, "해운대", /부산 해운대구/);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
}

/** 이 페이지에서 나간 /api 요청 기록 */
export function recordApi(page: Page) {
  const log: { method: string; url: string; status?: number }[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/")) log.push({ method: r.method(), url: r.url() });
  });
  page.on("response", (r) => {
    const e = [...log].reverse().find((x) => x.url === r.url() && x.status === undefined);
    if (e) e.status = r.status();
  });
  return log;
}
