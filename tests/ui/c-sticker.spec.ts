import type { Page } from "@playwright/test";
import { newOwner, type Actor } from "../support/api";
import { REGION } from "../support/env";
import { expect, pickRegion, test } from "../support/ui";
import { fixturePath, inspectImage, pngInfo, recordS3Puts, s3Keys, startWriting } from "../support/c-helpers";

const OWNER = "민지";
const MODEL = "https://storage.googleapis.com/mediapipe-models/**";
const WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/**";
const STICKER_INPUT = (page: Page) => page.locator('input[type=file][accept*="image/heic"]');
const DONE = (page: Page) => page.getByText("스티커 완성");
const MAKING = (page: Page) => page.getByText("배경을 지우고 있어요");
const OBJECT_STEP = (page: Page) => page.getByText(/무엇에 담아/);

/** 주인 A + 이 브라우저(B)로 본문을 쓰고 A03(오브제 고르기)까지 */
async function toObjectStep(page: Page, api: Actor, content = "메리 크리스마스!") {
  const o = await newOwner(OWNER, REGION.마포구);
  const body = await startWriting(page, o.map.milemapId, OWNER);
  await body.fill(content);
  await page.getByRole("button", { name: "다 썼어요" }).click();
  await expect(OBJECT_STEP(page)).toBeVisible();
  const letterId: number = (await api.createLetter({ milemapId: o.map.milemapId })).body.letterId;
  return { ...o, letterId };
}

/** 위치(주인 동네라 지도 화면 안에 핀이 그려져요) → A08 */
async function locationToSeal(page: Page) {
  await pickRegion(page, "마포", /서울 마포구/);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
}

async function sealAndCheckEverywhere(page: Page, milemapId: string, srcPart: string, label: string) {
  await expect(page.locator(`img[src*="${srcPart}"]`), `A08 에 ${label}`).toHaveCount(1);
  await page.getByRole("button", { name: "봉인하기" }).click();
  await expect(page.getByText(/내 편지가 떴어요/)).toBeVisible();
  await expect(page.locator(`img[src*="${srcPart}"]`).first(), `C04 에 ${label}`).toBeVisible();
  await page.goto(`/c/${milemapId}`);
  await expect(page.locator(`img[src*="${srcPart}"]`).first(), `지도 핀에 ${label}`).toBeVisible();
}

test.describe("기본 오브제 (화면)", () => {
  test("[TC-143] 기본 오브제(선물상자)로 사진 없이 봉인하면 A08·C04·지도 핀에 같은 오브제", async ({ page, api }) => {
    const { map, letterId } = await toObjectStep(page, api);
    await page.getByRole("button", { name: "선물상자", exact: true }).click();
    await page.getByRole("button", { name: "선물상자에 담기" }).click();
    await locationToSeal(page);
    await sealAndCheckEverywhere(page, map.milemapId, "gift.webp", "선물상자");
    expect((await api.getLetter(letterId)).body.envelopeDesign).toBe("GIFT");
  });

  test("[TC-144] 오브제를 번갈아 고르면 마지막 것만 저장되고 다시 들어와도 유지", async ({ page, api }) => {
    const { letterId } = await toObjectStep(page, api);
    for (const name of ["트리", "붕어빵", "트리", "붕어빵"]) await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("button", { name: "붕어빵", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "붕어빵에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    expect((await api.getLetter(letterId)).body.envelopeDesign).toBe("BUNGEOPPANG");
    await page.reload(); // 다시 들어오면 C02 부터
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(page.getByRole("button", { name: "붕어빵", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "트리", exact: true })).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("누끼 스티커 (화면)", () => {
  test("[TC-145] 사진(고양이 그림)으로 누끼 스티커를 만들어 담으면 A08·C04·지도 핀에 같은 스티커, 본문 사진 칸은 독립", async ({ page, api }) => {
    test.setTimeout(120_000);
    const { map, letterId } = await toObjectStep(page, api);
    const puts = recordS3Puts(page);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(MAKING(page)).toBeVisible();
    await expect(DONE(page), "누끼 엔진이 portrait.png(고양이 그림)에서 주인공을 찾아야 함").toBeVisible({ timeout: 45_000 });
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    const saved = (await api.getLetter(letterId)).body;
    expect(saved.envelopeDesign).toBe("PHOTO");
    expect(saved.photo, "본문 사진 칸은 비어 있음").toBeNull();
    const key = new URL(saved.envelopeImageUrl).pathname.replace(/^\/(milero-qa\/)?/, "");
    const uploaded = puts[0].body.toString("base64");
    // 작성 중 화면(A08 · C04)은 방금 만든 스티커(blob:)를, 지도는 S3 주소를 보여 줘요. 둘 다 올린 PNG 와 같은 바이트인지 봐요
    const sameAsUploaded = async (label: string) => {
      const img = page.locator(`img[src^="blob:"], img[src*="${key}"]`).first();
      await expect(img, label).toBeVisible();
      const src = (await img.getAttribute("src"))!;
      const b64 = await page.evaluate(async (u) => {
        const buf = new Uint8Array(await (await fetch(u)).arrayBuffer());
        let s = "";
        for (const c of buf) s += String.fromCharCode(c);
        return btoa(s);
      }, src);
      expect(b64 === uploaded, `${label}: 올린 스티커와 같은 그림`).toBe(true);
    };
    await locationToSeal(page);
    await sameAsUploaded("A08");
    await page.getByRole("button", { name: "봉인하기" }).click();
    await expect(page.getByText(/내 편지가 떴어요/)).toBeVisible();
    await sameAsUploaded("C04");
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.locator(`img[src*="${key}"]`).first(), "지도 핀에 같은 스티커").toBeVisible();
    await sameAsUploaded("지도 핀");
  });

  test("[TC-238] 누끼 결과는 512×512 투명 PNG 한 장만 올라가고 원본 사진은 올라가지 않는다", async ({ page, api }) => {
    test.setTimeout(120_000);
    const { letterId } = await toObjectStep(page, api);
    const puts = recordS3Puts(page);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(DONE(page)).toBeVisible({ timeout: 45_000 });
    expect(puts, "만드는 동안에는 아무것도 올리지 않음").toHaveLength(0);
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain(`/letters/${letterId}/envelope/`);
    expect(puts[0].type).toBe("image/png");
    const info = pngInfo(puts[0].body)!;
    expect(info, "PNG 파일").not.toBeNull();
    expect([info.width, info.height]).toEqual([512, 512]);
    const px = await inspectImage(page, puts[0].body);
    expect(px.corners, "네 귀퉁이 투명").toEqual([0, 0, 0, 0]);
    expect(await s3Keys(`letters/${letterId}/`), "이 편지 폴더에는 envelope 파일 1개만").toEqual([expect.stringContaining(`letters/${letterId}/envelope/`)]);
  });

  test("[TC-146] 피사체 없는 사진은 실패를 알리고 다른 사진·기본 오브제로 갈 수 있다", async ({ page, api }) => {
    test.setTimeout(120_000);
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("blank.png"));
    await expect(page.getByText("물건을 찾지 못했어요")).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole("button", { name: "다른 사진 고르기" })).toBeVisible();
    await page.getByRole("button", { name: "기본 스티커로 할게요" }).click();
    await expect(OBJECT_STEP(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "봉투에 담기" })).toBeVisible();
  });

  test("[TC-147] 엔진이 느리면 8초 뒤 기본 오브제로 갈 수 있다", async ({ page, api }) => {
    await page.route(MODEL, () => { /* 응답하지 않음 */ });
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(MAKING(page)).toBeVisible();
    const useDefault = page.getByRole("button", { name: "기본 스티커로 할게요" });
    await expect(useDefault).toBeHidden();
    await expect(useDefault, "8초 뒤 기본 오브제 경로").toBeVisible({ timeout: 12_000 });
    await useDefault.click();
    await expect(page.getByRole("button", { name: "봉투에 담기" })).toBeVisible();
    await page.getByRole("button", { name: "봉투에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
  });

  test("[TC-147] 엔진이 30초 넘게 응답하지 않으면 시간 제한을 안내한다", async ({ page, api }) => {
    test.setTimeout(120_000);
    await page.route(MODEL, () => { /* 응답하지 않음 */ });
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(MAKING(page)).toBeVisible();
    await expect(page.getByText("너무 오래 걸려요. 다른 사진을 고르거나 기본 스티커를 써 주세요")).toBeVisible({ timeout: 40_000 });
    await expect(OBJECT_STEP(page)).toBeVisible();
  });

  test("[TC-148] 엔진(모델) 다운로드 실패면 안내하고 기본 오브제로 봉인까지 갈 수 있다", async ({ page, api }) => {
    await page.route(MODEL, (r) => r.abort("connectionfailed"));
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(page.getByText("인터넷 연결을 확인하고 다시 골라 주세요")).toBeVisible({ timeout: 30_000 });
    await expect(OBJECT_STEP(page)).toBeVisible();
    await page.getByRole("button", { name: "트리", exact: true }).click();
    await page.getByRole("button", { name: "트리에 담기" }).click();
    await locationToSeal(page);
    await page.getByRole("button", { name: "봉인하기" }).click();
    await expect(page.getByText(/내 편지가 떴어요/)).toBeVisible();
  });

  test("[TC-149] 처리 중 뒤로 가면 늦게 끝난 결과가 닫힌 단계를 다시 열지 않는다", async ({ page, api }) => {
    test.setTimeout(120_000);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(MODEL, async (r) => { await held; await r.continue(); });
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png"));
    await expect(MAKING(page)).toBeVisible();
    await page.getByRole("button", { name: "취소" }).click();
    await expect(OBJECT_STEP(page)).toBeVisible();
    release(); // P1 처리가 늦게 끝남
    await page.waitForTimeout(8000);
    await expect(DONE(page)).toBeHidden();
    await expect(MAKING(page)).toBeHidden();
    await expect(OBJECT_STEP(page)).toBeVisible();
  });

  test("[TC-149] 처리 중 다른 사진(P2)을 고르면 P1 이 늦게 끝나도 P2 결과가 유지된다", async ({ page, api }) => {
    test.setTimeout(120_000);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route(MODEL, async (r) => { await held; await r.continue(); });
    await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("portrait.png")); // P1: 엔진 대기
    await expect(MAKING(page)).toBeVisible();
    await page.getByRole("button", { name: "취소" }).click();
    // P2: 배경이 이미 투명해서 엔진 없이 바로 끝나요
    await STICKER_INPUT(page).setInputFiles(fixturePath("transparent.png"));
    await expect(DONE(page)).toBeVisible();
    const p2 = await page.getByRole("img", { name: "내 사진 스티커" }).getAttribute("src");
    release();
    await page.waitForTimeout(8000);
    await expect(DONE(page)).toBeVisible();
    expect(await page.getByRole("img", { name: "내 사진 스티커" }).getAttribute("src"), "P2 결과가 P1 으로 바뀌지 않음").toBe(p2);
  });

  test("[TC-239] 이미 배경이 투명한 PNG 는 엔진 없이 흰 테두리만 둘러 바로 스티커가 된다", async ({ page, api }) => {
    await page.route(MODEL, (r) => r.abort("connectionfailed"));
    await page.route(WASM, (r) => r.abort("connectionfailed"));
    const { letterId } = await toObjectStep(page, api);
    const puts = recordS3Puts(page);
    await STICKER_INPUT(page).setInputFiles(fixturePath("transparent.png"));
    await expect(DONE(page), "엔진을 막아도 스티커 완성(배경 지우기 건너뜀)").toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    expect(puts).toHaveLength(1);
    const info = pngInfo(puts[0].body)!;
    expect([info.width, info.height]).toEqual([512, 512]);
    const px = await inspectImage(page, puts[0].body);
    expect(px.corners).toEqual([0, 0, 0, 0]);
    expect(px.whiteRatio, "흰 테두리 픽셀이 있음").toBeGreaterThan(0.005);
    expect((await api.getLetter(letterId)).body.envelopeDesign).toBe("PHOTO");
  });

  test("[TC-240] 스티커를 담았다가 기본 오브제(트리)로 바꿔 봉인하면 A08·C04·지도 핀에 트리, 옛 스티커는 안 보임", async ({ page, api }) => {
    const { map, letterId } = await toObjectStep(page, api);
    await STICKER_INPUT(page).setInputFiles(fixturePath("transparent.png"));
    await expect(DONE(page)).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    const key = new URL((await api.getLetter(letterId)).body.envelopeImageUrl).pathname.replace(/^\/(milero-qa\/)?/, "");
    await page.getByRole("button", { name: "뒤로" }).click();
    await expect(OBJECT_STEP(page)).toBeVisible();
    await page.getByRole("button", { name: "트리", exact: true }).click();
    await page.getByRole("button", { name: "트리에 담기" }).click();
    await locationToSeal(page);
    await expect(page.locator(`img[src*="${key}"]`), "A08 에 옛 스티커 없음").toHaveCount(0);
    await sealAndCheckEverywhere(page, map.milemapId, "tree.webp", "트리");
    await expect(page.locator(`img[src*="${key}"]`), "지도에 옛 스티커 없음").toHaveCount(0);
    expect((await api.getLetter(letterId)).body.envelopeDesign).toBe("TREE");
    // 개봉 화면(C06)은 tests/clock/c-open.spec.ts
  });
});
