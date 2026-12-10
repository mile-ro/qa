import type { Page } from "@playwright/test";
import { Actor, newLetter, newOwner } from "../support/api";
import { REGION, SEASON_END } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { expect, test } from "../support/ui";
import { AFTER_END, AFTER_OPEN, asOwner, COLLECTING, dragMapTo, extraPage, ownerWithSealed, useServerDate } from "../support/e-helpers";

/**
 * e 범위: 시즌 종료 C08 (TC-194~197). 시즌 종료 = 2027-01-01 00:00 KST. clock 프로젝트에서 한 줄로 돌려요.
 */
test.afterEach(async () => {
  await resetServerTime();
});

const seasonEnd = (page: Page) => page.getByRole("alertdialog").filter({ hasText: /크리스마스 시즌이\s*종료됐어요/ });
const header = (page: Page) => page.getByRole("heading", { name: "민지의 마일맵" });

test("[TC-194] 12/31 23:59:59 는 개봉 상태대로 OPENED · READY_TO_OPEN, 1/1 00:00 부터 CLOSED 이고 C08", async ({ page }) => {
  const opened = await ownerWithSealed([{ content: "다 읽은 지도" }]);
  const unread = await ownerWithSealed([{ content: "안 읽은 지도" }]);
  await setServerTime(AFTER_OPEN);
  expect((await opened.a.open(opened.letters[0].letterId)).status).toBe(200);
  await setServerTime("2026-12-31T23:59:59.000+09:00");
  const [o1, u1] = await Promise.all([opened.a.getMap(opened.map.milemapId), unread.a.getMap(unread.map.milemapId)]);
  expect(o1.body.status, "직전: 다 연 지도").toBe("OPENED");
  expect(u1.body.status, "직전: 안 연 편지 남은 지도").toBe("READY_TO_OPEN");
  await setServerTime(SEASON_END);
  const [o2, u2] = await Promise.all([opened.a.getMap(opened.map.milemapId), unread.a.getMap(unread.map.milemapId)]);
  expect(o2.body.status, "종료 정각").toBe("CLOSED");
  expect(u2.body.status, "종료 정각").toBe("CLOSED");
  // 화면: C08
  await useServerDate(page);
  await asOwner(page, unread.token);
  await page.goto("/map");
  await expect(seasonEnd(page), "C08 시즌 종료 팝업").toBeVisible();
  await expect(page).toHaveURL(/\/map$/);
});

test("[TC-195] C08 을 닫고 같은 브라우저로 다시 오면 팝업이 반복되지 않고 지도를 계속 본다", async ({ page }) => {
  const { token } = await ownerWithSealed([{ content: "종료 뒤 지도", region: REGION.마포구 }]);
  await setServerTime(AFTER_END);
  await useServerDate(page);
  await asOwner(page, token);
  await page.goto("/map");
  await expect(seasonEnd(page)).toBeVisible();
  await seasonEnd(page).getByRole("button", { name: "닫기" }).click();
  await expect(seasonEnd(page)).toBeHidden();
  await expect(header(page), "닫은 뒤 지도").toBeVisible();
  await page.goto("/map");
  await expect(header(page)).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(seasonEnd(page), "같은 브라우저 · 지도에서 반복 없음").toHaveCount(0);
  await expect(page.getByText("편지 1통")).toBeVisible();
});

test("[TC-196] CLOSED 지도에서 안 읽은 편지 · 읽은 편지 핀을 각각 눌러 읽고, 개봉 API 는 200", async ({ page }) => {
  const { token, a, letters } = await ownerWithSealed([{ content: "종료 뒤 처음 읽기", region: REGION.마포구 }, { content: "이미 읽은 편지", region: REGION.서울중구 }]);
  await setServerTime(AFTER_OPEN);
  expect((await a.open(letters[1].letterId)).status).toBe(200); // L2 만 읽음
  await setServerTime(AFTER_END);
  expect((await a.getMap((await a.me()).body.milemapId)).body.status).toBe("CLOSED");
  await useServerDate(page);
  await asOwner(page, token);
  await page.goto("/map");
  await seasonEnd(page).getByRole("button", { name: "닫기" }).click();
  const popup = page.getByRole("dialog", { name: "받은 편지" });
  for (const [l, content] of [[letters[0], "종료 뒤 처음 읽기"], [letters[1], "이미 읽은 편지"]] as const) {
    const pin = page.getByRole("button", { name: `${l.nickname} 편지 보기` });
    await expect(pin, `${l.nickname} 핀을 누를 수 있음`).toBeAttached();
    await dragMapTo(page, pin);
    await pin.click();
    await expect(popup.getByText(content), "종료 뒤에도 주인이 읽음").toBeVisible();
    await popup.getByRole("button", { name: "닫기" }).click();
    await expect(popup).toBeHidden();
  }
  for (const l of letters) {
    const r = await a.open(l.letterId);
    expect(r.status).toBe(200);
  }
});

test("[TC-197] 시즌 종료 뒤: 주인 /map/open 은 종료 안내 지도로, 친구 쓰기 · 새 지도 · 새 편지 · 봉인은 기간 종료 안내", async ({ page, browser }) => {
  await setServerTime(COLLECTING);
  const { token, map } = await newOwner("민지");
  const draft = await newLetter(map.milemapId, { content: "종료 전 초안", region: REGION.해운대구 });
  await setServerTime(AFTER_END);
  // 주인
  await useServerDate(page);
  await asOwner(page, token);
  await page.goto("/map/open");
  await expect(page).toHaveURL(/\/map$/);
  await expect(seasonEnd(page), "주인은 종료 안내가 있는 지도").toBeVisible();
  // API: 새 지도 · 새 편지 · 봉인
  const fresh = await Actor.fresh();
  await fresh.session();
  const mk = await fresh.createMap("새지도", REGION.마포구);
  expect(mk.status, "새 마일맵").toBe(403);
  expect(mk.body.code).toBe("SEASON_CLOSED");
  const lt = await fresh.createLetter({ milemapId: map.milemapId });
  expect(lt.status, "새 편지").toBe(409);
  expect(lt.body.code).toBe("MAILBOX_CLOSED");
  const seal = await draft.b.seal(draft.letterId);
  expect(seal.status, "초안 봉인").toBe(409);
  expect(seal.body.code).toBe("MAILBOX_CLOSED");
  // 친구 쓰기 주소(B 의 초안이 있는 브라우저)
  const { ctx, page: pb } = await extraPage(browser);
  await useServerDate(pb);
  const cookie = await draft.b.cookie();
  await ctx.addCookies([{ name: "session", value: cookie!, url: "http://localhost:3100" }]);
  await pb.goto(`/c/${map.milemapId}/write`);
  await expect(pb).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
  await expect(pb.getByText(/편지를 받는 시간이\s*끝났어요/), "친구 쓰기 → 기간 종료 안내").toBeVisible();
  await expect(pb.getByRole("button", { name: "편지 쓰기" })).toHaveCount(0);
  // 새 지도 만들기 화면
  const { ctx: c2, page: pn } = await extraPage(browser);
  await useServerDate(pn);
  await pn.goto("/start");
  await pn.getByRole("textbox", { name: "내 이름" }).fill("새지도");
  await pn.getByRole("button", { name: "다음" }).click();
  await pn.getByRole("searchbox", { name: "동네, 구 이름" }).fill("마포");
  await pn.getByRole("button", { name: /서울 마포구/ }).first().click();
  await pn.getByRole("button", { name: /마일맵 만들기/ }).click();
  await expect(pn.getByText("마일맵은 12월에만 만들 수 있어요"), "새 지도 → 기간 종료 안내").toBeVisible();
  await expect(pn).not.toHaveURL(/\/map/);
  await ctx.close();
  await c2.close();
});
