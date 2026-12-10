// 테스트용 이미지를 브라우저 캔버스로 그려 fixtures/ 에 저장해요. 실행: node tools/make-fixtures.mjs
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage();

/** 브라우저에서 그림을 그려 dataURL 로 받아요 */
async function draw(name, w, h, type, quality, painter) {
  const data = await page.evaluate(
    async ([w, h, type, quality, src]) => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      new Function("ctx", "w", "h", src)(ctx, w, h);
      const blob = await new Promise((r) => c.toBlob(r, type, quality));
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ""; for (const b of buf) s += String.fromCharCode(b);
      return btoa(s);
    },
    [w, h, type, quality, painter],
  );
  const bytes = Buffer.from(data, "base64");
  writeFileSync(join(OUT, name), bytes);
  return bytes;
}

const scene = (bg, label) => `
  const g = ctx.createLinearGradient(0,0,w,h); g.addColorStop(0,'${bg}'); g.addColorStop(1,'#ffffff');
  ctx.fillStyle = g; ctx.fillRect(0,0,w,h);
  for (let i=0;i<60;i++){ ctx.fillStyle='rgba(255,255,255,0.8)'; ctx.beginPath(); ctx.arc((i*97)%w,(i*53)%h,6,0,7); ctx.fill(); }
  ctx.fillStyle='#123'; ctx.font='bold 64px sans-serif'; ctx.fillText('${label}', 40, h-60);`;

await draw("snow.jpg", 800, 600, "image/jpeg", 0.9, scene("#9fc5e8", "SNOW JPG"));
await draw("snow.png", 800, 600, "image/png", 1, scene("#9fc5e8", "SNOW PNG"));
await draw("snow.webp", 800, 600, "image/webp", 0.9, scene("#9fc5e8", "SNOW WEBP"));
await draw("red.jpg", 800, 600, "image/jpeg", 0.9, "ctx.fillStyle='#d22';ctx.fillRect(0,0,w,h);");
await draw("blue.jpg", 800, 600, "image/jpeg", 0.9, "ctx.fillStyle='#22d';ctx.fillRect(0,0,w,h);");
await draw("qa-private.jpg", 800, 600, "image/jpeg", 0.9, scene("#f4cccc", "QA-PRIVATE-072"));
// 비대칭 격자: 왼쪽 위만 빨강이라 확대·이동 결과를 눈으로 구분해요
await draw("grid.jpg", 1600, 900, "image/jpeg", 0.9, `
  ctx.fillStyle='#fff'; ctx.fillRect(0,0,w,h); ctx.strokeStyle='#333'; ctx.lineWidth=4;
  for(let x=0;x<w;x+=100){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}
  for(let y=0;y<h;y+=100){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
  ctx.fillStyle='#e33'; ctx.fillRect(0,0,400,300);`);
// 피사체 없음(단색)
await draw("blank.png", 800, 800, "image/png", 1, "ctx.fillStyle='#bcd';ctx.fillRect(0,0,w,h);");
// 피사체(이모지 고양이 · 사람). 실제 사진 대신이라 누끼 모델이 못 찾으면 테스트가 알려 줘요
await draw("portrait.png", 900, 900, "image/png", 1, `
  ctx.fillStyle='#e8e2d0'; ctx.fillRect(0,0,w,h);
  ctx.font='620px "Segoe UI Emoji","Noto Color Emoji",sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText('🐈', w/2, h/2+30);`);
await draw("portrait-b.png", 900, 900, "image/png", 1, `
  ctx.fillStyle='#d0e2e8'; ctx.fillRect(0,0,w,h);
  ctx.font='620px "Segoe UI Emoji","Noto Color Emoji",sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText('🐕', w/2, h/2+30);`);
// 이미 배경이 투명한 PNG(아이폰 꾹 눌러 딴 스티커 흉내)
await draw("transparent.png", 600, 600, "image/png", 1, `
  ctx.clearRect(0,0,w,h); ctx.fillStyle='#2a7'; ctx.beginPath(); ctx.arc(w/2,h/2,200,0,7); ctx.fill();
  ctx.fillStyle='#fff'; ctx.font='bold 90px sans-serif'; ctx.textAlign='center'; ctx.fillText('QA', w/2, h/2+30);`);
// 고해상도 휴대폰 사진(노이즈라 용량이 커요)
await draw("big.jpg", 4000, 3000, "image/jpeg", 0.92, `
  const img = ctx.createImageData(w, h); const d = img.data; let s = 7;
  for (let i=0;i<d.length;i+=4){ s=(s*1103515245+12345)&0x7fffffff; d[i]=(i/4%w)/w*255; d[i+1]=s&255; d[i+2]=((i/4/w)|0)/h*255; d[i+3]=255; }
  ctx.putImageData(img,0,0);`);
await browser.close();

// 깨진 이미지: PNG 서명 뒤가 쓰레기
writeFileSync(join(OUT, "broken.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2000, 7)]));

// EXIF GPS 가 든 JPEG: snow.jpg 의 SOI 바로 뒤에 APP1(Exif) 를 끼워요. GPS 위도 37도 33분, 경도 126도 54분
function exifWithGps() {
  const le = (n, b) => { const x = Buffer.alloc(b); b === 2 ? x.writeUInt16LE(n) : x.writeUInt32LE(n); return x; };
  const entry = (tag, type, count, value) => Buffer.concat([le(tag, 2), le(type, 2), le(count, 4), value.length === 4 ? value : Buffer.concat([value, Buffer.alloc(4 - value.length)])]);
  // IFD0: GPS 포인터 1개
  const ifd0Off = 8;
  const ifd0 = Buffer.concat([le(1, 2), entry(0x8825, 4, 1, le(26, 4)), le(0, 4)]); // 8 + 2 + 12 + 4 = 26 → GPS IFD 위치
  const gpsEntries = 4;
  const gpsIfdSize = 2 + gpsEntries * 12 + 4;
  const ratOff = 26 + gpsIfdSize;
  const rats = (vals) => Buffer.concat(vals.flatMap(([n, d]) => [le(n, 4), le(d, 4)]));
  const lat = rats([[37, 1], [33, 1], [0, 1]]);
  const lon = rats([[126, 1], [54, 1], [0, 1]]);
  const gps = Buffer.concat([
    le(gpsEntries, 2),
    entry(0x0001, 2, 2, Buffer.from("N\0")),
    entry(0x0002, 5, 3, le(ratOff, 4)),
    entry(0x0003, 2, 2, Buffer.from("E\0")),
    entry(0x0004, 5, 3, le(ratOff + 24, 4)),
    le(0, 4),
  ]);
  const tiff = Buffer.concat([Buffer.from("II"), le(42, 2), le(ifd0Off, 4), ifd0, gps, lat, lon]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), len, payload]);
}
const snow = readFileSync(join(OUT, "snow.jpg"));
writeFileSync(join(OUT, "exif-gps.jpg"), Buffer.concat([snow.subarray(0, 2), exifWithGps(), snow.subarray(2)]));
console.log("fixtures 완료:", OUT);
