import { request, type APIRequestContext, type APIResponse } from "@playwright/test";
import http from "node:http";
import { API, REGION, S3 } from "./env";

export type Res<T = any> = { status: number; body: T; headers: Record<string, string>; text: string };

async function toRes(r: APIResponse): Promise<Res> {
  const text = await r.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* 본문이 JSON 이 아님 */
  }
  return { status: r.status(), body, headers: r.headers(), text };
}

let ipSeq = 0;
/** 실행마다 다른 가짜 IP(쓰기 제한 카운터를 사람마다 나누려고) */
export const fakeIp = () => `10.${(process.pid % 200) + 1}.${Math.floor(++ipSeq / 250) % 250}.${ipSeq % 250}`;

/**
 * 쿠키 저장소 하나 = 브라우저 하나 = 사용자 하나.
 * ctx 는 백엔드 직접(API) 이거나, 화면 테스트의 page.request(프론트 /api 프록시, 브라우저와 쿠키 공유) 예요.
 */
export class Actor {
  constructor(public ctx: APIRequestContext, public label = "actor") {}

  /** 백엔드에 직접 붙는 새 사용자(쿠키 없음) */
  static async fresh(label = "actor", base = API, ip = fakeIp()) {
    const ctx = await request.newContext({ baseURL: base, extraHTTPHeaders: { "X-Forwarded-For": ip } });
    return new Actor(ctx, label);
  }

  async call(method: string, path: string, data?: unknown, headers?: Record<string, string>): Promise<Res> {
    const opts: any = { method, headers: headers ?? {}, failOnStatusCode: false };
    if (data !== undefined) {
      if (typeof data === "string" || Buffer.isBuffer(data)) opts.data = data;
      else opts.data = data;
      if (!opts.headers["Content-Type"] && typeof data !== "string") opts.headers["Content-Type"] = "application/json";
    }
    return toRes(await this.ctx.fetch(path, opts));
  }

  session = () => this.call("POST", "/api/sessions");
  me = () => this.call("GET", "/api/me");
  createMap = (name: string, sigunguCode: string = REGION.마포구) => this.call("POST", "/api/milemaps", { name, sigunguCode });
  getMap = (id: string) => this.call("GET", `/api/milemaps/${id}`);
  recover = (token: unknown) => this.call("POST", "/api/milemaps/sessions", { token });
  renewLink = (id: string) => this.call("POST", `/api/milemaps/${id}/manage-link`);
  createLetter = (body: Record<string, unknown>) => this.call("POST", "/api/letters", body);
  getLetter = (id: number | string) => this.call("GET", `/api/letters/${id}`);
  patch = (id: number | string, body: Record<string, unknown>) => this.call("PATCH", `/api/letters/${id}`, body);
  nickname = (id: number | string) => this.call("POST", `/api/letters/${id}/nickname`);
  seal = (id: number | string) => this.call("POST", `/api/letters/${id}/seal`);
  open = (id: number | string) => this.call("POST", `/api/letters/${id}/open`);
  uploadUrl = (id: number | string, body: Record<string, unknown>) => this.call("POST", `/api/letters/${id}/photo/upload-url`, body);
  deletePhoto = (id: number | string) => this.call("DELETE", `/api/letters/${id}/photo`);

  /** 쿠키 값(세션 토큰) */
  async cookie(): Promise<string | undefined> {
    const st = await this.ctx.storageState();
    return st.cookies.find((c) => c.name === "session")?.value;
  }

  dispose = () => this.ctx.dispose();
}

/** 관리 링크 → 토큰 */
export const tokenOf = (manageUrl: string) => manageUrl.split("/m/")[1];

/** 주인 A: 세션 + 마일맵 */
export async function newOwner(name = "민지", region: string = REGION.마포구, actor?: Actor) {
  const a = actor ?? (await Actor.fresh("owner"));
  await a.session();
  const r = await a.createMap(name, region);
  if (r.status !== 201) throw new Error(`마일맵 만들기 실패 ${r.status} ${r.text}`);
  return { a, map: r.body as { milemapId: string; manageUrl: string; shareUrl: string; name: string }, token: tokenOf(r.body.manageUrl) };
}

/** 친구 B: 세션 + 초안 (+ 본문 · 지역 · 봉인) */
export async function newLetter(
  milemapId: string,
  opts: { content?: string; region?: string; design?: string; seal?: boolean; actor?: Actor } = {},
) {
  const b = opts.actor ?? (await Actor.fresh("visitor"));
  if (!opts.actor) await b.session();
  const r = await b.createLetter({ milemapId });
  if (r.status !== 201 && r.status !== 200) throw new Error(`초안 실패 ${r.status} ${r.text}`);
  const letterId: number = r.body.letterId;
  const patch: Record<string, unknown> = {};
  if (opts.content !== undefined) patch.content = opts.content;
  if (opts.region !== undefined) patch.sigunguCode = opts.region;
  if (opts.design !== undefined) patch.envelopeDesign = opts.design;
  if (Object.keys(patch).length) {
    const p = await b.patch(letterId, patch);
    if (p.status !== 204) throw new Error(`저장 실패 ${p.status} ${p.text}`);
  }
  if (opts.seal) {
    const s = await b.seal(letterId);
    if (s.status !== 200) throw new Error(`봉인 실패 ${s.status} ${s.text}`);
  }
  return { b, letterId, nickname: r.body.senderNickname as string };
}

/**
 * 사전 서명 주소로 가짜 S3 에 직접 PUT/GET. 주소의 호스트(milero-qa.s3.localhost)는 Windows 에서 안 풀려서
 * 127.0.0.1 로 붙고 Host 헤더는 원래 값을 보내요(서명에 Host 가 들어가요)
 */
export function s3Request(url: string, method: "PUT" | "GET", body?: Buffer, contentType?: string): Promise<{ status: number; body: Buffer; headers: http.IncomingHttpHeaders }> {
  const u = new URL(url);
  const s3 = new URL(S3);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = { Host: u.host };
    if (contentType) headers["Content-Type"] = contentType;
    if (body) headers["Content-Length"] = body.length;
    const req = http.request({ host: s3.hostname, port: s3.port, path: u.pathname + u.search, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 주소 받기 → PUT 까지. 돌려주는 key 를 PATCH 에 넣으면 붙어요 */
export async function upload(b: Actor, letterId: number, purpose: "LETTER_PHOTO" | "ENVELOPE_IMAGE", bytes: Buffer, contentType = "image/png") {
  const u = await b.uploadUrl(letterId, { purpose, contentType, contentLength: bytes.length });
  if (u.status !== 200) throw new Error(`업로드 주소 실패 ${u.status} ${u.text}`);
  const put = await s3Request(u.body.uploadUrl, "PUT", bytes, contentType);
  return { key: u.body.key as string, uploadUrl: u.body.uploadUrl as string, put: put.status };
}

/** 가짜 S3 조작 */
export async function s3Control(name: "fail" | "meta" | "reset" | "objects", params: Record<string, string | number> = {}) {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const r = await fetch(`${S3}/__qa/${name}${q ? "?" + q : ""}`, { method: name === "objects" ? "GET" : "POST" });
  return r.json();
}

/** 무효지만 형식은 맞는 UUID */
export const MISSING_UUID = "00000000-0000-4000-8000-000000000000";
