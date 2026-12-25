import type { BrowserContext, Page } from "@playwright/test";
import { Actor, tokenOf } from "./api";
import { REGION } from "./env";
import { sha256hex, sql } from "./infra";
import { expect, pickRegion } from "./ui";

/** 이 브라우저(page.request = 프론트 /api 프록시, 쿠키 공유)로 세션 + 마일섬 만들기 */
export async function ownerInBrowser(page: Page, name = "민지", region: string = REGION.마포구) {
  const a = new Actor(page.request, "browser-owner");
  await a.session();
  const r = await a.createMap(name, region);
  if (r.status !== 201) throw new Error(`마일섬 만들기 실패 ${r.status} ${r.text}`);
  return { a, map: r.body as { milemapId: string; manageUrl: string; shareUrl: string; name: string }, token: tokenOf(r.body.manageUrl) };
}

/** 브라우저 쿠키(session) 원문 */
export async function browserSession(ctx: BrowserContext): Promise<string | undefined> {
  return (await ctx.cookies()).find((c) => c.name === "session")?.value;
}

/** 세션 토큰 → user_id */
export function userIdOf(raw: string | undefined) {
  if (!raw) return undefined;
  return sql(`select user_id from sessions where token_hash = '${sha256hex(raw)}'`)[0];
}

/** 사용자가 가진 마일섬 수 */
export function mapCountOfUser(userId: string | undefined) {
  if (!userId) return -1;
  return Number(sql(`select count(*) from maps where owner_user_id = ${Number(userId)}`)[0]);
}

/** 마일섬 public_id → 주인 user_id */
export function ownerOfMap(milemapId: string) {
  return sql(`select owner_user_id from maps where public_id = '${milemapId}'`)[0];
}

/** /start → 이름 → 위치 단계 */
export async function toLocationStep(page: Page, name = "민지") {
  await page.goto("/start");
  await page.getByRole("textbox", { name: "내 이름" }).fill(name);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("heading", { name: /기준 위치를 어디로 할까요/ })).toBeVisible();
}

/** 쿠키 없는 /map = C09 */
export async function gotoC09(page: Page) {
  await page.goto("/map");
  await expect(page.getByRole("heading", { name: /이 기기엔\s*마일섬이 없어요/ })).toBeVisible();
}

export async function pasteManage(page: Page, text: string) {
  await page.getByRole("textbox", { name: "관리 링크" }).fill(text);
  await page.getByRole("button", { name: /^(열기|여는 중)$/ }).click();
}

export const formAlert = (page: Page) => page.locator("#manage-link-form").getByRole("alert");

/** 주인 화면(C03) 헤더 */
export const ownerHeader = (page: Page, name: string) => page.getByRole("heading", { name: `${name}의 마일섬` });

/** 클립보드 · execCommand 복사를 둘 다 막기 */
export async function blockClipboard(page: Page) {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("blocked")), readText: () => Promise.reject(new Error("blocked")) } });
    } catch { /* */ }
    document.execCommand = () => false;
  });
}

export { pickRegion };
