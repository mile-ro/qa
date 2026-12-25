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

/** /start 에서 이름 · 지역으로 마일섬 만들기 → /map?new=1 */
export async function createMapUI(page: Page, name = "QA민지", query = "마포", label: string | RegExp = /서울 마포구/) {
  await page.goto("/start");
  await page.getByRole("textbox", { name: "내 이름" }).fill(name);
  await page.getByRole("button", { name: "다음" }).click();
  await pickRegion(page, query, label);
  await page.getByRole("button", { name: /마일섬 만들기/ }).click();
  await expect(page).toHaveURL(/\/map/);
}

/** 편지 본문 칸 */
export const bodyBox = (page: Page, ownerName: string) => page.getByRole("textbox", { name: `${ownerName}에게 쓸 편지` });
/** 전달 화면(A08)의 봉투 */
export const envelope = (page: Page) => page.getByRole("button", { name: "봉투를 눌러 편지 전달하기" });
/** 전송 완료(C04) */
export const sentPanel = (page: Page) => page.getByRole("region", { name: "편지 전송 완료" });
/** 첫 단계(오브제 = 마일로 옷 고르기) */
export const outfitStep = (page: Page) => page.getByRole("radiogroup", { name: "마일로 옷" });
/** 위치 단계 */
export const regionSearch = (page: Page) => page.getByRole("searchbox", { name: "동네, 구 이름" });

export type WriteOpts = { outfit?: string; nickname?: string; region?: [query: string, label: string | RegExp] };

/** 옷 고르기 → 닉네임까지 */
export async function toNicknameUI(page: Page, outfit?: string) {
  await expect(outfitStep(page)).toBeVisible();
  if (outfit) await page.getByRole("radio", { name: outfit, exact: true }).click();
  await page.getByRole("button", { name: /요정에게 보내기$/ }).click();
  const name = page.getByRole("textbox", { name: "이름", exact: true });
  await expect(name).not.toHaveValue("");
  return name;
}

/** 옷 고르기 → 닉네임 → 위치까지 (지역은 아직 안 골라요) */
export async function toLocationUI(page: Page, o: WriteOpts = {}) {
  const name = await toNicknameUI(page, o.outfit);
  if (o.nickname !== undefined) await name.fill(o.nickname);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(regionSearch(page)).toBeVisible();
}

/** 옷 고르기 화면에서 편지 쓰기 화면까지. 본문 칸을 돌려줘요. 이미 고른 값이 있는 초안이면 그대로 지나가요 */
export async function toBodyUI(page: Page, ownerName: string, o: WriteOpts = {}) {
  await toLocationUI(page, o);
  const [q, label] = o.region ?? ["해운대", /부산 해운대구/];
  await pickRegion(page, q, label);
  await page.getByRole("button", { name: /에서 보내기$/ }).click();
  const body = bodyBox(page, ownerName);
  await expect(body).toBeVisible();
  return body;
}

/** 전달: 봉투를 키보드(Enter)로 눌러요. 꾹 누르기 · 쓸어 올리기는 c-seal 에서 따로 봐요 */
export async function sendLetterUI(page: Page) {
  await envelope(page).focus();
  await page.keyboard.press("Enter");
}

/** 내 마일섬이 있는 브라우저에서 「편지 쓰기」를 누르면 먼저 묻는 창(frontend#172) */
export const hasMineDialog = (page: Page) => page.getByRole("alertdialog").filter({ hasText: "이미 마일섬이 있어요" });
/** 친구 지도에서 「편지 쓰기」 → 첫 단계(옷 고르기). 이동하지 않으면 한 번 더 눌러요. 「이미 마일섬이 있어요」 창이 뜨면 「편지 쓰기」를 골라요 */
export async function openWriteUI(page: Page, milemapId: string) {
  const write = new RegExp(`/c/${milemapId}/write$`);
  await page.goto(`/c/${milemapId}`);
  await expect(async () => {
    if (!write.test(page.url())) {
      const ask = hasMineDialog(page);
      if (!(await ask.isVisible())) await page.getByRole("button", { name: "편지 쓰기" }).first().click({ timeout: 5_000 });
      if (await ask.waitFor({ state: "visible", timeout: 1_500 }).then(() => true, () => false)) await ask.getByRole("button", { name: "편지 쓰기" }).click();
    }
    await expect(page).toHaveURL(write, { timeout: 4_000 });
  }).toPass({ timeout: 45_000 });
  await expect(outfitStep(page)).toBeVisible();
}

/** 친구 지도에서 편지 쓰기 화면까지 */
export async function startWritingUI(page: Page, milemapId: string, ownerName: string, o: WriteOpts = {}) {
  await openWriteUI(page, milemapId);
  return toBodyUI(page, ownerName, o);
}

/** 편지를 다 쓰고 전달 화면(A08)까지 */
export async function writeToSealUI(page: Page, milemapId: string, ownerName: string, content = "메리 크리스마스!", o: WriteOpts = {}) {
  const body = await startWritingUI(page, milemapId, ownerName, o);
  await body.fill(content);
  await page.getByRole("button", { name: "다 썼어요" }).click();
  await expect(envelope(page)).toBeVisible();
}

// ---- 섬(C01 · C03) · 오픈 화면 ----
/** 헤더의 편지 수 */
export const letterCount = (page: Page, n: number) => page.locator("header").getByText(`편지 ${n}통`, { exact: true });
export const ownerMenu = (page: Page) => page.getByRole("button", { name: "내 마일섬 메뉴" });
/** 「편지 받기」 · 「스토리에 자랑하기」로 여는 화면 */
export const shareTitle = (page: Page) => page.getByRole("heading", { name: /^친구들에게 (편지 받기|자랑하기)$/ });
export const instaTitle = (page: Page) => page.getByRole("heading", { name: "인스타 스토리에 올리기" });
/** 새로 받은 관리 링크 카드(C00). 처음 만들 때는 마일로 안내의 열쇠 카드(miloTour)예요 */
export const manageCard = (page: Page) => page.getByRole("dialog").filter({ hasText: "새 관리 링크로" }).or(page.getByRole("alertdialog").filter({ hasText: "새 관리 링크로" }));
/** 섬의 요정 누르기. 3D 캔버스라 화면 읽기용 목록의 버튼을 키보드로 눌러요 */
export async function focusElf(page: Page, nickname: string) {
  const b = page.getByRole("list", { name: "섬에 있는 요정" }).getByRole("button", { name: new RegExp(`· ${nickname}( \\(나\\))?$`) });
  await expect(b).toBeAttached();
  await b.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "섬 전체 보기" })).toBeVisible();
}
/** 안 본 편지 알림을 닫아요(떠 있을 때만) */
export async function closeArrival(page: Page) {
  // 도착 팝업은 섬 로딩 화면(MapLoading)이 걷힌 뒤에 떠요(frontend MyMapPage). 로딩이 끝날 때까지 먼저 기다려요
  await expect(page.getByRole("status", { name: "마일섬을 불러오는 중" })).toHaveCount(0, { timeout: 30_000 });
  const ok = page.getByRole("button", { name: "마일섬에서 보기" });
  if (await ok.waitFor({ state: "visible", timeout: 4_000 }).then(() => true, () => false)) { await ok.click(); await expect(ok).toBeHidden(); }
}

/** 처음 읽기 위쪽의 「2/3」. 읽어 주는 이름은 「3통 중 2통째」 */
export const readCount = (page: Page) => page.getByLabel(/^\d+통 중 \d+통째$/);
export const expectRead = (page: Page, total: number, read: number, why?: string) =>
  expect(readCount(page), why).toHaveAttribute("aria-label", `${total}통 중 ${read}통째`);
/** 다 읽은 뒤 마일로의 인사 */
export const closingMilo = (page: Page) => page.getByRole("dialog", { name: "마일로의 인사" });
/** 인사 두 마디를 다 보고 「내 마일섬으로」가 눌리는 상태까지 */
export async function passClosingMilo(page: Page) {
  const line = closingMilo(page).locator("p");
  await expect(line).toBeVisible();
  for (let i = 0; i < 3; i++) await line.click();
  await expect(closingMilo(page).getByRole("button", { name: "내 마일섬으로" })).toBeEnabled();
}

/** 섬에서 편지를 다시 읽는 팝업 */
export const letterPopup = (page: Page) => page.getByRole("dialog", { name: "받은 편지" });
/** 개봉 뒤 섬: 요정 → 봉투를 눌러 편지 다시 열기 */
export async function rereadLetter(page: Page, nickname: string) {
  await focusElf(page, nickname);
  const open = page.getByRole("button", { name: `${nickname}의 편지 열기` });
  await expect(open).toBeVisible();
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(letterPopup(page)).toBeVisible();
}

/** 처음 만든 뒤 마일로 안내 */
export const miloTour = (page: Page) => page.getByRole("dialog", { name: "마일섬 안내" });
/** 열쇠 카드의 저장 버튼. 12/23부터 링크 칸 · 「링크 복사」 없이 카톡 「나와의 채팅」으로만 보내요(frontend#175) */
export const KAKAO_TO_ME = "카톡 「나와의 채팅」에 보내기";
/** 안내를 건너뛰어 「내 마일섬 열쇠」(관리 링크) 카드까지 */
export async function toKeyCard(page: Page) {
  await expect(miloTour(page)).toBeVisible();
  await miloTour(page).getByRole("button", { name: "건너뛰기" }).click();
  await expect(miloTour(page).getByRole("button", { name: KAKAO_TO_ME })).toBeVisible();
}
/** 열쇠 카드에서 저장. QA 빌드엔 카카오 키가 없어 카톡 대신 링크가 복사돼요. 복사한 /m/ 링크를 돌려줘요 */
export async function saveKeyUI(page: Page) {
  const tour = miloTour(page);
  await tour.getByRole("button", { name: KAKAO_TO_ME }).click();
  await expect(tour.getByRole("status")).toContainText("링크를 복사했어요");
  return page.evaluate(() => navigator.clipboard.readText());
}

/** 새로 받은 관리 링크 카드(C00)에서 저장 → 「닫기」. 링크는 화면에 없고 카톡 대신 복사돼요. 복사한 /m/ 링크를 돌려줘요 */
export async function saveManageCardUI(page: Page) {
  const sheet = manageCard(page);
  await sheet.getByRole("button", { name: KAKAO_TO_ME }).click();
  await expect(sheet.getByRole("status")).toContainText("링크를 복사했어요");
  const url = await page.evaluate(() => navigator.clipboard.readText());
  await sheet.getByRole("button", { name: "닫기" }).click();
  await expect(sheet).toBeHidden();
  return url;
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
