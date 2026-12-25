import fs from "node:fs";
import path from "node:path";
import { Actor, newLetter, newOwner, upload } from "../support/api";
import { OPEN, REGION } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { expect, shareTitle, test } from "../support/ui";
import { asBrowser, canvasTexts, clipboard, fakeClipboard, fakeWebShare, recordCanvasText, shares } from "../support/b-helpers";

/**
 * 서버 시각을 옮기는 b 범위 케이스(12/25 오픈 · 12/24 23:59 경계). run.sh 가 clock 프로젝트를 --workers=1 로 돌려요.
 * 데이터는 실제 시각(수집 중)에 먼저 만들고, 그 뒤 서버 시각을 옮겨요.
 */
const AFTER_OPEN = "2026-12-25T09:00:00+09:00";

test.afterEach(async () => {
  await resetServerTime();
});

test.describe("12/25 도착 카드 C06-s", () => {
  test("[TC-077,TC-078] 도착 카드: 「3명의 요정이 찾아왔어요」, 링크는 /c/ 공유 링크, 본문·사진·관리 토큰 없음", async ({ page, browser }) => {
    await recordCanvasText(page);
    await fakeClipboard(page, "none");
    const { map, token } = await newOwner("민지", REGION.마포구, asBrowser(page));
    const secret = "QA 비공개 표식 072";
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const l = await newLetter(map.milemapId, { content: `${secret} ${i}`, region: REGION.해운대구 });
      if (i === 0) {
        const up = await upload(l.b, l.letterId, "LETTER_PHOTO", fs.readFileSync(path.join(__dirname, "../../fixtures/qa-private.jpg")), "image/jpeg");
        expect((await l.b.patch(l.letterId, { photoKey: up.key })).status).toBe(204);
      }
      expect((await l.b.seal(l.letterId)).status).toBe(200);
      ids.push(l.letterId);
    }
    await setServerTime(AFTER_OPEN);
    await page.goto("/map");
    await expect(page).toHaveURL(/\/map\/open/);
    await page.getByRole("button", { name: "스토리에 자랑하기" }).click();
    await expect(shareTitle(page)).toHaveText("친구들에게 자랑하기");
    await expect.poll(async () => (await canvasTexts(page)).join(" | ").replace(/\s/g, "")).toContain("요정이찾아왔어요");
    const texts = (await canvasTexts(page)).join(" | ");
    expect(texts).toMatch(/3\s*명/);
    // TC-078: 내용 미포함
    expect(texts).not.toContain(secret);
    expect(texts).not.toContain(token);
    expect(texts).not.toMatch(/\/m\/|\/letters\/|qa-private/);
    await page.getByRole("button", { name: "링크만 복사" }).click();
    await expect(page.getByText("링크를 복사했어요")).toBeVisible();
    const link = (await clipboard(page)).at(-1)!;
    expect(new URL(link).pathname).toBe(`/c/${map.milemapId}`);
    expect(new URL(link).searchParams.get("utm_source")).toBe("copy");
    for (const c of await clipboard(page)) {
      expect(c).not.toContain(token);
      for (const id of ids) expect(c).not.toMatch(new RegExp(`/letters/${id}\\b`));
    }
    // 새 프로필로 열면 친구 화면, 편지·관리 권한 없음
    const ctx = await browser.newContext();
    const other = await ctx.newPage();
    await other.goto(`http://localhost:3100${new URL(link).pathname}${new URL(link).search}`);
    await expect(other.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(other.getByText(secret)).toHaveCount(0);
    const me = await other.request.get("http://localhost:3100/api/me");
    expect([200, 401]).toContain(me.status());
    if (me.status() === 200) expect((await me.json()).milemapId).toBeNull();
    await ctx.close();
  });

  test("[TC-081] 도착 카드 「카드 저장하기」를 누르면 카드 그림 파일로 공유창이 열린다", async ({ page }) => {
    await fakeWebShare(page, "ok");
    await fakeClipboard(page, "none");
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    await newLetter(map.milemapId, { content: "1", region: REGION.해운대구, seal: true });
    await setServerTime(AFTER_OPEN);
    await page.goto("/map");
    await expect(page).toHaveURL(/\/map\/open/);
    await page.getByRole("button", { name: "스토리에 자랑하기" }).click();
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await page.getByRole("button", { name: "카드 저장하기" }).click();
    await expect.poll(async () => (await shares(page)).length).toBe(1);
    expect((await shares(page))[0].files[0].type).toBe("image/png");
    await page.getByRole("button", { name: "링크 복사" }).click();
    await expect.poll(async () => (await clipboard(page)).at(-1)).toMatch(/\/c\/.*utm_source=instagram/);
  });
});

test.describe("12/25 0시 닫힘", () => {
  test("[TC-094] 0시 이후 초안 생성 409 MAILBOX_CLOSED, 기존 초안도 못 이어 쓰고 C01 닫힘 안내", async ({ page }) => {
    const { map } = await newOwner("민지");
    const withDraft = await newLetter(map.milemapId, { content: "쓰던 초안" });
    const noDraft = await Actor.fresh();
    await noDraft.session();
    // 브라우저 사용자(기존 초안 있음)
    const me = asBrowser(page);
    await me.session();
    const draft = await me.createLetter({ milemapId: map.milemapId });
    expect(draft.status).toBe(201);
    await setServerTime(OPEN);
    for (const [who, a] of [["초안 없음", noDraft], ["초안 있음", withDraft.b], ["브라우저", me]] as const) {
      const r = await a.createLetter({ milemapId: map.milemapId });
      expect(r.status, who).toBe(409);
      expect(r.body.code, who).toBe("MAILBOX_CLOSED");
    }
    const p = await withDraft.b.patch(withDraft.letterId, { content: "더 쓰기" });
    expect(p.status).toBe(409);
    expect(p.body.code).toBe("MAILBOX_CLOSED");
    await page.goto(`/c/${map.milemapId}/write`);
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(page.getByText(/편지를 받는 시간이\s*끝났어요/)).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toHaveCount(0);
  });

  test("[TC-097] 미봉인 초안 닉네임 변경: 12/24 23:59:59 는 200, 12/25 0시부터 409 MAILBOX_CLOSED", async () => {
    const { map } = await newOwner("민지");
    const l1 = await newLetter(map.milemapId);
    const l2 = await newLetter(map.milemapId);
    await setServerTime("2026-12-24T23:59:59.000+09:00");
    const before = await l1.b.nickname(l1.letterId);
    expect(before.status).toBe(200);
    await setServerTime(OPEN);
    const after = await l2.b.nickname(l2.letterId);
    expect(after.status).toBe(409);
    expect(after.body.code).toBe("MAILBOX_CLOSED");
    expect((await l2.b.getLetter(l2.letterId)).body.senderNickname).toBe(l2.nickname);
  });
});

test.describe("개봉 뒤 본문 보존", () => {
  test("[TC-102] 줄바꿈·이모지 본문이 주인 개봉까지 그대로", async ({ page }) => {
    const { map } = await newOwner("민지", REGION.마포구, asBrowser(page));
    const text = "첫 줄 😀\n둘째 줄";
    const l = await newLetter(map.milemapId, { content: text, region: REGION.해운대구, seal: true });
    await setServerTime(AFTER_OPEN);
    // 화면으로 먼저 열어요(API 로 먼저 열면 1통뿐이라 OPENED → C07 이 떠서 「편지 열기」가 없어요)
    await page.goto("/map");
    await expect(page).toHaveURL(/\/map\/open/);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText("첫 줄 😀")).toBeVisible();
    await expect(page.getByText("둘째 줄")).toBeVisible();
    const r = await asBrowser(page).open(l.letterId);
    expect(r.status).toBe(200);
    expect(r.body.content).toBe(text);
  });
});
