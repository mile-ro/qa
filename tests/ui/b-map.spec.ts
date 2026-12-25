import { MISSING_UUID, newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { expireSessionByToken } from "../support/infra";
import { closeArrival, envelope, expect, focusElf, instaTitle, sendLetterUI, sentPanel, shareTitle, test, toBodyUI } from "../support/ui";
import {
  asBrowser, browserSession, canvasTexts, clipboard, fakeClipboard, fakeWebShare, hideLetter, lettersOfMap, recordCanvasText, shares,
} from "../support/b-helpers";

const header = (page: import("@playwright/test").Page) => page.locator("header");
/** 섬의 요정(화면 읽기용 목록의 버튼) */
const elves = (page: import("@playwright/test").Page) => page.getByRole("list", { name: "섬에 있는 요정" }).getByRole("button");
const sharePath = (id: string, source: string) => new RegExp(`/c/${id}\\?utm_source=${source}$`);
const openShare = async (page: import("@playwright/test").Page) => { await closeArrival(page); await page.getByRole("button", { name: "편지 받기" }).click(); await expect(shareTitle(page)).toBeVisible(); };

test.describe("지도·핀·친구 방문 (화면)", () => {
  test("[TC-061] 새 마일섬 0통: 카운트다운·편지 받기", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(header(page).getByText("편지 0통")).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    expect((await asBrowser(page).getMap(map.milemapId)).body.letterCount).toBe(0);
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(shareTitle(page)).toHaveText("친구들에게 편지 받기");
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
    await expect(elves(page)).toHaveCount(2);
    await expect(elves(page).filter({ hasText: l4.nickname })).toHaveCount(0);
    const ctx = await browser.newContext();
    const friend = await ctx.newPage();
    await friend.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    await friend.goto(`/c/${map.milemapId}`);
    await expect(friend.locator("header").getByText("편지 2통")).toBeVisible();
    await ctx.close();
  });

  test("[TC-063] 요정마다 출발 지역 · 닉네임 · 고른 옷, 응답 순서는 봉인 순서", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.해운대구, asBrowser(page));
    const near = await newLetter(map.milemapId, { content: "가까이", region: REGION.해운대구, design: "MILO_SANTA", seal: true });
    const far = await newLetter(map.milemapId, { content: "멀리", region: REGION.마포구, design: "MILO_SNOWMAN", seal: true });
    await page.goto(`/map`);
    await closeArrival(page);
    for (const [l, region] of [[near, "부산 해운대구"], [far, "서울 마포구"]] as const) {
      await focusElf(page, l.nickname);
      await expect(page.getByRole("heading", { name: region })).toBeVisible();
      await page.getByRole("button", { name: "섬 전체 보기" }).click();
    }
    const pins = (await asBrowser(page).getMap(map.milemapId)).body.pins;
    expect(pins.map((p: any) => [p.departureSigunguCode, p.envelopeDesign])).toEqual([[REGION.해운대구, "MILO_SANTA"], [REGION.마포구, "MILO_SNOWMAN"]]);
  });

  test("[TC-064] 같은 시군구 3통은 「이 동네에서 편지 3통」, 다음 요정으로 하나씩 넘겨 보고 전체 수 유지", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    const mapo = [];
    for (let i = 0; i < 3; i++) mapo.push(await newLetter(map.milemapId, { content: `마포${i}`, region: REGION.마포구, seal: true }));
    await newLetter(map.milemapId, { content: "해운대", region: REGION.해운대구, seal: true });
    await page.goto(`/c/${map.milemapId}`);
    await expect(header(page).getByText("편지 4통")).toBeVisible();
    await focusElf(page, mapo[0].nickname);
    await expect(page.getByText("이 동네에서 편지 3통이 왔어요")).toBeVisible();
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "다음 요정" }).click(); // 한 바퀴
    await expect(page.getByText("이 동네에서 편지 3통이 왔어요")).toBeVisible();
    await page.getByRole("button", { name: "다음 요정" }).click();
    await page.getByRole("button", { name: "이전 요정" }).click();
    await page.getByRole("button", { name: "섬 전체 보기" }).click();
    await expect(elves(page)).toHaveCount(4);
    await expect(header(page).getByText("편지 4통")).toBeVisible();
  });

  test("[TC-065] 쿠키 없는 친구가 /c/ 방문: C01·이름·쓰기 버튼, 주인 메뉴 없음, 조회 200", async ({ page }) => {
    const { map } = await newOwner("민지");
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/milemaps/${map.milemapId}`) && r.request().method() === "GET");
    await page.goto(`/c/${map.milemapId}`);
    expect((await res).status()).toBe(200);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 받기" })).toHaveCount(0);
  });

  test("[TC-066] 다른 지도 주인 B가 A의 공유 링크 방문 → A의 C01, B는 A 주인 아님", async ({ page }) => {
    const A = await newOwner("민지");
    const B = await newOwner("지수", REGION.해운대구, asBrowser(page));
    await page.goto(`/c/${A.map.milemapId}`);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/c/${A.map.milemapId}$`));
    expect((await asBrowser(page).me()).body.milemapId).toBe(B.map.milemapId);
  });

  test("[TC-067] 주인이 자기 /c/ 와 /write 열면 주인 화면, 초안 안 생김", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto(`/c/${map.milemapId}`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toBeVisible();
    await page.goto(`/c/${map.milemapId}/write`);
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toBeVisible();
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
    await expect(page.getByText(/이 기기엔\s*마일섬이 없어요/)).toBeVisible();
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 받기" })).toHaveCount(0);
    await expect(page.getByText(/복사했어요/)).toHaveCount(0);
  });

  test("[TC-070] 없는 마일섬 /c/ 와 /write → not-found, 홈·관리 링크로 이동 가능", async ({ page }) => {
    for (const path of [`/c/${MISSING_UUID}`, `/c/${MISSING_UUID}/write`]) {
      await page.goto(path);
      await expect(page.getByText("찾을 수 없는 페이지예요"), path).toBeVisible();
      await expect(page.getByRole("button", { name: "내 마일섬 만들기" })).toBeVisible();
      await expect(page.getByRole("button", { name: "관리 링크로 열기" })).toBeVisible();
    }
    await page.getByRole("button", { name: "관리 링크로 열기" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("textbox", { name: "관리 링크" })).toBeVisible();
    await page.goto(`/c/${MISSING_UUID}`);
    await page.getByRole("button", { name: "내 마일섬 만들기" }).click();
    await expect(page).toHaveURL(/localhost:3100\/$/);
  });

  test("[TC-071] 쿠키 잃은 주인이 /c/ 에서 「나도 받아 보기」 → 「이미 마일섬이 있으신가요?」 → C09 → 관리 링크로 같은 지도 주인 화면", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.context().clearCookies();
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page.getByRole("button", { name: "이미 있어요" }), "12/23부터 친구 지도엔 「이미 있어요」가 없음(frontend#194)").toHaveCount(0);
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await expect(page).toHaveURL(/\/start/);
    await page.getByRole("link", { name: "이미 마일섬이 있으신가요?" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await page.getByRole("textbox", { name: "관리 링크" }).fill(map.manageUrl);
    await page.getByRole("button", { name: "열기" }).click();
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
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
    const body = await toBodyUI(page, "민지", { nickname: "새요정QA", region: ["해운대", /부산 해운대구/] });
    await body.fill("새 요정 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    await sendLetterUI(page);
    await expect(sentPanel(page)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(header(page).getByText("편지 3통")).toBeVisible();
    await expect(elves(page)).toHaveCount(3);
    await expect(page.getByRole("button", { name: /새요정QA/ })).toBeAttached();
    expect(loads, "새로고침(문서 다시 불러오기)이 일어남").toBe(0);
  });

  test("[TC-073] 3D 를 못 그리면 2D 섬으로 보이고 요정 · 버튼을 그대로 쓰며, 되살아나면 「3D 로 다시 보기」", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    const l = await newLetter(map.milemapId, { content: "1", region: REGION.마포구, seal: true });
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      (window as any).__noGl = true;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: any[]) {
        if ((window as any).__noGl && /webgl/i.test(type)) return null;
        return (orig as any).call(this, type, ...rest);
      } as any;
    });
    await page.goto(`/c/${map.milemapId}`);
    const again = page.getByRole("button", { name: "3D 로 다시 보기" });
    await expect(again).toBeVisible();
    await expect(header(page).getByText("편지 1통")).toBeVisible();
    const elf = page.getByRole("button", { name: new RegExp(`· ${l.nickname}`) }).first();
    await elf.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "서울 마포구" })).toBeVisible();
    await page.getByRole("button", { name: "섬 전체 보기" }).click();
    await page.evaluate(() => { (window as any).__noGl = false; });
    await again.click();
    await expect(again).toHaveCount(0);
    await expect(page.getByRole("img", { name: /민지의 마일섬\. 요정 1명/ })).toBeVisible();
    await page.getByRole("button", { name: "편지 쓰기" }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}/write$`));
  });

  test("[TC-074] 만료된 주인 쿠키로 /c/ 열면 공개 C01, 조회 200·isOwner=false", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    expireSessionByToken((await browserSession(page))!);
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/milemaps/${map.milemapId}`) && r.request().method() === "GET");
    await page.goto(`/c/${map.milemapId}`);
    const r = await res;
    expect(r.status()).toBe(200);
    expect((await r.json()).isOwner).toBe(false);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
  });
});

test.describe("친구 초대·스토리 공유 (화면)", () => {
  test("[TC-075,TC-264] 버튼마다 구분 표시가 붙은 공유 링크, 새 프로필이 C01 도착, 관리 링크는 복사 안 됨", async ({ page, browser }) => {
    await fakeClipboard(page, "none");
    await fakeWebShare(page, "ok");
    const { map, token } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await openShare(page);
    await page.getByRole("button", { name: "링크만 복사" }).click();
    await expect(page.getByText("링크를 복사했어요")).toBeVisible();
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await page.getByRole("button", { name: "링크 복사", exact: true }).click();
    await expect.poll(async () => (await clipboard(page)).length).toBe(2);
    await page.getByRole("button", { name: "닫기" }).click();
    await page.getByRole("button", { name: "내 마일섬 메뉴" }).click();
    await page.getByText("공유 링크 복사").click();
    await expect(page.getByText("공유 링크를 복사했어요")).toBeVisible();
    const copied = await clipboard(page);
    expect(copied).toHaveLength(3);
    for (const [i, src] of ["copy", "instagram", "copy"].entries()) expect(copied[i]).toMatch(sharePath(map.milemapId, src));
    for (const c of copied) { expect(c).not.toContain("/m/"); expect(c).not.toContain(token); }
    const ctx = await browser.newContext();
    const b = await ctx.newPage();
    for (const c of copied.slice(0, 2)) {
      await b.goto(c);
      await expect(b.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
      await expect(b.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    }
    await ctx.close();
  });

  test("[TC-076] 초대 카드: 이름이 있고 편지 내용 · 관리 링크는 없음, 공유 가능", async ({ page }) => {
    await recordCanvasText(page);
    await fakeWebShare(page, "ok");
    await fakeClipboard(page, "none");
    const { map, token } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await newLetter(map.milemapId, { content: "QA 비공개 표식 076", region: REGION.마포구, seal: true });
    await page.goto("/map");
    await closeArrival(page);
    await openShare(page);
    const card = page.getByRole("img", { name: "Merry Christmas! 민지님이 마일섬에 초대했어요" });
    await expect(card).toBeVisible();
    const texts = (await canvasTexts(page)).join(" | ");
    expect(texts).toContain("민지");
    for (const no of [token, "/m/", "QA 비공개 표식"]) expect(texts).not.toContain(no);
    await test.info().attach("초대 카드(그림은 눈으로 확인)", { body: await card.screenshot(), contentType: "image/png" });
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    // 12/23 frontend#196: 영상을 만들 수 있는 브라우저면 「영상 저장하기」(MP4), 아니면 「카드 저장하기」(PNG)
    const save = page.getByRole("button", { name: /^(카드|영상) 저장하기$/ });
    await expect(save).toBeEnabled({ timeout: 30_000 });
    const video = ((await save.textContent()) ?? "").includes("영상");
    await save.click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    expect((await shares(page))[0].files[0].type).toBe(video ? "video/mp4" : "image/png");
  });

  test("[TC-079] 클립보드가 막히면 대체 복사 / 대체도 막히면 성공 표시 없이 링크 칸과 길게 눌러 복사 안내", async ({ page }) => {
    await fakeClipboard(page, "api");
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await openShare(page);
    await page.getByRole("button", { name: "링크만 복사" }).click();
    await expect(page.getByText("링크를 복사했어요")).toBeVisible();
    expect((await clipboard(page)).at(-1)).toMatch(sharePath(map.milemapId, "copy"));

    const page2 = await page.context().newPage(); // 대체 복사도 막힌 환경
    await fakeClipboard(page2, "all");
    await page2.goto("/map");
    await page2.getByRole("button", { name: "내 마일섬 메뉴" }).click();
    await page2.getByText("공유 링크 복사").click(); // 실패하면 편지 받기 화면으로
    await expect(shareTitle(page2)).toBeVisible();
    await page2.getByRole("button", { name: "링크만 복사" }).click();
    await expect(page2.getByRole("alert").filter({ hasText: "길게 눌러 복사" })).toBeVisible();
    await expect(page2.getByText(/복사했어요/)).toHaveCount(0);
    await expect(page2.getByText(new RegExp(`/c/${map.milemapId}`))).toBeVisible();
  });

  test("[TC-080] 공유창을 취소해도 화면이 그대로고 다시 열 수 있다", async ({ page }) => {
    await fakeWebShare(page, "cancel");
    await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await openShare(page);
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    for (const n of [1, 2]) {
      await page.getByRole("button", { name: /^(카드|영상) 저장하기$/ }).click({ timeout: 30_000 }); // 영상을 만들 수 있으면 「영상 저장하기」(frontend#196)
      await expect.poll(async () => (await shares(page)).length).toBe(n);
      await expect(instaTitle(page)).toBeVisible();
      await expect(page.getByRole("dialog", { name: "캡처용 스토리 카드" })).toHaveCount(0);
    }
    await expect(page).toHaveURL(/\/map$/);
  });

  test("[TC-081,TC-265] 인스타 안내: 버튼이 겹치지 않고, 「카드 저장하기」를 누르면 바로 카드 파일 공유창, 뒤로 가면 첫 화면", async ({ page }) => {
    await fakeWebShare(page, "ok");
    await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await openShare(page);
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    const save = page.getByRole("button", { name: /^(카드|영상) 저장하기$/ }); // 영상을 만들 수 있으면 「영상 저장하기」(frontend#196)
    const copy = page.getByRole("button", { name: "링크 복사", exact: true });
    await expect(save).toBeEnabled({ timeout: 30_000 });
    const video = ((await save.textContent()) ?? "").includes("영상");
    const [a, b] = [(await save.boundingBox())!, (await copy.boundingBox())!];
    expect(b.y - (a.y + a.height), "두 버튼이 안 겹침").toBeGreaterThanOrEqual(0);
    await test.info().attach("인스타 안내", { body: await page.screenshot(), contentType: "image/png" });
    await save.click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    const s = (await shares(page))[0];
    expect(s.files).toHaveLength(1);
    expect(s.files[0].type).toBe(video ? "video/mp4" : "image/png");
    await page.getByRole("button", { name: "뒤로" }).click();
    await expect(shareTitle(page)).toBeVisible();
  });

  test("[TC-082] 파일 공유가 안 되는 브라우저: 「카드 캡처하기」 → 카드 전체 → 누르면 원래 화면", async ({ page }) => {
    await fakeWebShare(page, "unsupported");
    await newOwner("민지", REGION.마포구, asBrowser(page));
    await page.goto("/map");
    await openShare(page);
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await expect(page.getByRole("button", { name: /^(카드|영상) 저장하기$/ })).toHaveCount(0);
    await page.getByRole("button", { name: "카드 캡처하기" }).click();
    const view = page.getByRole("dialog", { name: "캡처용 스토리 카드" });
    const img = view.getByRole("img").first();
    await expect(img).toBeVisible();
    const box = (await img.boundingBox())!, vp = page.viewportSize()!;
    expect(box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1, "카드가 안 잘림").toBe(true);
    await view.click();
    await expect(view).toBeHidden();
    await expect(instaTitle(page)).toBeVisible();
    await expect(page).toHaveURL(/\/map$/);
  });
});

test.describe("섬 둘러보기 · 장식 · 음악 (화면)", () => {
  test("[TC-228,TC-266] 요정 하나씩 둘러보고 섬 전체로, 0통 섬도 오류 없음", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { map } = await newOwner("민지", REGION.마포구);
    await page.goto(`/c/${map.milemapId}`);
    await expect(header(page).getByText("편지 0통")).toBeVisible();
    const a = await newLetter(map.milemapId, { content: "1", region: REGION.마포구, seal: true });
    const b = await newLetter(map.milemapId, { content: "2", region: REGION.해운대구, seal: true });
    await page.goto(`/c/${map.milemapId}`);
    await expect(header(page).getByText("편지 2통")).toBeVisible();
    await focusElf(page, a.nickname);
    const see = async (region: string, nick: string) => {
      await expect(page.getByRole("heading", { name: region })).toBeVisible();
      await expect(page.getByRole("button", { name: `${nick}의 편지`, exact: true })).toBeVisible();
    };
    await see("서울 마포구", a.nickname);
    await page.getByRole("button", { name: "다음 요정" }).click();
    await see("부산 해운대구", b.nickname);
    const env = page.getByRole("button", { name: `${b.nickname}의 편지`, exact: true });
    await env.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("편지는 민지님만 열어볼 수 있어요"), "친구 화면 안내(12/23 frontend#194: 남은 시간 대신 받는 사람)").toBeVisible();
    await page.getByRole("button", { name: "이전 요정" }).click();
    await see("서울 마포구", a.nickname);
    await page.getByRole("button", { name: "섬 전체 보기" }).click();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("[TC-258] 편지 도착 팝업: 한 통이면 이름과 지역, 닫으면 다시 안 뜨고, 두 명이 더 오면 「외 1명」", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    const l1 = await newLetter(map.milemapId, { content: "1", region: REGION.해운대구, seal: true });
    await page.goto("/map");
    const popup = page.getByRole("alertdialog").filter({ hasText: "편지를 두고갔어요!" });
    await expect(popup.getByText(new RegExp(`방금 ${l1.nickname}[이가]`))).toBeVisible();
    await expect(popup.getByText("부산 해운대구에서 보냄")).toBeVisible();
    await popup.getByRole("button", { name: "마일섬에서 보기" }).click();
    await expect(popup).toBeHidden();
    await page.goto("/map");
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(popup, "본 편지로는 다시 안 뜸").toHaveCount(0);
    const l2 = await newLetter(map.milemapId, { content: "2", region: REGION.마포구, seal: true });
    await newLetter(map.milemapId, { content: "3", region: REGION.마포구, seal: true });
    await page.goto("/map");
    await expect(popup.getByText(new RegExp(`${l2.nickname} 외 1명이`))).toBeVisible();
  });

  test("[TC-254] 친구에게는 주인 메뉴 · 편지 받기가 없고 장식은 눌러 열 수 없다", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    await newLetter(map.milemapId, { content: "1", region: REGION.마포구, seal: true });
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByRole("img", { name: "마일스톤 장식 1개 열림" })).toBeVisible();
    await expect(page.getByRole("button", { name: /장식 보기/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "내 마일섬 메뉴" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 받기" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
  });

  const decor = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "마일스톤 장식" });
  test("[TC-257] 장식 창: 같은 동네 편지 1통이면 트리만 열림, 잠긴 것은 조건 안내, 뒤로 가면 창만 닫힘", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await newLetter(map.milemapId, { content: "1", region: REGION.마포구, seal: true });
    await page.goto("/map");
    await closeArrival(page);
    await page.getByRole("button", { name: "마일스톤 장식 1개 열림 · 장식 보기" }).click();
    await expect(decor(page).getByText("편지 1통 · 누적 0km · 장식 1/5 열림")).toBeVisible();
    await expect(decor(page).getByRole("button", { name: /· 잠김$/ })).toHaveCount(4);
    await decor(page).getByRole("button", { name: /오두막/ }).click();
    await expect(decor(page).getByText(/5통/).first()).toBeVisible();
    await page.goBack();
    await expect(decor(page)).toBeHidden();
    await expect(page).toHaveURL(/\/map$/);
  });

  test("[TC-267] 장식 경계: 4통 → 5통에 오두막, 누적 100km 를 넘으면 꼬마전구", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    const see = async (names: RegExp, locked: boolean) => {
      await page.goto("/map");
      await closeArrival(page);
      await page.getByRole("button", { name: /장식 보기$/ }).click();
      await expect(decor(page).getByRole("button", { name: names })).toHaveAttribute("data-locked", String(locked));
    };
    for (let i = 0; i < 4; i++) await newLetter(map.milemapId, { content: `${i}`, region: REGION.마포구, seal: true });
    await see(/오두막/, true);
    await see(/전구/, true);
    await newLetter(map.milemapId, { content: "5", region: REGION.마포구, seal: true });
    await see(/오두막/, false);
    await see(/전구/, true);
    await newLetter(map.milemapId, { content: "6", region: REGION.해운대구, seal: true }); // 300km 넘게
    await see(/전구/, false);
  });

  test("[TC-262] 배경 음악을 끄면 새로고침해도 꺼진 채, 켜면 바로 나온다 (소리 자체는 휴대폰에서)", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    await page.goto(`/c/${map.milemapId}`);
    const bgm = page.getByRole("button", { name: "배경 음악" });
    await expect(bgm).toBeVisible();
    await page.getByRole("heading", { name: "민지의 마일섬" }).click(); // 첫 터치
    await expect(bgm).toHaveAttribute("aria-pressed", "true");
    await bgm.click();
    await expect(bgm).toHaveAttribute("aria-pressed", "false");
    await page.reload();
    await page.getByRole("heading", { name: "민지의 마일섬" }).click();
    await page.waitForTimeout(800);
    await expect(bgm, "꺼 두면 눌러도 다시 안 나옴").toHaveAttribute("aria-pressed", "false");
    await bgm.click();
    await expect(bgm).toHaveAttribute("aria-pressed", "true");
  });
});
