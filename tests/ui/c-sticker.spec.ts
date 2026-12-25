import type { Page } from "@playwright/test";
import { Actor, newOwner, s3Request } from "../support/api";
import { REGION } from "../support/env";
import { envelope, expect, focusElf, openWriteUI, outfitStep, sendLetterUI, sentPanel, test, toBodyUI } from "../support/ui";
import { fixturePath, pngInfo, recordS3Puts } from "../support/c-helpers";

/** 마일로 옷 고르기 · 내 사진 얼굴. 사진 스티커(누끼) 케이스(TC-145~149, 238~240)는 입구가 없어져서 시트에서 제외 */
const OWNER = "민지";
const radio = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });

async function toOutfits(page: Page, api: Actor) {
  const o = await newOwner(OWNER, REGION.마포구);
  await openWriteUI(page, o.map.milemapId);
  const letterId: number = (await api.createLetter({ milemapId: o.map.milemapId })).body.letterId;
  return { ...o, letterId };
}

test.describe("마일로 옷 (화면)", () => {
  test("[TC-143] 산타를 골라 보내면 편지에 저장되고 완료 화면 · 친구 섬에 내 요정이 선다", async ({ page, api }) => {
    const { map, letterId } = await toOutfits(page, api);
    const body = await toBodyUI(page, OWNER, { outfit: "산타", nickname: "산타QA", region: ["마포", /서울 마포구/] });
    await body.fill("옷 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await sendLetterUI(page);
    await expect(sentPanel(page)).toBeVisible();
    expect((await api.getLetter(letterId)).body.envelopeDesign).toBe("MILO_SANTA");
    await expect.poll(async () => (await api.getMap(map.milemapId)).body.pins[0]?.envelopeDesign ?? "MILO_SANTA").toBe("MILO_SANTA");
    await page.goto(`/c/${map.milemapId}`);
    await focusElf(page, "산타QA");
    await expect(page.getByText("산타QA").last()).toBeVisible();
  });

  test("[TC-144] 옷을 번갈아 고르면 마지막 것만 저장되고 다시 들어와도 유지", async ({ page, api }) => {
    const { map, letterId } = await toOutfits(page, api);
    for (const name of ["산타", "붕어빵", "산타", "붕어빵"]) await radio(page, name).click();
    await expect(radio(page, "붕어빵")).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "붕어빵 요정에게 보내기" }).click();
    await expect.poll(async () => (await api.getLetter(letterId)).body.envelopeDesign).toBe("MILO_BUNGEO");
    await openWriteUI(page, map.milemapId);
    await expect(radio(page, "붕어빵")).toHaveAttribute("aria-checked", "true");
    await expect(radio(page, "산타")).toHaveAttribute("aria-checked", "false");
  });

  test("[TC-249] 옷마다 다른 편지지가 나오고 To · 본문 · From · 지역이 보인다", async ({ page, api }) => {
    test.setTimeout(150_000);
    await toOutfits(page, api);
    const papers = new Set<string>();
    for (const [i, name] of ["마일로", "산타", "눈사람", "루돌프", "붕어빵"].entries()) {
      if (i) {
        for (let n = 0; n < 3; n++) await page.getByRole("button", { name: "뒤로" }).click();
        await expect(outfitStep(page)).toBeVisible();
      }
      const body = await toBodyUI(page, OWNER, { outfit: name });
      await body.fill(`편지지 ${name}`);
      await expect(page.getByText(`To. ${OWNER}`)).toBeVisible();
      await expect(page.getByText(/^From\. /)).toBeVisible();
      await expect(page.getByText("부산 해운대구").first()).toBeVisible();
      papers.add(await page.locator("article").first().evaluate((el) => {
        const all = [el, ...el.querySelectorAll("*")];
        return all.map((e) => { const c = getComputedStyle(e); return `${c.backgroundImage}|${c.backgroundColor}|${c.borderImageSource}`; }).join(";") + [...el.querySelectorAll("img")].map((x) => x.getAttribute("src")).join(";");
      }));
    }
    expect(papers.size, "옷 5벌 = 편지지 5장").toBe(5);
  });
});

test.describe("내 사진으로 마일로 얼굴 (화면)", () => {
  const face = (page: Page) => page.getByLabel("내 사진으로 만들기");

  // 12/23부터 얼굴은 서버에 저장돼요(backend#92 · frontend#169). 가로 200px 이하 투명 PNG로 줄여 올리고, 새로고침해도 남고, 섬의 요정 얼굴로 보여요
  test("[TC-250] 사진을 골라 맞추고 채택 → 「원래 얼굴」로 되돌리면 서버 얼굴도 지워짐, 열 수 없는 파일은 안내", async ({ page, api }) => {
    const { letterId } = await toOutfits(page, api);
    await face(page).setInputFiles(fixturePath("broken.png"));
    await expect(page.getByText("이 사진은 열 수 없어요. 다른 사진을 골라 주세요")).toBeVisible();
    await face(page).setInputFiles(fixturePath("portrait.png"));
    await expect(page.getByRole("heading", { name: /얼굴을 타원에/ })).toBeVisible();
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(`/api/letters/${letterId}`) && (r.request().postData() ?? "").includes("characterFaceKey"));
    await page.getByRole("button", { name: "이 얼굴로 할게요" }).click();
    expect((await saved).status(), "얼굴 저장 PATCH").toBe(204);
    await expect(page.getByRole("button", { name: "원래 얼굴" })).toBeVisible();
    const removed = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/letters/${letterId}/character-face`));
    await page.getByRole("button", { name: "원래 얼굴" }).click();
    expect((await removed).status(), "얼굴 지우기 DELETE").toBe(204);
    await expect(page.getByRole("button", { name: "원래 얼굴" })).toHaveCount(0);
    await expect(face(page)).toBeAttached();
    expect((await api.getLetter(letterId)).body.characterFaceUrl, "지운 뒤 서버 얼굴 없음").toBeNull();
  });

  test("[TC-251] 얼굴은 200px 이하 PNG로 서버에 저장되고, 새로고침해도 남고, 보낸 뒤 섬 요정 얼굴로 누구에게나 보인다", async ({ page, api }) => {
    const { map, letterId } = await toOutfits(page, api);
    const puts = recordS3Puts(page);
    await face(page).setInputFiles(fixturePath("portrait.png"));
    await page.getByRole("button", { name: "이 얼굴로 할게요" }).click();
    await expect(page.getByRole("button", { name: "원래 얼굴" })).toBeVisible();
    const facePut = puts.find((x) => /character-face/.test(x.url));
    expect(facePut, "얼굴 업로드(S3 PUT)").toBeTruthy();
    expect(facePut!.type).toBe("image/png");
    const info = pngInfo(facePut!.body);
    expect(info, "PNG 파일").not.toBeNull();
    expect(info!.width, "가로 200px 이하").toBeLessThanOrEqual(200);
    expect(info!.height, "세로 200px 이하").toBeLessThanOrEqual(200);
    expect([4, 6], "투명 PNG(RGBA·회색+알파)").toContain(info!.colorType);
    const draft = await api.getLetter(letterId);
    expect(draft.body.characterFaceUrl, "초안 조회에 얼굴 주소").toMatch(/character-face/);
    await page.reload();
    await expect(outfitStep(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "원래 얼굴" }), "새로고침해도 얼굴 유지").toBeVisible();
    const body = await toBodyUI(page, OWNER, {});
    await body.fill("얼굴 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    await sendLetterUI(page);
    await expect(sentPanel(page)).toBeVisible();
    const stranger = await Actor.fresh("stranger");
    const pins = (await stranger.getMap(map.milemapId)).body.pins; // 친구에겐 letterId 가 없어요. 이 섬엔 이 편지 한 통
    expect(pins).toHaveLength(1);
    const pin = pins[0];
    expect(pin?.characterFaceUrl, "쿠키 없는 사람의 섬 응답에도 요정 얼굴").toMatch(/character-face/);
    const got = await s3Request(pin.characterFaceUrl, "GET");
    expect(got.status).toBe(200);
    expect(pngInfo(got.body)?.width, "읽기 주소로 받은 얼굴도 같은 PNG").toBe(info!.width);
    await stranger.dispose();
  });
});
