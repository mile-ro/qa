import type { Page } from "@playwright/test";
import { newOwner, type Actor } from "../support/api";
import { REGION } from "../support/env";
import { envelope, expect, recordApi, sendLetterUI, sentPanel, test, writeToSealUI, type WriteOpts } from "../support/ui";
import { deliveriesOf, letterRow } from "../support/c-helpers";

const OWNER = "민지";
const SENT = sentPanel;
const SEAL = envelope;

/** 주인 A 와 이 브라우저(B)의 초안을 전달 화면(A08)까지 */
async function toSeal(page: Page, api: Actor, o: WriteOpts = {}) {
  const owner = await newOwner(OWNER, REGION.마포구);
  await writeToSealUI(page, owner.map.milemapId, OWNER, "행복한 크리스마스", o);
  return { ...owner, letterId: await draftId(api, owner.map.milemapId) };
}

/** 이 브라우저의 초안 ID(이미 있으면 200 으로 같은 초안). 봉인 전에만 불러요 */
async function draftId(api: Actor, milemapId: string): Promise<number> {
  return (await api.createLetter({ milemapId })).body.letterId;
}

test.describe("봉인 확인·완료 (화면)", () => {
  test("[TC-153] 본문·출발 지역만으로 봉인하면 C04 가 뜨고 A 에게 편지 1건", async ({ page, api }) => {
    const { a, map, letterId } = await toSeal(page, api);
    const sealRes = page.waitForResponse((r) => r.url().endsWith(`/api/letters/${letterId}/seal`));
    await sendLetterUI(page);
    const res = await sealRes;
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ shareUrl: null });
    await expect(SENT(page)).toBeVisible();
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-154] A08 에 닉네임, C04 에 받는 사람 이름과 내 요정이 맞게 보인다", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api, { outfit: "눈사람", nickname: "눈사람QA" });
    await expect(page.getByText("눈사람QA", { exact: true }), "A08 이름표").toBeVisible();
    expect((await api.getLetter(letterId)).body).toMatchObject({ senderNickname: "눈사람QA", envelopeDesign: "MILO_SNOWMAN", departureSigunguCode: REGION.해운대구 });
    await sendLetterUI(page);
    await expect(SENT(page).getByText(/민지의 마일섬에\s*내 요정이 떴어요/), "C04 받는 사람 = 민지").toBeVisible();
    await expect(page.getByRole("button", { name: /부산 해운대구 · 눈사람QA \(나\)/ }), "섬의 내 요정 = 고른 지역").toBeAttached();
  });

  test("[TC-252] 봉투를 짧게 누르면 보내지지 않고, 꾹 누르면 보내진다", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api);
    const log = recordApi(page);
    const box = (await SEAL(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    await page.waitForTimeout(1_500);
    expect(log.filter((r) => r.url.endsWith("/seal")), "짧게 누르면 요청 없음").toHaveLength(0);
    await expect(SEAL(page)).toBeVisible();
    await page.mouse.down();
    await expect(SENT(page)).toBeVisible({ timeout: 20_000 });
    await page.mouse.up();
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-156] 봉인 응답이 늦을 때 연타해도 요청 1번·배송 1건", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api);
    const log = recordApi(page);
    await page.route("**/api/letters/*/seal", async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });
    await sendLetterUI(page);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(SENT(page)).toBeVisible();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/seal"))).toHaveLength(1);
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-156] 첫 봉인 응답이 사라져도 다시 누르면 ALREADY_SEALED 를 성공으로 보고 C04, 배송 1건", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api);
    let n = 0;
    await page.route("**/api/letters/*/seal", async (route) => {
      if (++n === 1) {
        await route.fetch(); // 서버에서는 봉인됨
        return route.abort("connectionreset"); // 응답 유실
      }
      return route.continue();
    });
    await sendLetterUI(page);
    await expect(page.getByText(/인터넷 연결을 확인하고 다시 눌러 주세요|전달하지 못했어요/)).toBeVisible();
    expect(letterRow(letterId).status).toBe("SEALED");
    const again = page.waitForResponse((r) => r.url().endsWith("/seal"));
    await sendLetterUI(page);
    const r2 = await again;
    expect(r2.status()).toBe(409);
    expect((await r2.json()).code).toBe("ALREADY_SEALED");
    await expect(SENT(page)).toBeVisible();
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-158] 봉인 직전 쿠키를 잃으면 자동 봉인 없이 다시 연결 안내, 직접 다시 누를 때만 봉인", async ({ page, api, context }) => {
    const { a, map, letterId } = await toSeal(page, api);
    await context.clearCookies();
    const log = recordApi(page);
    await sendLetterUI(page);
    await expect(page.getByText(/다시 연결했어요/)).toBeVisible();
    await expect(page.getByText(/한 번 더 눌러 주세요/)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(SENT(page), "자동 봉인 없음").toBeHidden();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/seal")), "봉인 요청은 처음 한 번(401)뿐").toHaveLength(1);
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(0);
    await sendLetterUI(page);
    await expect(SENT(page)).toBeVisible();
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(letterRow(letterId).status, "잃어버린 옛 초안은 봉인되지 않음").toBe("DRAFT");
  });

  test("[TC-159] 봉인 뒤 뒤로 가면 C01 로 나가고, 앞으로 가도 봉인·위치 단계로 돌아가 중복 봉인하지 않는다", async ({ page, api }) => {
    const { map, letterId } = await toSeal(page, api);
    const log = recordApi(page);
    await sendLetterUI(page);
    await expect(SENT(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(SEAL(page)).toBeHidden();
    await page.goForward();
    await page.waitForTimeout(1500);
    await expect(SEAL(page)).toBeHidden();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeHidden();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/seal"))).toHaveLength(1);
    expect(log.filter((r) => r.method === "PATCH" && r.url.includes(`/api/letters/${letterId}`))).toHaveLength(0);
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-160] 마일섬 없는 B 가 C04 에서 「나도 받아 보기」를 누르면 /start, 보낸 편지는 유지", async ({ page, api }) => {
    const { a, map, letterId } = await toSeal(page, api);
    await sendLetterUI(page);
    await expect(SENT(page)).toBeVisible();
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await expect(page).toHaveURL(/\/start/);
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(letterRow(letterId).status).toBe("SEALED");
  });

  test("[TC-161] 이미 마일섬이 있는 B 는 C04 에서 새로 만들지 않고 내 마일섬으로 간다", async ({ page, api }) => {
    await api.session();
    const mine = await api.createMap("QA비", REGION.강남구);
    expect(mine.status).toBe(201);
    await toSeal(page, api);
    const log = recordApi(page);
    await sendLetterUI(page);
    await expect(SENT(page)).toBeVisible();
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await page.waitForTimeout(1500);
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps")), "새 마일섬 요청 없음").toHaveLength(0);
    await expect(page, "B의 기존 마일섬으로 이동").toHaveURL(/\/map(\?|$)/, { timeout: 3_000 });
  });
});
