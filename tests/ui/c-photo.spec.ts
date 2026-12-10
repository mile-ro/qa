import type { Page } from "@playwright/test";
import { newOwner, upload } from "../support/api";
import { REGION } from "../support/env";
import { expect, recordApi, test } from "../support/ui";
import {
  attachPhoto, avgColorOf, startWriting, fixture, fixturePath, isJpeg, jpegHasExif, jpegSize, recordS3Puts, s3Object, S3_HOST,
} from "../support/c-helpers";
import { Actor } from "../support/api";

const OWNER = "민지";
const PHOTO = (page: Page) => page.getByRole("img", { name: "편지에 붙인 사진" });
const SLOT = (page: Page) => page.getByRole("button", { name: /사진 붙이기 \(선택\)|사진 올리는 중/ });
/** 사진 칸의 파일 입력(빈 칸 · 붙인 칸 모두 숨은 input 하나) */
const PICKER = (page: Page) => page.locator("article input[type=file]");

/** 주인 A 를 만들고 이 브라우저(B)로 C02 를 열어요. 초안 ID 도 돌려줘요 */
async function openCompose(page: Page, api: Actor) {
  const o = await newOwner(OWNER, REGION.마포구);
  const body = await startWriting(page, o.map.milemapId, OWNER);
  const letterId: number = (await api.createLetter({ milemapId: o.map.milemapId })).body.letterId;
  return { ...o, body, letterId };
}

async function pick(page: Page, file: string) {
  await PICKER(page).setInputFiles(fixturePath(file));
}

const savedPhoto = async (api: Actor, letterId: number) => (await api.getLetter(letterId)).body.photo;

test.describe("본문 사진 (화면)", () => {
  test("[TC-118] JPEG·PNG·WebP 사진이 미리보기에 보이고 S3 주소로 올라가 편지에 붙는다", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    const puts = recordS3Puts(page);
    for (const [i, f] of ["snow.jpg", "snow.png", "snow.webp"].entries()) {
      await pick(page, f);
      await expect(PHOTO(page), `${f} 미리보기`).toBeVisible();
      await expect.poll(() => PHOTO(page).evaluate((img: HTMLImageElement) => img.naturalWidth), { message: `${f} 미리보기 그림이 그려짐` }).toBeGreaterThan(0);
      const p = await savedPhoto(api, letterId);
      expect(p, `${f} 가 편지 GET 에 붙음`).not.toBeNull();
      expect(puts, `${f} 업로드는 S3 사전 서명 주소로`).toHaveLength(i + 1);
      expect(puts[i].url).toMatch(S3_HOST);
      expect(puts[i].url).toContain("X-Amz-Signature");
      expect(puts[i].status).toBe(200);
      expect(p.url).toContain(new URL(puts[i].url).pathname.slice(1));
      if (i < 2) {
        await page.getByRole("button", { name: "사진 빼기" }).click();
        await expect(SLOT(page)).toBeVisible();
      }
    }
  });

  test("[TC-118] 아이폰 사파리 엔진에서도 JPEG·PNG 사진이 S3 로 올라가 붙는다 @webkit", async ({ page, api }) => {
    // WebP 는 Windows 용 Playwright WebKit 이 디코드하지 못해(이 빌드 한계) 크롬에서만 봐요. 실기기 사파리는 수동
    const { letterId } = await openCompose(page, api);
    const puts = recordS3Puts(page);
    for (const [i, f] of ["snow.jpg", "snow.png"].entries()) {
      await pick(page, f);
      await expect(PHOTO(page), `${f} 미리보기`).toBeVisible();
      expect(await savedPhoto(api, letterId)).not.toBeNull();
      expect(puts[i]?.url).toMatch(S3_HOST);
      if (i === 0) {
        await page.getByRole("button", { name: "사진 빼기" }).click();
        await expect(SLOT(page)).toBeVisible();
      }
    }
  });

  test("[TC-119] 끌기·확대한 배치가 자동 저장되고 다시 열어도 16:9 틀에 같은 배치", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    await pick(page, "grid.jpg");
    const img = PHOTO(page);
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    const frame = img.locator("..");
    const box = (await frame.boundingBox())!;
    expect(Math.abs(box.width / box.height - 16 / 9), "사진 틀 16:9").toBeLessThan(0.03);
    // 휠로 확대 → 끌어서 옮기기
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.6);
    await page.mouse.wheel(0, -300);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2 - 20, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await savedPhoto(api, letterId))?.layout?.scale ?? 1, { message: "확대 배치가 자동 저장됨" }).toBeGreaterThan(1.05);
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    const saved = (await savedPhoto(api, letterId)).layout;
    expect(saved.x === 0.5 && saved.y === 0.5, "끌어서 옮긴 위치도 저장됨").toBe(false);
    const style = await img.getAttribute("style");

    await page.reload();
    await expect(PHOTO(page)).toBeVisible();
    expect(await PHOTO(page).getAttribute("style"), "다시 열어도 같은 배치").toBe(style);
    const box2 = (await PHOTO(page).locator("..").boundingBox())!;
    expect(Math.abs(box2.width / box2.height - 16 / 9)).toBeLessThan(0.03);
    // 개봉 화면(C06)의 같은 배치는 tests/clock/c-open.spec.ts
  });

  test("[TC-120] 사진 교체 뒤 미리보기·다시 열기 모두 새 사진 한 장만", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    await pick(page, "red.jpg");
    await expect(PHOTO(page)).toBeVisible();
    const p1 = await savedPhoto(api, letterId);
    const k1 = new URL(p1.url).pathname.slice(1).replace(/^milero-qa\//, "");
    await page.getByRole("button", { name: "사진 빼기" }).click();
    await expect(SLOT(page)).toBeVisible();
    await pick(page, "blue.jpg");
    await expect(PHOTO(page)).toBeVisible();
    await expect(PHOTO(page)).toHaveCount(1);
    const p2 = await savedPhoto(api, letterId);
    expect(p2.url).not.toBe(p1.url);
    expect((await s3Object(k1)).status, "이전 사진 파일은 지워짐").toBe(404);
    await page.reload();
    await expect(PHOTO(page)).toHaveCount(1);
    const src = (await PHOTO(page).getAttribute("src"))!;
    const [r, , b] = await avgColorOf(page, src);
    expect(b, "다시 열면 파란 사진(P2)").toBeGreaterThan(r);
  });

  test("[TC-121] 사진 빼기 뒤 다시 들어와도 사진 없음, 본문은 유지", async ({ page, api }) => {
    const { body, letterId } = await openCompose(page, api);
    await body.fill("사진 삭제 후 보존");
    await pick(page, "snow.jpg");
    await expect(PHOTO(page)).toBeVisible();
    const del = page.waitForResponse((r) => r.request().method() === "DELETE" && /\/photo$/.test(r.url()));
    await page.getByRole("button", { name: "사진 빼기" }).click();
    expect((await del).status()).toBe(204);
    await expect(SLOT(page)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("사진 삭제 후 보존");
    await expect(PHOTO(page)).toHaveCount(0);
    expect(await savedPhoto(api, letterId)).toBeNull();
  });

  test("[TC-123] 파일 선택 취소는 그대로, 손상 이미지는 안내 후 다시 고를 수 있고 기존 사진 유지", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    // 취소
    const chooser = page.waitForEvent("filechooser");
    await SLOT(page).click();
    await (await chooser).setFiles([]);
    await expect(SLOT(page)).toBeVisible();
    // 손상 이미지(빈 칸)
    await pick(page, "broken.png");
    await expect(page.getByText("이 사진은 열 수 없어요. 다른 사진을 골라 주세요")).toBeVisible();
    await expect(SLOT(page), "다시 고를 수 있는 빈 칸").toBeVisible();
    // 정상 사진 붙인 뒤 손상 이미지로 바꾸려 해도 기존 사진은 남음
    await pick(page, "snow.jpg");
    await expect(PHOTO(page)).toBeVisible();
    const before = await savedPhoto(api, letterId);
    await pick(page, "broken.png");
    await expect(page.getByText("이 사진은 열 수 없어요. 다른 사진을 골라 주세요")).toBeVisible();
    await expect(PHOTO(page)).toBeVisible();
    expect((await savedPhoto(api, letterId)).url.split("?")[0]).toBe(before.url.split("?")[0]);
  });

  test("[TC-124] 큰 휴대폰 사진(4000×3000, 7.8MB)은 줄여서 5MB 안으로 올라간다", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    const puts = recordS3Puts(page);
    await pick(page, "big.jpg");
    await expect(PHOTO(page)).toBeVisible({ timeout: 30_000 });
    expect(puts).toHaveLength(1);
    const sent = puts[0].body;
    expect(sent.length).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(isJpeg(sent)).toBe(true);
    const size = jpegSize(sent)!;
    expect(Math.max(size.width, size.height), "긴 변 1600px 로 줄임").toBeLessThanOrEqual(1600);
    expect(await savedPhoto(api, letterId)).not.toBeNull();
  });

  test("[TC-127] 사진을 올리는 중 「다 썼어요」를 누르면 안내, 끝난 뒤 넘어갈 수 있다", async ({ page, api }) => {
    const { body } = await openCompose(page, api);
    await body.fill("업로드 중 진행");
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(S3_HOST, async (route) => {
      if (route.request().method() === "PUT") await held;
      await route.continue();
    });
    await pick(page, "snow.jpg");
    await expect(page.getByRole("button", { name: "사진 올리는 중…" })).toBeVisible();
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(page.getByText("사진을 올리는 중이에요. 잠시만 기다려 주세요")).toBeVisible();
    await expect(page.getByText("무엇에 담아")).toBeHidden();
    release();
    await expect(PHOTO(page)).toBeVisible();
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(page.getByText(/무엇에 담아/)).toBeVisible();
  });

  test("[TC-128] 첫 PUT 403 이면 새 주소를 한 번만 받아 다시 올리고 붙는다", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    const log = recordApi(page);
    let puts = 0;
    await page.route(S3_HOST, async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      puts++;
      if (puts === 1) return route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, body: "<Error><Code>AccessDenied</Code></Error>" });
      return route.continue();
    });
    await pick(page, "snow.jpg");
    await expect(PHOTO(page)).toBeVisible();
    expect(log.filter((r) => r.url.includes("/photo/upload-url"))).toHaveLength(2);
    expect(puts).toBe(2);
    expect(await savedPhoto(api, letterId)).not.toBeNull();
  });

  test("[TC-129] PUT 이 두 번 다 403 이면 더 시도하지 않고 실패 안내, 본문·기존 사진 보존", async ({ page, api }) => {
    const { body, letterId } = await openCompose(page, api);
    await body.fill("본문 보존");
    await pick(page, "snow.jpg");
    await expect(PHOTO(page)).toBeVisible();
    const before = (await savedPhoto(api, letterId)).url.split("?")[0];
    const log = recordApi(page);
    let puts = 0;
    await page.route(S3_HOST, async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      puts++;
      return route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, body: "<Error><Code>AccessDenied</Code></Error>" });
    });
    await pick(page, "red.jpg"); // 붙인 칸의 숨은 입력으로 새 사진
    await expect(page.getByText("사진을 붙이지 못했어요. 다시 골라 주세요")).toBeVisible();
    await page.waitForTimeout(1000);
    expect(puts, "PUT 은 두 번까지만").toBe(2);
    expect(log.filter((r) => r.url.includes("/photo/upload-url"))).toHaveLength(2);
    await expect(body).toHaveValue("본문 보존");
    await expect(PHOTO(page)).toBeVisible();
    expect((await savedPhoto(api, letterId)).url.split("?")[0]).toBe(before);
  });

  test("[TC-130] 주소 발급 5xx·S3 연결 오류는 안내하고 붙었다고 표시하지 않으며, 복구 뒤 다시 붙일 수 있다", async ({ page, api }) => {
    const { letterId } = await openCompose(page, api);
    // ① 주소 발급 500
    await page.route("**/api/letters/*/photo/upload-url", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) }));
    await pick(page, "snow.jpg");
    await expect(page.getByText("사진을 붙이지 못했어요. 다시 골라 주세요")).toBeVisible();
    await expect(PHOTO(page)).toHaveCount(0);
    await expect(SLOT(page)).toBeVisible();
    await page.unroute("**/api/letters/*/photo/upload-url");
    // ② S3 연결 끊김
    await page.route(S3_HOST, (route) => (route.request().method() === "PUT" ? route.abort("connectionfailed") : route.continue()));
    await pick(page, "snow.jpg");
    await expect(page.getByText(/인터넷 연결을 확인해 주세요|사진을 붙이지 못했어요/)).toBeVisible();
    await expect(PHOTO(page)).toHaveCount(0);
    expect(await savedPhoto(api, letterId)).toBeNull();
    await page.unroute(S3_HOST);
    // 복구
    await pick(page, "snow.jpg");
    await expect(PHOTO(page)).toBeVisible();
    expect(await savedPhoto(api, letterId)).not.toBeNull();
  });

  test("[TC-138] 작성 중 사진 읽기 주소가 깨지면 새 주소로 보이고, 화면의 최신 본문은 덮이지 않는다", async ({ page, api }) => {
    const o = await newOwner(OWNER);
    // 이 브라우저(B)로 초안 + 사진 + 저장된 본문
    await api.session();
    const letterId: number = (await api.createLetter({ milemapId: o.map.milemapId })).body.letterId;
    await api.patch(letterId, { content: "저장된 이전 내용" });
    await attachPhoto(api, letterId, "snow.jpg");
    let gets = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(S3_HOST, async (route) => {
      if (route.request().method() !== "GET" || !route.request().url().includes("/photo/")) return route.continue();
      gets++;
      if (gets === 1) {
        await held; // 본문을 고친 뒤에 만료 실패가 오게
        return route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" }, body: "<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>" });
      }
      return route.continue();
    });
    const log = recordApi(page);
    const body = await startWriting(page, o.map.milemapId, OWNER);
    await expect(body).toHaveValue("저장된 이전 내용");
    const firstSrc = await PHOTO(page).getAttribute("src");
    await body.fill("화면에서 수정한 값");
    // 사전 서명 주소는 X-Amz-Date 가 초 단위라 같은 초에 다시 받으면 주소가 똑같아 <img> 가 다시 안 불러요.
    // 실제 만료(5분 뒤)와 같게 1초 넘게 지난 뒤 실패를 돌려줘요
    await page.waitForTimeout(1200);
    release();
    await expect.poll(() => PHOTO(page).getAttribute("src"), { message: "새 읽기 주소로 바뀜" }).not.toBe(firstSrc);
    await expect.poll(() => PHOTO(page).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
    expect(log.filter((r) => r.method === "GET" && new RegExp(`/api/letters/${letterId}$`).test(r.url)).length, "편지를 한 번 다시 받음").toBeGreaterThanOrEqual(1);
    await expect(body, "최신 본문이 저장본으로 덮이지 않음").toHaveValue("화면에서 수정한 값");
  });

  test("[TC-237] EXIF(GPS)가 든 사진은 다시 그려서 EXIF 없이 올라간다", async ({ page, api }) => {
    const original = fixture("exif-gps.jpg");
    expect(jpegHasExif(original), "fixture 에 EXIF 가 있어야 함").toBe(true);
    const { letterId } = await openCompose(page, api);
    const puts = recordS3Puts(page);
    await pick(page, "exif-gps.jpg");
    await expect(PHOTO(page)).toBeVisible();
    expect(puts).toHaveLength(1);
    const sent = puts[0].body;
    expect(Buffer.compare(sent, original), "원본 바이트가 그대로 올라가면 안 됨").not.toBe(0);
    expect(isJpeg(sent)).toBe(true);
    expect(jpegHasExif(sent), "올라간 파일에 EXIF 없음").toBe(false);
    expect(sent.includes(Buffer.from("GPS")), "GPS 표식 없음").toBe(false);
    const key = new URL((await savedPhoto(api, letterId)).url).pathname.replace(/^\/(milero-qa\/)?/, "");
    const stored = await s3Object(key);
    expect(jpegHasExif(stored.bytes), "S3 에 저장된 파일에도 EXIF 없음").toBe(false);
  });

  test("[TC-236] HEIC 를 고를 수 있게 열려 있다(실기기 변환은 수동)", async ({ page, api }) => {
    await openCompose(page, api);
    const accept = await PICKER(page).getAttribute("accept");
    expect(accept).toContain("image/heic");
  });
});

test.describe("스티커와 본문 사진 · 핀 읽기 주소 (화면)", () => {
  test("[TC-142] 본문 사진만 빼도 봉투 스티커는 봉인·완료·지도에 그대로", async ({ page, api }) => {
    const o = await newOwner(OWNER);
    await api.session();
    const letterId: number = (await api.createLetter({ milemapId: o.map.milemapId })).body.letterId;
    await api.patch(letterId, { content: "스티커와 사진" });
    await attachPhoto(api, letterId, "snow.jpg");
    const st = await upload(api, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    await api.patch(letterId, { envelopeImageKey: st.key, envelopeDesign: "PHOTO" });

    await startWriting(page, o.map.milemapId, OWNER);
    await page.getByRole("button", { name: "사진 빼기" }).click();
    await expect(SLOT(page)).toBeVisible();
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    // 핀은 지도 화면 안에 있어야 그려져서(MapCanvas querySourceFeatures) 주인 동네에서 보내요
    await page.getByRole("searchbox", { name: "동네, 구 이름" }).fill("마포");
    await page.getByRole("button", { name: /서울 마포구/ }).first().click();
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
    await expect(page.locator(`img[src*="${st.key}"]`), "A08 에 스티커").toHaveCount(1);
    await page.getByRole("button", { name: "봉인하기" }).click();
    await expect(page.getByText(/내 편지가 떴어요/)).toBeVisible();
    await expect(page.locator(`img[src*="${st.key}"]`), "C04 에 스티커").toHaveCount(1);
    expect((await api.getLetter(letterId)).body.photo).toBeNull();
    await page.goto(`/c/${o.map.milemapId}`);
    await expect(page.locator(`img[src*="${st.key}"]`).first(), "지도 핀에 스티커").toBeVisible();
  });

  /** 주인 동네에서 보낸 사진 스티커 편지 한 통이 있는 마일맵 */
  async function stickerPinMap() {
    const o = await newOwner(OWNER);
    const b = await Actor.fresh();
    await b.session();
    const letterId: number = (await b.createLetter({ milemapId: o.map.milemapId })).body.letterId;
    await b.patch(letterId, { content: "핀", sigunguCode: REGION.마포구 }); // 지도 화면 안에 핀이 그려지게
    const st = await upload(b, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    await b.patch(letterId, { envelopeImageKey: st.key, envelopeDesign: "PHOTO" });
    await b.seal(letterId);
    return { o, key: st.key };
  }
  const expired = { status: 403, headers: { "access-control-allow-origin": "*" }, body: "<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>" };

  // 마일맵 GET 은 dev 서버에서 처음에 2번 나가요(기준). 첫 스티커 실패 이후에 나간 GET 만 세요
  test("[TC-137] 지도 핀 스티커 주소가 만료되면 마일맵을 한 번 다시 받아 새 주소로 보인다", async ({ page }) => {
    const { o, key } = await stickerPinMap();
    const log = recordApi(page);
    const mapCalls = () => log.filter((r) => r.method === "GET" && r.url.endsWith(`/api/milemaps/${o.map.milemapId}`)).length;
    let gets = 0;
    let atFail = -1;
    await page.route(S3_HOST, async (route) => {
      if (route.request().method() === "GET" && route.request().url().includes("/envelope/") && ++gets === 1) {
        atFail = mapCalls();
        await new Promise((r) => setTimeout(r, 1200)); // 같은 초에 다시 받으면 서명 주소가 똑같아요(X-Amz-Date 초 단위)
        return route.fulfill(expired);
      }
      return route.continue();
    });
    await page.goto(`/c/${o.map.milemapId}`);
    await expect.poll(() => atFail, { message: "첫 스티커 GET 이 만료로 실패" }).toBeGreaterThan(0);
    await expect.poll(() => mapCalls() - atFail, { message: "실패 뒤 마일맵 재조회 1번" }).toBe(1);
    const pinImg = page.locator(`img[src*="${key}"]`).first();
    await expect.poll(() => pinImg.evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0)), { message: "새 주소로 스티커가 보임" }).toBeGreaterThan(0);
    await page.waitForTimeout(2000);
    expect(mapCalls() - atFail).toBe(1);
  });

  test("[TC-137] 핀 스티커 주소가 계속 실패해도 무한 요청 없이 기본 이미지가 보인다", async ({ page }) => {
    const { o, key } = await stickerPinMap();
    const log = recordApi(page);
    const mapCalls = () => log.filter((r) => r.method === "GET" && r.url.endsWith(`/api/milemaps/${o.map.milemapId}`)).length;
    let atFail = -1;
    await page.route(S3_HOST, (route) => {
      if (route.request().method() === "GET" && route.request().url().includes("/envelope/")) {
        if (atFail < 0) atFail = mapCalls();
        return route.fulfill(expired);
      }
      return route.continue();
    });
    await page.goto(`/c/${o.map.milemapId}`);
    await expect.poll(() => atFail).toBeGreaterThan(0);
    await page.waitForTimeout(6000);
    expect(mapCalls() - atFail, "실패 뒤 재조회는 1번뿐(무한 요청 없음)").toBe(1);
    const shown = await page.locator(`img[src*="${key}"], img[src*="/seasons/christmas/objects/"]`).first().evaluate((i: HTMLImageElement) => ({ src: i.src, w: i.naturalWidth }));
    expect(shown.w > 0 && shown.src.includes("/seasons/christmas/objects/"), "기대: 계속 실패하면 핀에 기본 이미지. 실제: RemoteImage 에 대체 그림이 없어 깨진 스티커 이미지로 남음(fe src/shared/ui/RemoteImage.tsx onError, entities/christmas-map/ui/PinMarker.tsx)").toBe(true);
  });
});
