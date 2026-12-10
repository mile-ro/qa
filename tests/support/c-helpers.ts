import fs from "node:fs";
import path from "node:path";
import { Actor, newLetter, newOwner, upload } from "./api";
import { REGION, S3 } from "./env";
import { sql } from "./infra";

/** c 범위(TC-118~163, 236~240) 공통 도우미 */
export const FIX = path.resolve(__dirname, "../../fixtures");
export const fixture = (name: string) => fs.readFileSync(path.join(FIX, name));
export const fixturePath = (name: string) => path.join(FIX, name);

export const BUCKET = "milero-qa";

/** 가짜 S3 에 저장된 객체 바이트(서명 없는 path-style GET 은 가짜 S3 가 그냥 줘요) */
export async function s3Object(key: string): Promise<{ status: number; type: string | null; bytes: Buffer }> {
  const r = await fetch(`${S3}/${BUCKET}/${key.split("/").map(encodeURIComponent).join("/")}`);
  return { status: r.status, type: r.headers.get("content-type"), bytes: Buffer.from(await r.arrayBuffer()) };
}

export async function s3Keys(prefix: string): Promise<string[]> {
  const r = (await (await fetch(`${S3}/__qa/objects`)).json()) as { objects: string[] };
  return r.objects.filter((k) => k.startsWith(prefix));
}

/** 주인 A + 친구 B 초안 */
export async function ownerWithDraft(opts: { content?: string; region?: string; design?: string } = {}) {
  const o = await newOwner("민지", REGION.마포구);
  const l = await newLetter(o.map.milemapId, opts);
  return { ...o, ...l };
}

/** 본문 사진 올리고 붙이기 */
export async function attachPhoto(b: Actor, letterId: number, file = "snow.jpg", ct = "image/jpeg", layout = { x: 0.5, y: 0.5, scale: 1 }) {
  const { key, put } = await upload(b, letterId, "LETTER_PHOTO", fixture(file), ct);
  if (put !== 200) throw new Error(`PUT 실패 ${put}`);
  const p = await b.patch(letterId, { photoKey: key, photoLayout: layout });
  if (p.status !== 204) throw new Error(`사진 붙이기 실패 ${p.status} ${p.text}`);
  return key;
}

/** 편지 행 · 배송 행 */
export const letterRow = (id: number) => {
  const [r] = sql(`select status, coalesce(sealed_at::text,''), coalesce(envelope::text,'') from letters where letter_id = ${Number(id)}`);
  const [status, sealedAt, envelope] = (r ?? "||").split("|");
  return { status, sealedAt, envelope };
};
export const deliveriesOf = (id: number) =>
  sql(`select recipient_user_id, arrival_sigungu_code, to_char(arrived_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI:SS') from deliveries where letter_id = ${Number(id)}`);

/** PNG 크기 · 색 형식(IHDR) */
export function pngInfo(buf: Buffer) {
  const sig = buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (!sig) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25] };
}

/** JPEG 에 EXIF(APP1 "Exif") 또는 GPS 표식이 있는지 */
export function jpegHasExif(buf: Buffer) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return false;
  let i = 2;
  while (i + 4 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    if (marker === 0xda) break; // 이미지 데이터 시작
    const len = buf.readUInt16BE(i + 2);
    if (marker === 0xe1 && buf.subarray(i + 4, i + 10).toString("latin1").startsWith("Exif")) return true;
    i += 2 + len;
  }
  return false;
}
export const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8;
export const isPng = (b: Buffer) => pngInfo(b) !== null;

/** JPEG 크기(SOF 마커) */
export function jpegSize(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return null;
}

export const S3_HOST = /s3\.localhost:4600/;

/** 브라우저가 가짜 S3 로 보낸 PUT 기록(본문 바이트 포함) */
export function recordS3Puts(page: import("@playwright/test").Page) {
  const puts: { url: string; type: string | undefined; body: Buffer; status?: number }[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && S3_HOST.test(r.url())) puts.push({ url: r.url(), type: r.headers()["content-type"], body: r.postDataBuffer() ?? Buffer.alloc(0) });
  });
  page.on("response", (r) => {
    if (r.request().method() === "PUT" && S3_HOST.test(r.url())) {
      const e = puts.find((p) => p.url === r.url() && p.status === undefined);
      if (e) e.status = r.status();
    }
  });
  return puts;
}

/** 브라우저 안에서 이미지 바이트를 디코드해 크기·네 귀퉁이 알파·평균색·흰 불투명 픽셀 비율을 봐요 */
export async function inspectImage(page: import("@playwright/test").Page, bytes: Buffer, type = "image/png") {
  return page.evaluate(async ({ b64, type }) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bin], { type }));
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const a = (x: number, y: number) => d[(y * c.width + x) * 4 + 3];
    let r = 0, g = 0, bl = 0, white = 0, opaque = 0;
    const n = c.width * c.height;
    for (let i = 0; i < n; i++) {
      r += d[i * 4]; g += d[i * 4 + 1]; bl += d[i * 4 + 2];
      if (d[i * 4 + 3] > 240) {
        opaque++;
        if (d[i * 4] > 245 && d[i * 4 + 1] > 245 && d[i * 4 + 2] > 245) white++;
      }
    }
    return {
      width: c.width, height: c.height,
      corners: [a(0, 0), a(c.width - 1, 0), a(0, c.height - 1), a(c.width - 1, c.height - 1)],
      avg: [r / n, g / n, bl / n].map(Math.round), whiteRatio: white / n, opaqueRatio: opaque / n,
    };
  }, { b64: bytes.toString("base64"), type });
}

/** 페이지 안에서 주소의 이미지를 받아 평균 색(CORS 로 받아요) */
export async function avgColorOf(page: import("@playwright/test").Page, url: string) {
  return page.evaluate(async (u) => {
    const blob = await (await fetch(u)).blob();
    const bmp = await createImageBitmap(blob);
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let r = 0, g = 0, b = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    return [r / n, g / n, b / n].map(Math.round);
  }, url);
}

/**
 * ui.ts startWritingUI 와 같지만, 부하가 클 때 hydration 직후 「편지 쓰기」 클릭이 사라지는 일이 있어서
 * 이동하지 않으면 한 번 더 눌러요(공유 도우미의 waitHydrated 가 시트 안 버튼까지는 못 기다리는 듯)
 */
export async function startWriting(page: import("@playwright/test").Page, milemapId: string, ownerName: string) {
  const { expect } = await import("@playwright/test");
  await page.goto(`/c/${milemapId}`);
  const write = new RegExp(`/c/${milemapId}/write$`);
  const btn = page.getByRole("button", { name: "편지 쓰기" });
  await expect(async () => {
    if (!write.test(page.url())) await btn.click({ timeout: 5_000 });
    await expect(page).toHaveURL(write, { timeout: 4_000 });
  }).toPass({ timeout: 30_000 });
  const body = page.getByRole("textbox", { name: `${ownerName}에게 쓸 편지` });
  await expect(body).toBeVisible();
  return body;
}
