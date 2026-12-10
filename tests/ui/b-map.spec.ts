import { Actor, MISSING_UUID, newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { expireSessionByToken } from "../support/infra";
import { expect, pickRegion, test } from "../support/ui";
import {
  asBrowser, browserSession, canvasTexts, clipboard, fakeClipboard, fakeWebShare, hideLetter, lettersOfMap, recordCanvasText, shares,
} from "../support/b-helpers";

const header = (page: import("@playwright/test").Page) => page.locator("header");

test.describe("지도·핀·친구 방문 (화면)", () => {
  test("[TC-061] 새 마일맵 0통: 시작 편지·카운트다운·초대 흐름", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await expect(header(page).getByText("편지 0통")).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    expect((await asBrowser(page).getMap(map.milemapId)).body.letterCount).toBe(0);
    await page.getByRole("button", { name: "마일맵 시작하기 안내 열기" }).click();
    await expect(page.getByRole("alertdialog", { name: /환영해요/ })).toBeVisible();
    await page.getByRole("button", { name: "시작하기", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "스토리에 올리기" })).toBeVisible();
    await expect(page.getByText(`/c/${map.milemapId}`)).toBeVisible();
  });

  test("[TC-062] 주인·친구 화면 모두 편지 2통(초안·숨김 제외)", async ({ page, browser }) => {
    const { map } = await newOwner("민지", REGION.해운대구, asBrowser(page));
    await newLetter(map.milemapId, { content: "L1", region: REGION.해운대구, seal: true });
    await newLetter(map.milemapId, { content: "L2", region: REGION.해운대구, seal: true });
    await newLetter(map.milemapId, { content: "L3", region: REGION.해운대구 });
    const l4 = await newLetter(map.milemapId, { content: "L4", region: REGION.해운대구, seal: true });
    hideLetter(l4.letterId);
    await page.goto("/map");
    await expect(header(page).getByText("편지 2통")).toBeVisible();
    await expect(page.getByText(l4.nickname, { exact: true })).toHaveCount(0);
    const ctx = await browser.newContext();
    const friend = await ctx.newPage();
    await friend.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    await friend.goto(`/c/${map.milemapId}`);
    await expect(friend.locator("header").getByText("편지 2통")).toBeVisible();
    await ctx.close();
  });

  test("[TC-063] 핀이 출발 시군구에 표시(주인 동네 핀)", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.해운대구, asBrowser(page));
    const near = await newLetter(map.milemapId, { content: "가까이", region: REGION.해운대구, design: "TREE", seal: true });
    await newLetter(map.milemapId, { content: "멀리", region: REGION.마포구, design: "GIFT", seal: true });
    await page.goto(`/map`);
    // 처음 화면은 주인 동네(해운대) 중심이라 해운대 핀만 화면 안, 마포 핀은 화면 밖
    await expect(page.getByText(near.nickname, { exact: true })).toBeVisible();
    const pins = (await asBrowser(page).getMap(map.milemapId)).body.pins;
    expect(pins.map((p: any) => p.departureSigunguCode)).toEqual([REGION.해운대구, REGION.마포구]);
  });

  test("[TC-064] 같은 시군구 3통은 묶였다가 확대하면 흩어지고 전체 수 유지", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    const mapo = [];
    for (let i = 0; i < 3; i++) mapo.push(await newLetter(map.milemapId, { content: `마포${i}`, region: REGION.마포구, seal: true }));
    await newLetter(map.milemapId, { content: "해운대", region: REGION.해운대구, seal: true });
    await page.goto(`/c/${map.milemapId}`);
    await expect(header(page).getByText("편지 4통")).toBeVisible();
    const cluster = page.getByRole("button", { name: /외 3통, 눌러서 확대/ });
    await expect(cluster).toBeVisible();
    await cluster.click();
    for (const l of mapo) await expect(page.getByText(l.nickname, { exact: true })).toBeVisible();
    await expect(header(page).getByText("편지 4통")).toBeVisible();
  });

  test("[TC-065] 쿠키 없는 친구가 /c/ 방문: C01·이름·쓰기 버튼, 주인 메뉴 없음, 조회 200", async ({ page }) => {
    const { map } = await newOwner("민지");
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/milemaps/${map.milemapId}`) && r.request().method() === "GET");
    await page.goto(`/c/${map.milemapId}`);
    expect((await res).status()).toBe(200);
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page.getByRole("button", { name: "내 마일맵 메뉴" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 받기" })).toHaveCount(0);
  });

  test("[TC-066] 다른 지도 주인 B가 A의 공유 링크 방문 → A의 C01, B는 A 주인 아님", async ({ page }) => {
    const A = await newOwner("민지");
    const B = await newOwner("지수", REGION.해운대구, asBrowser(page));
    await page.goto(`/c/${A.map.milemapId}`);
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/c/${A.map.milemapId}$`));
    expect((await asBrowser(page).me()).body.milemapId).toBe(B.map.milemapId);
  });

  test("[TC-067] 주인이 자기 /c/ 와 /write 열면 주인 화면, 초안 안 생김", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto(`/c/${map.milemapId}`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("button", { name: "내 마일맵 메뉴" })).toBeVisible();
    await page.goto(`/c/${map.milemapId}/write`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("button", { name: "내 마일맵 메뉴" })).toBeVisible();
    expect(lettersOfMap(map.milemapId)).toHaveLength(0);
  });

  test("[TC-068] 지도 응답이 isOwner=false·shareUrl=null 이면 C09, 주인 메뉴·복사 성공 없음", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.route(`**/api/milemaps/${map.milemapId}`, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, isOwner: false, shareUrl: null, pins: body.pins.map((p: any) => ({ ...p, letterId: null })) } });
    });
    await page.goto("/map");
    await expect(page.getByText(/이 기기엔\s*마일맵이 없어요/)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    await expect(page.getByRole("button", { name: "내 마일맵 메뉴" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 받기" })).toHaveCount(0);
    await expect(page.getByText(/복사 완료/)).toHaveCount(0);
  });

  test("[TC-070] 없는 마일맵 /c/ 와 /write → not-found, 홈·관리 링크로 이동 가능", async ({ page }) => {
    for (const path of [`/c/${MISSING_UUID}`, `/c/${MISSING_UUID}/write`]) {
      await page.goto(path);
      await expect(page.getByText("찾을 수 없는 페이지예요"), path).toBeVisible();
      await expect(page.getByRole("button", { name: "내 마일맵 만들기" })).toBeVisible();
      await expect(page.getByRole("button", { name: "관리 링크로 열기" })).toBeVisible();
    }
    await page.getByRole("button", { name: "관리 링크로 열기" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    await page.goto(`/c/${MISSING_UUID}`);
    await page.getByRole("button", { name: "내 마일맵 만들기" }).click();
    await expect(page).toHaveURL(/localhost:3100\/$/);
  });

  test("[TC-071] 쿠키 잃은 주인이 /c/ 에서 「이미 있어요」 → C09 → 관리 링크로 같은 지도 주인 화면", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.context().clearCookies();
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await page.getByRole("button", { name: "이미 있어요" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await page.getByRole("textbox", { name: "관리 링크" }).fill(map.manageUrl);
    await page.getByRole("button", { name: "열기" }).click();
    await expect(page.getByRole("button", { name: "내 마일맵 메뉴" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    expect((await asBrowser(page).me()).body.milemapId).toBe(map.milemapId);
  });

  test("[TC-072] 봉인 직후 C01로 돌아가면 새로고침 없이 N+1통과 새 핀", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.해운대구);
    await newLetter(map.milemapId, { content: "1", region: REGION.해운대구, seal: true });
    await newLetter(map.milemapId, { content: "2", region: REGION.해운대구, seal: true });
    await page.goto(`/c/${map.milemapId}`);
    await expect(header(page).getByText("편지 2통")).toBeVisible();
    let loads = 0;
    page.on("load", () => loads++);
    await page.getByRole("button", { name: "편지 쓰기" }).click();
    await page.getByRole("textbox", { name: "민지에게 쓸 편지" }).fill("새 핀 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: /에 담기$/ }).first().click();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: "봉인하기" }).click();
    await page.getByRole("button", { name: "닫기" }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(header(page).getByText("편지 3통")).toBeVisible();
    await expect(page.getByRole("button", { name: /외 3통, 눌러서 확대/ })).toBeVisible();
    expect(loads, "새로고침(문서 다시 불러오기)이 일어남").toBe(0);
  });

  test("[TC-073] WebGL 없음·타일 실패에도 편지 수와 핵심 동작, 회복되면 지도 복구", async ({ page, browser }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await newLetter(map.milemapId, { content: "1", region: REGION.마포구, seal: true });
    // 1) 주인 지도: 타일 서버 실패(타일 .pbf 503) → 대체 화면 → 회복 후 다시 시도
    //    참고: TileJSON(…/planet) 자체가 503 이면 대체 화면 없이 빈 지도+핀만 보여요(헤더 편지 수·버튼은 그대로)
    const fail = (route: import("@playwright/test").Route) => route.fulfill({ status: 503, body: "down" });
    await page.route("**/e2e-tiles/**", fail);
    await page.goto("/map");
    const fallback = page.getByRole("alert").filter({ hasText: "지도를 불러오지 못했어요" });
    await expect(fallback).toBeVisible();
    await expect(fallback.getByText("받은 편지 1통")).toBeVisible();
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(page.getByRole("dialog", { name: "스토리에 올리기" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.unroute("**/e2e-tiles/**", fail);
    await page.getByRole("button", { name: "다시 시도" }).click();
    await expect(fallback).toBeHidden();

    // 2) 친구 지도: WebGL 없는 브라우저
    const ctx = await browser.newContext();
    const friend = await ctx.newPage();
    await friend.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: any[]) {
        if (/webgl/i.test(type)) return null;
        return (orig as any).call(this, type, ...rest);
      } as any;
    });
    await friend.goto(`/c/${map.milemapId}`);
    const fb = friend.getByRole("alert").filter({ hasText: /지도를 그리지 못해요|지도를 불러오지 못했어요/ });
    await expect(fb).toBeVisible({ timeout: 30_000 });
    await expect(fb.getByText("받은 편지 1통")).toBeVisible();
    await friend.getByRole("button", { name: "편지 쓰기" }).click();
    await expect(friend).toHaveURL(new RegExp(`/c/${map.milemapId}/write$`));
    await ctx.close();
  });

  test("[TC-074] 만료된 주인 쿠키로 /c/ 열면 공개 C01, 조회 200·isOwner=false", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    expireSessionByToken((await browserSession(page))!);
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/milemaps/${map.milemapId}`) && r.request().method() === "GET");
    await page.goto(`/c/${map.milemapId}`);
    const r = await res;
    expect(r.status()).toBe(200);
    expect((await r.json()).isOwner).toBe(false);
    await expect(page.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
  });
});

test.describe("친구 초대·스토리 공유 (화면)", () => {
  test("[TC-075] 초대 시트에서 공유 링크 복사 → 새 프로필이 C01 도착, 관리 링크는 복사 안 됨", async ({ page, browser }) => {
    await fakeClipboard(page, "none");
    const { map, token } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    await page.getByRole("dialog", { name: "스토리에 올리기" }).getByRole("button", { name: "링크 복사", exact: true }).click();
    await expect(page.getByRole("button", { name: "링크 복사 완료" })).toBeVisible();
    const copied = (await clipboard(page)).at(-1)!;
    expect(copied).toBe(map.shareUrl);
    for (const c of await clipboard(page)) {
      expect(c).not.toContain("/m/");
      expect(c).not.toContain(token);
    }
    const ctx = await browser.newContext();
    const b = await ctx.newPage();
    await b.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    await b.goto(copied);
    await expect(b.getByRole("heading", { name: "민지의 마일맵" })).toBeVisible();
    await expect(b.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await ctx.close();
  });

  test("[TC-076] 초대 카드 이미지: 이름·초대 주소가 있고 편지 내용·관리 링크는 없음, 공유 가능", async ({ page }) => {
    await recordCanvasText(page);
    await fakeWebShare(page, "ok");
    await fakeClipboard(page, "none");
    const { map, token } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await newLetter(map.milemapId, { content: "QA 비공개 표식 076", region: REGION.마포구, seal: true });
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(page.getByRole("img", { name: "민지의 마일맵 스토리 이미지" })).toBeVisible();
    const texts = (await canvasTexts(page)).join(" | ");
    expect(texts).toContain("민지의 마일맵");
    expect(texts).not.toContain(token);
    expect(texts).not.toContain("/m/");
    expect(texts).not.toContain("QA 비공개 표식");
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    expect((await shares(page))[0].files[0].type).toBe("image/png");
    // 기대: 카드 이미지만 봐도 초대용 주소(서비스 주소 또는 /c/ 링크)를 읽을 수 있다
    expect.soft(texts, "초대 카드(C03-s) 이미지에 초대용 주소가 없음 (fe src/shared/lib/story-card.ts:69-72 는 이름·제목만 그림)")
      .toMatch(new RegExp(`milero\\.kr|/c/${map.milemapId}`));
  });

  test("[TC-079] 클립보드 API 막힘 → 대체 복사 성공 / 대체도 막히면 성공 표시 없이 길게 눌러 복사 안내", async ({ page }) => {
    await fakeClipboard(page, "api");
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    const sheet = page.getByRole("dialog", { name: "스토리에 올리기" });
    await sheet.getByRole("button", { name: "링크 복사", exact: true }).click();
    await expect(sheet.getByRole("button", { name: "링크 복사 완료" })).toBeVisible();
    expect((await clipboard(page)).at(-1)).toBe(map.shareUrl);

    // 대체 복사도 막힌 환경
    const page2 = await page.context().newPage();
    await fakeClipboard(page2, "all");
    await page2.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    await page2.goto("/map");
    // 메뉴의 공유 링크 복사: 실패하면 「복사 완료」 대신 링크 시트로
    await page2.getByRole("button", { name: "내 마일맵 메뉴" }).click();
    await page2.getByText("공유 링크 복사").click();
    await expect(page2.getByText(/복사 완료/)).toHaveCount(0);
    const s2 = page2.getByRole("dialog", { name: "스토리에 올리기" });
    await expect(s2).toBeVisible();
    await s2.getByRole("button", { name: "링크 복사", exact: true }).click();
    await expect(page2.getByRole("alert").filter({ hasText: "길게 눌러 복사" })).toBeVisible();
    await expect(s2.getByRole("button", { name: "링크 복사 완료" })).toHaveCount(0);
    await expect(s2.getByText(map.shareUrl)).toBeVisible();
  });

  test("[TC-080] 공유 시트 취소 뒤 원래 화면 유지, 다시 공유 가능", async ({ page }) => {
    await fakeWebShare(page, "cancel");
    await fakeClipboard(page, "none");
    await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    const btn = page.getByRole("button", { name: "인스타 스토리에 올리기" });
    await btn.click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    await expect(page.getByRole("dialog", { name: "스토리에 올리기" })).toBeVisible();
    await expect(page).toHaveURL(/\/map$/);
    await btn.click();
    await expect.poll(async () => (await shares(page)).length).toBe(2);
  });

  test("[TC-081] 한 번 누르면 /c/ 주소 복사 + 카드 파일 공유창", async ({ page }) => {
    await fakeWebShare(page, "ok");
    await fakeClipboard(page, "none");
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    expect((await clipboard(page)).at(-1)).toBe(map.shareUrl);
    const s = (await shares(page))[0];
    expect(s.files).toHaveLength(1);
    expect(s.files[0].type).toBe("image/png");
  });

  test("[TC-082] 파일 공유 불가 브라우저: 크게 보기 → 카드 전체·주소 복사 → 닫으면 원래 시트", async ({ page }) => {
    await fakeWebShare(page, "unsupported");
    await fakeClipboard(page, "none");
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(page.getByRole("button", { name: "인스타 스토리에 올리기" })).toHaveCount(0);
    await page.getByRole("button", { name: "크게 보기" }).click();
    const view = page.getByRole("dialog", { name: "캡처용 스토리 카드" });
    await expect(view).toBeVisible();
    await expect(view.getByRole("img", { name: "민지의 마일맵 스토리 이미지" })).toBeVisible();
    expect((await clipboard(page)).at(-1)).toBe(map.shareUrl);
    await view.click();
    await expect(view).toBeHidden();
    await expect(page.getByRole("dialog", { name: "스토리에 올리기" })).toBeVisible();
    await expect(page).toHaveURL(/\/map$/);
  });
});
