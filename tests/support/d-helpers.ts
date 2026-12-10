import { readFileSync } from "node:fs";
import path from "node:path";
import { test, type Page } from "@playwright/test";
import { KMS } from "./env";

/**
 * d 묶음(TC-198~227, 232~235, 241~245) 전용 도우미.
 * 공용 도우미(infra.ts kmsFail)와 다른 점:
 * - 백엔드 KMS 클라이언트(AWS SDK 기본 standard 재시도)는 500 을 받으면 같은 호출을 3번까지 시도해요.
 *   그래서 kmsFail(op, 1) 은 재시도에 묻혀 API 가 성공해요. 요청 하나를 실패시키려면 3번을 넣어야 해요(실측).
 */
export const SDK_ATTEMPTS = 3;

async function kmsFails(op: string, delta: number): Promise<Record<string, number>> {
  const r = await fetch(`${KMS}/__qa/fail?op=${op}&count=${delta}`, { method: "POST" });
  return r.json();
}

/** 다음 API 호출 하나가 KMS 오류로 끝나게. 끝나면 cleanup() 으로 남은 주입을 치워요(다른 에이전트 요청에 새지 않게) */
export async function kmsFailOneCall(op: "GenerateDataKey" | "Decrypt") {
  await kmsFails(op, SDK_ATTEMPTS);
  return {
    cleanup: async () => {
      const left = (await kmsFails(op, 0))[op] ?? 0;
      if (left > 0) await kmsFails(op, -left);
      return left;
    },
  };
}

/** 쓰기 제한 서버(8081)에서 다른 테스트 · 에이전트와 겹치지 않는 가짜 IP */
export function randomIp(prefix = 172) {
  const r = () => 1 + Math.floor(Math.random() * 250);
  return `${prefix}.${r()}.${r()}.${r()}`;
}

/** 시계 기준 분(0~59초)의 남은 초가 need 초보다 적으면 다음 분까지 기다려요 */
export async function waitForFreshMinute(need = 15) {
  const sec = new Date().getSeconds();
  if (60 - sec < need) await new Promise((r) => setTimeout(r, (60 - sec) * 1000 + 300));
}

/** 다음 분이 시작될 때까지 */
export async function waitNextMinute() {
  const now = Date.now();
  await new Promise((r) => setTimeout(r, 60_000 - (now % 60_000) + 300));
}

export const fixture = (name: string) => path.join(__dirname, "..", "..", "fixtures", name);
export const fixtureBytes = (name: string) => readFileSync(fixture(name));

/** 측정값을 보고서에 남겨요(주석 + 첨부) */
export function report(name: string, value: number | string, unit = "ms") {
  const text = typeof value === "number" ? `${Math.round(value)}${unit}` : value;
  test.info().annotations.push({ type: `측정:${name}`, description: text });
  console.log(`[측정] ${name}: ${text}`);
}

export async function attachJson(name: string, data: unknown) {
  await test.info().attach(name, { body: JSON.stringify(data, null, 2), contentType: "application/json" });
}

/** p 분위수(0~1) */
export function percentile(xs: number[], p: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
}

/** 페이지 런타임 오류 모으기 */
export function collectPageErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`${e.name}: ${e.message}`));
  return errors;
}

/** gtag(dataLayer) 기록. 외부 gtag.js 는 빈 스크립트로 막아요 */
export async function stubGtag(page: Page) {
  await page.route("**/googletagmanager.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: "" }));
  await page.route("**/google-analytics.com/**", (r) => r.fulfill({ status: 204, body: "" }));
}

export type GaHit = { cmd: string; name?: string; params?: Record<string, unknown>; raw: string };

export async function gaHits(page: Page): Promise<GaHit[]> {
  const rows = await page.evaluate(() => (window.dataLayer ?? []).map((x) => JSON.stringify(Array.from(x as ArrayLike<unknown>))));
  return rows.map((raw) => {
    const a = JSON.parse(raw) as unknown[];
    return { cmd: String(a[0]), name: typeof a[1] === "string" ? a[1] : undefined, params: (a[2] ?? (typeof a[1] === "object" ? a[1] : undefined)) as Record<string, unknown>, raw };
  });
}

export const gaEvents = async (page: Page) => (await gaHits(page)).filter((h) => h.cmd === "event");

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

/** 공유 기능 없는 브라우저 흉내(「크게 보기」가 뜨게). 안드로이드 인스타 인앱과 같은 갈래 */
export const disableWebShare = (page: Page) =>
  page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "canShare", { value: undefined, configurable: true });
    Object.defineProperty(Navigator.prototype, "share", { value: undefined, configurable: true });
  });

/**
 * ui.ts 의 arriveFromElsewhere 는 about:blank 에도 hydrate 대기(waitHydrated, main 을 30초 기다림)를 해서 30초씩 늦어요.
 * 같은 동작(다른 사이트 → 우리 페이지)을 대기 없이: about:blank 은 frame.goto 로(패치 안 된 goto), 우리 페이지는 page.goto 로
 */
export async function arriveFromElsewhereFast(page: Page, to: string) {
  await page.mainFrame().goto("about:blank");
  await page.goto(to);
}
