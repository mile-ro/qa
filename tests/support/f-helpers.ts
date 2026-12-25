import { deflateSync } from "node:zlib";
import { Actor, s3Request } from "./api";
import { API, API_RL } from "./env";

/**
 * 12/24 추가 케이스(TC-270~) 도우미. 캐릭터 얼굴(backend#92) · 작성자 수(#96) · 관리자 화면 · 지운 편지(#101)
 */

// ---- 작은 PNG 만들기(픽스처 파일 없이) ----
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** w×h PNG. alpha=true 면 RGBA(가장자리 투명), false 면 불투명 RGB */
export function makePng(w: number, h: number, alpha = true): Buffer {
  const bpp = alpha ? 4 : 3;
  const raw = Buffer.alloc((w * bpp + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * bpp + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const o = row + 1 + x * bpp;
      raw[o] = 240; raw[o + 1] = 190; raw[o + 2] = 160;
      if (alpha) raw[o + 3] = Math.hypot(x - w / 2, y - h / 2) < Math.min(w, h) / 2.2 ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** 얼굴 업로드 주소 받기 → PUT. key 를 돌려줘요 */
export async function uploadFace(b: Actor, letterId: number, bytes: Buffer, contentType = "image/png") {
  const u = await b.uploadUrl(letterId, { purpose: "CHARACTER_FACE", contentType, contentLength: bytes.length });
  if (u.status !== 200) throw new Error(`얼굴 업로드 주소 실패 ${u.status} ${u.text}`);
  const put = await s3Request(u.body.uploadUrl, "PUT", bytes, contentType);
  if (put.status !== 200) throw new Error(`얼굴 PUT 실패 ${put.status}`);
  return u.body.key as string;
}
export const deleteFace = (b: Actor, letterId: number) => b.call("DELETE", `/api/letters/${letterId}/character-face`);

// ---- 작성자 수 ----
export async function writerCount(): Promise<{ status: number; count: number; setCookie: string | undefined }> {
  const r = await fetch(`${API}/api/stats/writers`);
  const body = (await r.json().catch(() => ({}))) as { count: number };
  return { status: r.status, count: body.count, setCookie: r.headers.get("set-cookie") ?? undefined };
}

// ---- 관리자 화면(로컬 QA 전용 시험 비밀번호, stack/start.sh 의 8080 만) ----
export const ADMIN_PW = "qa-admin-local";
const basic = (pw: string) => "Basic " + Buffer.from(`admin:${pw}`).toString("base64");
export async function adminGet(path = "/api/admin", pw: string | null = ADMIN_PW, base = API) {
  const r = await fetch(base + path, { headers: pw === null ? {} : { Authorization: basic(pw) }, redirect: "manual" });
  return { status: r.status, text: await r.text(), auth: r.headers.get("www-authenticate") };
}
/** 관리자 폼 POST. origin=false 면 Origin 없이(다른 사이트 폼 흉내) */
export async function adminPost(path: string, form: Record<string, string> = {}, origin = true) {
  const headers: Record<string, string> = { Authorization: basic(ADMIN_PW), "Content-Type": "application/x-www-form-urlencoded" };
  if (origin) headers.Origin = API;
  const r = await fetch(API + path, { method: "POST", headers, body: new URLSearchParams(form).toString(), redirect: "manual" });
  return { status: r.status, text: await r.text() };
}
export { API_RL };
