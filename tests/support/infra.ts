import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { API, KMS } from "./env";

/** QA DB(qa-pg)에 SQL 실행. 결과는 | 로 나눈 줄 배열 */
export function sql(query: string): string[] {
  const out = execFileSync("docker", ["exec", "qa-pg", "psql", "-U", "t", "-d", "t", "-At", "-q", "-F", "|", "-c", query], { encoding: "utf8" });
  return out.split(/\r?\n/).filter((l) => l && !/^(UPDATE|INSERT|DELETE) \d+/.test(l));
}

/** 서버 시각 옮기기(그 시각부터 실제처럼 흘러요). clock 프로젝트에서만 써요 */
export async function setServerTime(iso: string) {
  const r = await fetch(`${API}/qa/clock?at=${encodeURIComponent(iso)}`, { method: "POST" });
  if (!r.ok) throw new Error(`시계 설정 실패 ${r.status}`);
  return r.json();
}
export async function resetServerTime() {
  await fetch(`${API}/qa/clock?reset=true`, { method: "POST" });
}

/** 가짜 KMS 다음 호출 실패 주입 */
export async function kmsFail(op: "GenerateDataKey" | "Decrypt", count = 1) {
  await fetch(`${KMS}/__qa/fail?op=${op}&count=${count}`, { method: "POST" });
}

/** 세션 만료시키기(브라우저 쿠키는 그대로, 서버에서만 무효) */
export const sha256hex = (raw: string) => createHash("sha256").update(raw).digest("hex");

export function expireSessionByToken(rawToken: string) {
  return sql(`update sessions set expires_at = timestamptz '2000-01-01T00:00:00Z' /* QA 시계를 옮겨도 늘 과거 */ where token_hash = '${sha256hex(rawToken)}' returning session_id`);
}

/** 세션 토큰 → 사용자 id (같은 사용자인지 비교용) */
export function userIdOfSession(rawToken: string): string | undefined {
  return sql(`select user_id from sessions where token_hash = '${sha256hex(rawToken)}'`)[0];
}
