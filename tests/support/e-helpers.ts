import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { Actor, newLetter, newOwner } from "./api";
import { API, REGION } from "./env";
import { setServerTime, sql } from "./infra";
import { waitHydrated } from "./ui";

/**
 * e 묶음(TC-164~197: 0시 전환 · 개봉 뷰어 · 시즌 종료) 전용 도우미. clock 프로젝트에서만 써요.
 */
export const COLLECTING = "2026-12-20T12:00:00+09:00";
export const AFTER_OPEN = "2026-12-25T09:00:00+09:00";
export const AFTER_END = "2027-01-01T00:00:05+09:00";

/** QA 서버 시각(ms) */
export async function serverNowMs(): Promise<number> {
  const r = (await (await fetch(`${API}/qa/clock`)).json()) as { now: string };
  return Date.parse(r.now);
}

/** 서버 시각이 iso 를 지날 때까지 기다려요(최대 maxMs) */
export async function waitServerPast(iso: string, maxMs = 90_000) {
  const target = Date.parse(iso);
  const until = Date.now() + maxMs;
  for (;;) {
    const now = await serverNowMs();
    if (now >= target) return now;
    if (Date.now() > until) throw new Error(`서버 시각이 ${iso} 를 지나지 않음`);
    await new Promise((r) => setTimeout(r, Math.min(500, target - now + 50)));
  }
}

/**
 * 프론트는 응답 Date 헤더로 서버 시계를 맞춰요(shared/lib/server-clock.ts). 그런데 로컬 QA 시계(/qa/clock)는 앱의 Clock 빈만 옮기고
 * Tomcat 이 붙이는 Date 헤더는 실제 시각이라, 그대로 두면 브라우저 카운트다운이 12/9 기준으로 돌아요.
 * 운영(서버 시계 = Date 헤더)과 같게 /api 응답의 Date 를 QA 서버 시각으로 바꿔 줘요. 다른 route 는 route.fallback() 으로 넘기면 여기까지 와요
 */
export async function useServerDate(page: Page) {
  await page.route(/\/api\//, async (route) => {
    const res = await route.fetch().catch(() => null);
    if (!res) return route.abort();
    const now = await serverNowMs();
    await route.fulfill({ response: res, headers: { ...res.headers(), date: new Date(now).toUTCString() } });
  });
}

const tileJson = (origin: string) =>
  JSON.stringify({ tilejson: "3.0.0", tiles: [`${origin}/e2e-tiles/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14, vector_layers: [{ id: "water", fields: {} }, { id: "boundary", fields: {} }] });

/** ui.ts 의 page 고정물과 같은 설정(빈 지도 타일 · goto 뒤 hydrate 대기)의 새 브라우저 프로필 */
export async function extraPage(browser: Browser, opts: BrowserContextOptions = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, locale: "ko-KR", timezoneId: "Asia/Seoul", isMobile: true, hasTouch: true,
    baseURL: "http://localhost:3100", ...opts,
  });
  const page = await ctx.newPage();
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: tileJson("https://tiles.openfreemap.org") }));
  await page.route("**/e2e-tiles/**", (route) => route.fulfill({ status: 200, contentType: "application/x-protobuf", headers: { "access-control-allow-origin": "*" }, body: "" }));
  const goto = page.goto.bind(page);
  page.goto = async (to, options) => {
    const res = await goto(to, options);
    await waitHydrated(page);
    return res;
  };
  return { ctx, page };
}

/** 이 브라우저를 주인으로(관리 링크로 세션 받기) */
export async function asOwner(page: Page, token: string) {
  const me = new Actor(page.request, "owner-browser");
  const r = await me.recover(token);
  if (r.status !== 200) throw new Error(`관리 링크 복구 실패 ${r.status} ${r.text}`);
  return me;
}

/** 수집 중(COLLECTING)에 주인 + 봉인 편지들 */
export async function ownerWithSealed(letters: { content: string; region?: string }[], owner = "민지", home: string = REGION.마포구) {
  await setServerTime(COLLECTING);
  const o = await newOwner(owner, home);
  const ls = [];
  for (const l of letters) ls.push(await newLetter(o.map.milemapId, { content: l.content, region: l.region ?? REGION.해운대구, seal: true }));
  return { ...o, letters: ls };
}

/** 편지 행(DB) */
export const firstOpenedAt = (letterId: number) => sql(`select coalesce(first_opened_at::text,'') from letters where letter_id = ${Number(letterId)}`)[0] ?? "";
export const letterStatus = (letterId: number) => sql(`select status from letters where letter_id = ${Number(letterId)}`)[0];

/** 팀 거리 기준(fe entities/sigungu/lib/distance.ts 와 같은 식 · sigungu.json 대표 지점) */
const POINTS: Record<string, [number, number]> = {
  "11440": [37.559396, 126.908192], // 마포구
  "26350": [35.193654, 129.153748], // 해운대구
  "11140": [37.560047, 126.995889], // 서울 중구
};
export function teamKm(from: string, to: string) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const [aLat, aLng] = POINTS[from];
  const [bLat, bLng] = POINTS[to];
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}

/** 이 페이지의 /api 요청 세기 */
export function countRequests(page: Page, method: string, re: RegExp) {
  const seen: string[] = [];
  page.on("request", (r) => {
    if (r.method() === method && re.test(new URL(r.url()).pathname)) seen.push(r.url());
  });
  return () => seen.length;
}

/** route 안에서 직접 받아 고칠 때: 응답 + Date 를 QA 서버 시각으로 바꾼 헤더 */
export async function fetchWithServerDate(route: import("@playwright/test").Route) {
  const res = await route.fetch();
  const headers = { ...res.headers(), date: new Date(await serverNowMs()).toUTCString() };
  delete (headers as Record<string, string>)["content-length"];
  return { res, headers };
}

/**
 * 지도는 주인 지역을 가운데 두고 고정 배율로 열려서, 먼 핀은 화면 밖에 있어요(사용자는 지도를 끌어서 봐요).
 * 핀(locator)이 화면 가운데 근처에 오도록 지도를 끌어 옮겨요
 */
export async function dragMapTo(page: Page, target: import("@playwright/test").Locator) {
  const vp = page.viewportSize() ?? { width: 390, height: 844 };
  for (let i = 0; i < 15; i++) {
    const box = await target.boundingBox();
    if (!box) return;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const dx = vp.width / 2 - cx;
    const dy = vp.height / 2 - cy;
    if (Math.abs(dx) < 60 && Math.abs(dy) < 120) return;
    const sx = vp.width / 2, sy = vp.height / 2 + 60;
    const step = (v: number) => Math.max(-150, Math.min(150, v));
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + step(dx) / 2, sy + step(dy) / 2, { steps: 5 });
    await page.mouse.move(sx + step(dx), sy + step(dy), { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
}
