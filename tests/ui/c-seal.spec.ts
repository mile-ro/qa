import type { Page } from "@playwright/test";
import { newOwner, type Actor } from "../support/api";
import { REGION } from "../support/env";
import { expect, pickRegion, recordApi, test } from "../support/ui";
import { deliveriesOf, letterRow, startWriting } from "../support/c-helpers";

const OWNER = "민지";
const SENT = (page: Page) => page.getByText(/내 편지가 떴어요/);
const SEAL = (page: Page) => page.getByRole("button", { name: "봉인하기" });

/** 주인 A 와 이 브라우저(B)의 초안을 A08(봉인 확인)까지 */
async function toSeal(page: Page, api: Actor, opts: { content?: string; object?: string; region?: [string, RegExp] } = {}) {
  const o = await newOwner(OWNER, REGION.마포구);
  const body = await startWriting(page, o.map.milemapId, OWNER);
  await body.fill(opts.content ?? "행복한 크리스마스");
  await page.getByRole("button", { name: "다 썼어요" }).click();
  if (opts.object) await page.getByRole("button", { name: opts.object, exact: true }).click();
  await page.getByRole("button", { name: /에 담기$/ }).first().click();
  const [q, label] = opts.region ?? ["해운대", /부산 해운대구/];
  await pickRegion(page, q, label);
  await page.getByRole("button", { name: "다음" }).click();
  await expect(SEAL(page)).toBeVisible();
  const letterId = await draftId(api, o.map.milemapId);
  return { ...o, letterId };
}

/** 이 브라우저의 초안 ID(이미 있으면 200 으로 같은 초안). 봉인 전에만 불러요 */
async function draftId(api: Actor, milemapId: string): Promise<number> {
  return (await api.createLetter({ milemapId })).body.letterId;
}

test.describe("봉인 확인·완료 (화면)", () => {
  test("[TC-153] 본문·출발 지역만으로 봉인하면 C04 가 뜨고 A 에게 편지 1건", async ({ page, api }) => {
    const { a, map, letterId } = await toSeal(page, api);
    const sealRes = page.waitForResponse((r) => r.url().endsWith(`/api/letters/${letterId}/seal`));
    await SEAL(page).click();
    const res = await sealRes;
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ shareUrl: null });
    await expect(SENT(page)).toBeVisible();
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-154] A08·C04 에 실제 받는 사람 이름·고른 출발 지역·오브제가 맞게 보인다", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api, { object: "선물상자" });
    await expect(page.locator('img[src*="gift.webp"]'), "A08 오브제 = 선물상자").toHaveCount(1);
    const nick = (await api.getLetter(letterId)).body.senderNickname;
    await SEAL(page).click();
    await expect(page.getByRole("heading", { name: /민지 마일맵에\s*내 편지가 떴어요/ }), "C04 받는 사람 = 민지").toBeVisible();
    await expect(page.getByText(`${nick} · 나`)).toBeVisible();
    await expect(page.locator('img[src*="gift.webp"]').first(), "C04 오브제 = 선물상자").toBeVisible();
    // 기대 결과의 「출발 지역」「편지 수」는 C04 에 표시 칸이 없어요(편지 수는 그림 속 다른 핀으로만 보여서 검사하지 않아요)
    await expect.soft(page.getByText(/해운대/), "기대: C04 에 B가 고른 출발 지역(부산 해운대구) 표시. 실제: C04(SentStep)에 출발 지역 표시가 없음(fe src/features/map-letter/ui/SentStep.tsx)").toBeVisible({ timeout: 2_000 });
  });

  test("[TC-156] 봉인 응답이 늦을 때 연타해도 요청 1번·배송 1건", async ({ page, api }) => {
    const { letterId } = await toSeal(page, api);
    const log = recordApi(page);
    await page.route("**/api/letters/*/seal", async (route) => {
      await new Promise((r) => setTimeout(r, 2000));
      await route.continue();
    });
    await SEAL(page).click();
    await SEAL(page).click({ force: true, timeout: 1000 }).catch(() => undefined);
    await SEAL(page).click({ force: true, timeout: 1000 }).catch(() => undefined);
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
    await SEAL(page).click();
    await expect(page.getByText(/인터넷 연결을 확인하고 다시 눌러 주세요|봉인하지 못했어요/)).toBeVisible();
    expect(letterRow(letterId).status).toBe("SEALED");
    const again = page.waitForResponse((r) => r.url().endsWith("/seal"));
    await SEAL(page).click();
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
    await SEAL(page).click();
    await expect(page.getByText(/다시 연결했어요/)).toBeVisible();
    await expect(page.getByText(/한 번 더 눌러 주세요/)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(SENT(page), "자동 봉인 없음").toBeHidden();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/seal")), "봉인 요청은 처음 한 번(401)뿐").toHaveLength(1);
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(0);
    await SEAL(page).click();
    await expect(SENT(page)).toBeVisible();
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(letterRow(letterId).status, "잃어버린 옛 초안은 봉인되지 않음").toBe("DRAFT");
  });

  test("[TC-159] 봉인 뒤 뒤로 가면 C01 로 나가고, 앞으로 가도 봉인·위치 단계로 돌아가 중복 봉인하지 않는다", async ({ page, api }) => {
    const { map, letterId } = await toSeal(page, api);
    const log = recordApi(page);
    await SEAL(page).click();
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

  test("[TC-160] 마일맵 없는 B 가 C04 에서 「나도 받아 보기」를 누르면 /start, 보낸 편지는 유지", async ({ page, api }) => {
    const { a, map, letterId } = await toSeal(page, api);
    await SEAL(page).click();
    await expect(SENT(page)).toBeVisible();
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await expect(page).toHaveURL(/\/start/);
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(letterRow(letterId).status).toBe("SEALED");
  });

  test("[TC-161] 이미 마일맵이 있는 B 는 C04 에서 새로 만들지 않고 내 마일맵으로 간다", async ({ page, api }) => {
    await api.session();
    const mine = await api.createMap("QA비", REGION.강남구);
    expect(mine.status).toBe(201);
    await toSeal(page, api);
    const log = recordApi(page);
    await SEAL(page).click();
    await expect(SENT(page)).toBeVisible();
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await page.waitForTimeout(1500);
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps")), "새 마일맵 요청 없음").toHaveLength(0);
    await expect(page, "기대: B의 기존 마일맵(/map)으로 이동. 실제: 「이미 마일맵이 있어요」 토스트만 뜨고 C04 에 머묾(fe src/app/c/[mapId]/write/WriteFlow.tsx onMakeMine)").toHaveURL(/\/map(\?|$)/, { timeout: 3_000 });
  });
});
