import fs from "node:fs";
import path from "node:path";
import type { Page, Route } from "@playwright/test";
import { newOwner, upload } from "../support/api";
import { NICKNAMES, REGION } from "../support/env";
import { bodyBox, envelope, expect, openWriteUI, outfitStep, regionSearch, sendLetterUI, startWritingUI, test, toBodyUI, toNicknameUI } from "../support/ui";
import { asBrowser, holdPatchResponse, lettersOfMap } from "../support/b-helpers";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "../../fixtures", name));
const OWNER = "민지";
const saveStatus = (page: Page) => page.locator("p[data-status]");

/** 새 방문자로 편지 쓰기 화면까지. 초안 응답(letterId·닉네임·상태)을 같이 돌려줘요 */
async function openWrite(page: Page, milemapId: string) {
  const draftRes = page.waitForResponse((r) => r.url().endsWith("/api/letters") && r.request().method() === "POST", { timeout: 60_000 });
  await openWriteUI(page, milemapId);
  const r = await draftRes;
  const json = await r.json();
  const body = await toBodyUI(page, OWNER);
  return { body, letterId: json.letterId as number, nickname: json.senderNickname as string, status: r.status() };
}
const back = (page: Page) => page.getByRole("button", { name: "뒤로" }).click();

/** PATCH /api/letters/* 를 앞에서부터 n번 실패시켜요(5xx). 그 뒤는 그대로 */
async function failPatches(page: Page, n: number) {
  let left = n;
  const seen: any[] = [];
  await page.route("**/api/letters/*", async (route: Route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    seen.push(route.request().postDataJSON());
    if (left-- > 0) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "서버 오류" }) });
    return route.fallback();
  });
  return seen;
}

test.describe("편지 시작·랜덤 닉네임 (화면)", () => {
  test("[TC-083] 쿠키 없는 B가 「편지 쓰기」 → 익명 세션·초안 201·서버 닉네임 표시", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const sess = page.waitForResponse((r) => r.url().endsWith("/api/sessions") && r.request().method() === "POST");
    const w = await openWrite(page, map.milemapId);
    expect((await sess).status()).toBe(201);
    // next dev(StrictMode)는 초안 요청을 두 번 동시에 보내서 화면이 받는 응답은 두 번째(같은 초안 200)일 수 있어요. 초안이 1개인지로 봐요(아래)
    expect([200, 201]).toContain(w.status);
    expect(NICKNAMES).toContain(w.nickname);
    await expect(page.getByText(`From. ${w.nickname}`)).toBeVisible();
    const drafts = lettersOfMap(map.milemapId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ id: w.letterId, status: "DRAFT", nickname: w.nickname });
  });

  test("[TC-084] C01로 나갔다 다시 쓰기·새로고침 → 같은 초안(200)과 본문", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("이어 쓰기 QA");
    await expect(saveStatus(page)).toHaveText("저장됨");
    await openWriteUI(page, map.milemapId);
    await toBodyUI(page, OWNER);
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("이어 쓰기 QA");
    const again = page.waitForResponse((r) => r.url().endsWith("/api/letters") && r.request().method() === "POST");
    await page.reload();
    const r = await again;
    expect(r.status(), "기존 초안 재진입은 200").toBe(200);
    expect((await r.json()).letterId).toBe(w.letterId);
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("이어 쓰기 QA");
    expect(lettersOfMap(map.milemapId)).toHaveLength(1);
  });

  test("[TC-085] 「편지 쓰기」 연속 탭 → 초안 하나, 쓰기 화면은 한 번만", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    await page.goto(`/c/${map.milemapId}`);
    const btn = page.getByRole("button", { name: "편지 쓰기" });
    await btn.dblclick();
    await btn.click({ timeout: 1000 }).catch(() => undefined);
    await expect(outfitStep(page)).toBeVisible();
    await page.waitForTimeout(1500);
    expect(lettersOfMap(map.milemapId)).toHaveLength(1);
    // 쓰기 화면이 한 번만 열렸으면 뒤로 한 번에 C01
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toBeVisible();
  });

  test("[TC-088] 닉네임 다시 뽑기 → 다른 이름이 저장되어 새로고침 뒤에도 보이고 본문·사진 유지", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const me = asBrowser(page);
    const up = await upload(me, w.letterId, "LETTER_PHOTO", fixture("snow.jpg"), "image/jpeg");
    expect((await me.patch(w.letterId, { content: "닉네임 QA", photoKey: up.key })).status).toBe(204);
    await page.reload();
    await expect(page.getByRole("button", { name: "사진 빼기" })).toBeVisible();
    await expect(page.getByText(`From. ${w.nickname}`)).toBeVisible();
    await back(page); // 위치
    await expect(regionSearch(page)).toBeVisible();
    await back(page); // 닉네임
    const name = page.getByRole("textbox", { name: "이름", exact: true });
    await expect(name).toHaveValue(w.nickname);
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/letters/${w.letterId}/nickname`));
    await page.getByRole("button", { name: "랜덤 뽑기" }).click();
    const next = (await (await res).json()).senderNickname as string;
    expect(next).not.toBe(w.nickname);
    await expect(name).toHaveValue(next);
    await page.reload();
    await expect(name).toHaveValue(next);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: /에서 보내기$/ }).click(); // 고른 지역은 그대로
    await expect(page.getByText(`From. ${next}`)).toBeVisible();
    await expect(bodyBox(page, OWNER)).toHaveValue("닉네임 QA");
    await expect(page.getByRole("button", { name: "사진 빼기" })).toBeVisible();
  });

  test("[TC-096] 봉인 뒤 완료 화면에는 다시 뽑기가 없음", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const me = asBrowser(page);
    await w.body.fill("봉인");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await sendLetterUI(page);
    await expect(page.getByRole("button", { name: "닫기" })).toBeVisible();
    await expect(page.getByRole("button", { name: "랜덤 뽑기" })).toHaveCount(0);
    const r = await me.nickname(w.letterId);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("ALREADY_SEALED");
  });
});

test.describe("본문·자동저장·쿠키 복구 (화면)", () => {
  test("[TC-100] 빈 본문·공백만 → 본문을 요구하고 다음 단계로 안 넘어감", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    for (const v of ["", "   "]) {
      await w.body.fill(v);
      await page.getByRole("button", { name: "다 썼어요" }).click({ force: true }); // aria-disabled 라도 눌러서 안내를 봐요
      await expect(page.getByText("편지 내용을 적어 주세요"), JSON.stringify(v)).toBeVisible();
      await expect(envelope(page)).toHaveCount(0);
      await expect(w.body).toBeVisible();
    }
  });

  test("[TC-101] 1,000자는 저장, 1,001번째 글자는 입력되지 않음", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("가".repeat(1000));
    await expect(saveStatus(page)).toHaveText("저장됨");
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("가".repeat(1000));
    await w.body.press("End");
    await page.keyboard.insertText("가");
    await page.keyboard.type("나");
    expect((await w.body.inputValue()).length).toBeLessThanOrEqual(1000);
    await expect(page.getByText("1000 / 1000")).toBeVisible();
    await page.waitForTimeout(2000);
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("가".repeat(1000));
  });

  test("[TC-102] 줄바꿈·이모지가 화면·재접속에서 그대로", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const text = "첫 줄 😀\n둘째 줄";
    await w.body.fill(text);
    await expect(saveStatus(page)).toHaveText("저장됨");
    await page.reload();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue(text);
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe(text);
  });

  test("[TC-103] 입력이 1.5초 멈춘 뒤 바뀐 값만 한 번 저장, 저장 중→저장됨", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const patches: any[] = [];
    await page.route("**/api/letters/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      patches.push(route.request().postDataJSON());
      await new Promise((r) => setTimeout(r, 1200)); // 「저장 중」을 볼 수 있게 늦춰요
      return route.fallback();
    });
    await w.body.pressSequentially("Q", { delay: 100 });
    await w.body.pressSequentially("A", { delay: 100 });
    await w.body.pressSequentially(" 편지", { delay: 100 });
    await expect(saveStatus(page)).toHaveText("저장 중…", { timeout: 5000 });
    await expect(saveStatus(page)).toHaveText("저장됨");
    await page.waitForTimeout(3500);
    expect(patches, JSON.stringify(patches)).toEqual([{ content: "QA 편지" }]);
  });

  test("[TC-104] 입력 직후(1.5초 전) 다른 앱으로 가도 마지막 편집이 저장·복원", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const patched = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith(`/api/letters/${w.letterId}`));
    await w.body.fill("페이지 이탈 직전 수정");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await patched;
    await expect.poll(async () => (await asBrowser(page).getLetter(w.letterId)).body.content).toBe("페이지 이탈 직전 수정");
    await page.reload();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("페이지 이탈 직전 수정");
  });

  test("[TC-105] 「다 썼어요」는 늦은 저장이 끝난 뒤에 넘어가고 마지막 글자까지 저장", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/letters/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await gate;
      return route.fallback();
    });
    await w.body.fill("마지막 글자까지 QA!");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.waitForTimeout(1500);
    await expect(envelope(page), "저장이 끝나기 전에 전달 화면으로 넘어감").toHaveCount(0);
    release();
    await expect(envelope(page)).toBeVisible();
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("마지막 글자까지 QA!");
    await page.reload(); // 전달 화면이 그대로 열려요
    await expect(envelope(page)).toBeVisible();
    await back(page);
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("마지막 글자까지 QA!");
  });

  test("[TC-106] 「다 썼어요」 저장 5xx → 본문 유지·진행 안 함 → 다시 누르면 진행", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await failPatches(page, 1);
    await w.body.fill("실패 후 다시 저장");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(page.getByText("저장하지 못했어요. 다시 눌러 주세요")).toBeVisible();
    await expect(envelope(page)).toHaveCount(0);
    await expect(w.body).toHaveValue("실패 후 다시 저장");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("실패 후 다시 저장");
  });

  test("[TC-107] 자동저장 실패 → 실패 문구와 다시 시도 → 저장됨", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await failPatches(page, 1);
    await w.body.fill("자동저장 재시도");
    await expect(saveStatus(page)).toContainText("저장하지 못했어요");
    await saveStatus(page).getByRole("button", { name: "다시 시도" }).click();
    await expect(saveStatus(page)).toHaveText("저장됨");
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("자동저장 재시도");
  });

  test("[TC-108] 이전 저장(A) 응답이 최신(B) 뒤에 와도 화면·재조회·봉인 본문은 B", async ({ page }) => {
    const { map } = await newOwner(OWNER, REGION.해운대구);
    const w = await openWrite(page, map.milemapId);
    const hold = await holdPatchResponse(page, (b) => b?.content === "이전 A");
    await w.body.fill("이전 A");
    await hold.reached; // A 는 서버에 반영됐고 응답만 붙잡힘
    await w.body.fill("최신 B");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    hold.release(); // B 응답 뒤에 A 응답
    await page.waitForTimeout(2500);
    const server1 = (await asBrowser(page).getLetter(w.letterId)).body.content;
    test.info().annotations.push({ type: "서버 값(A 응답 뒤)", description: String(server1) });
    expect(server1, "서버 초안 본문").toBe("최신 B");
    await page.goBack(); // 화면 캐시
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` }), "화면(캐시) 본문").toHaveValue("최신 B");
    await page.reload(); // 다시 불러온 초안
    const body = page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` });
    await expect(body, "다시 불러온 초안 본문").toHaveValue("최신 B");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    await sendLetterUI(page);
    await expect(page.getByRole("button", { name: "닫기" })).toBeVisible();
    const sealed = (await asBrowser(page).getLetter(w.letterId)).body;
    expect(sealed.status).toBe("SEALED");
    expect(sealed.content, "봉인된 본문").toBe("최신 B");
  });

  test("[TC-109] 옛 초안 저장 응답이 복구 뒤 늦게 와도 새 초안 본문·저장 상태 유지", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const hold = await holdPatchResponse(page, (b) => b?.content === "옛 값");
    await w.body.fill("옛 값");
    await hold.reached;
    await page.context().clearCookies();
    await w.body.fill("복구 최신");
    await expect(page.getByText(/이어 쓸 수 있게 다시 연결했어요/)).toBeVisible();
    hold.release();
    await page.waitForTimeout(2500);
    await expect(w.body).toHaveValue("복구 최신");
    await expect(saveStatus(page)).not.toContainText("저장하지 못했어요");
    const me = asBrowser(page);
    const cur = await me.createLetter({ milemapId: map.milemapId });
    expect(cur.status).toBe(200);
    expect(cur.body.letterId).not.toBe(w.letterId);
    expect((await me.getLetter(cur.body.letterId)).body.content).toBe("복구 최신");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    expect((await me.getLetter(cur.body.letterId)).body.content).toBe("복구 최신");
  });

  test("[TC-110] 화면에서 본문을 다 지우면 본문만 비고 지역·봉투 유지, 다음 단계로 못 감", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const me = asBrowser(page);
    expect((await me.patch(w.letterId, { content: "기존 본문", sigunguCode: REGION.해운대구, envelopeDesign: "ENVELOPE" })).status).toBe(204);
    await page.reload();
    const body = page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` });
    await expect(body).toHaveValue("기존 본문");
    await body.fill("");
    await expect(saveStatus(page)).toHaveText("저장됨");
    const g = (await me.getLetter(w.letterId)).body;
    expect(g.content ?? "").toBe("");
    expect(g.departureSigunguCode).toBe(REGION.해운대구);
    expect(g.envelopeDesign).toBe("ENVELOPE");
    await page.getByRole("button", { name: "다 썼어요" }).click({ force: true });
    await expect(page.getByText("편지 내용을 적어 주세요")).toBeVisible();
    await expect(envelope(page)).toHaveCount(0);
    expect((await me.seal(w.letterId)).body.code).toBe("MISSING_FIELDS");
  });

  test("[TC-112] 쿠키를 잃으면 새 세션·새 초안으로 본문·오브제·지역·닉네임 보존", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    await openWriteUI(page, map.milemapId);
    const body = await toBodyUI(page, OWNER, { outfit: "산타", nickname: "복구산타" });
    await body.fill("세션 복구 QA");
    await expect(saveStatus(page)).toHaveText("저장됨");
    const old = lettersOfMap(map.milemapId)[0].id;
    await page.context().clearCookies();
    await page.getByRole("button", { name: "다 썼어요" }).click(); // 저장할 게 없으면 그대로 넘어가요
    await back(page);
    await body.fill("세션 복구 QA!");
    await expect(page.getByText(/이어 쓸 수 있게 다시 연결했어요/)).toBeVisible();
    await expect(page.getByText(/이름이 .+\(으\)로 바뀌었어요/), "닉네임을 옮겼으면 바뀌었다는 안내가 없음").toBeHidden();
    await expect(page.getByText("From. 복구산타")).toBeVisible();
    const me = asBrowser(page);
    const cur = await me.createLetter({ milemapId: map.milemapId });
    expect(cur.status).toBe(200);
    expect(cur.body.letterId).not.toBe(old);
    await expect.poll(async () => (await me.getLetter(cur.body.letterId)).body).toMatchObject({ content: "세션 복구 QA!", envelopeDesign: "MILO_SANTA", departureSigunguCode: REGION.해운대구, senderNickname: "복구산타" });
  });

  test("[TC-113] 사진·사진 스티커가 있던 초안의 쿠키 복구 → 다시 붙이라는 안내, 본문·지역 보존, 다시 붙일 수 있음", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const me = asBrowser(page);
    const photo = await upload(me, w.letterId, "LETTER_PHOTO", fixture("snow.jpg"), "image/jpeg");
    const sticker = await upload(me, w.letterId, "ENVELOPE_IMAGE", fixture("portrait.png"), "image/png");
    expect((await me.patch(w.letterId, { content: "사진 복구 QA", photoKey: photo.key, envelopeImageKey: sticker.key, envelopeDesign: "PHOTO", sigunguCode: REGION.해운대구 })).status).toBe(204);
    await page.reload();
    await expect(page.getByRole("button", { name: "사진 빼기" })).toBeVisible();
    await page.context().clearCookies();
    const body = page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` });
    await body.fill("사진 복구 QA!");
    await expect(page.getByText(/다시 연결했어요.*사진.*다시 붙여 주세요/)).toBeVisible();
    await expect(body).toHaveValue("사진 복구 QA!");
    const cur = await me.createLetter({ milemapId: map.milemapId });
    expect(cur.body.letterId).not.toBe(w.letterId);
    const g = (await me.getLetter(cur.body.letterId)).body;
    expect(g.content).toBe("사진 복구 QA!");
    expect(g.departureSigunguCode).toBe(REGION.해운대구);
    expect(g.photo).toBeNull();
    // 다시 붙이기
    const again = await upload(me, cur.body.letterId, "LETTER_PHOTO", fixture("snow.jpg"), "image/jpeg");
    expect((await me.patch(cur.body.letterId, { photoKey: again.key })).status).toBe(204);
    await page.reload();
    await expect(page.getByRole("button", { name: "사진 빼기" })).toBeVisible();
  });

  test("[TC-114] 쿠키 소실 3회: 2회까지 복구, 3회째는 오류 표시하고 반복 호출 멈춤", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    let sessions = 0;
    page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/api/sessions")) sessions++; });
    const toast = page.getByText(/이어 쓸 수 있게 다시 연결했어요/);
    for (let i = 1; i <= 2; i++) {
      await page.context().clearCookies();
      await w.body.fill(`복구 ${i}회`);
      await expect.poll(() => sessions, { message: `${i}회째 복구` }).toBe(i);
      await expect(toast).toBeVisible();
      await expect(saveStatus(page)).not.toContainText("저장하지 못했어요");
    }
    await page.context().clearCookies();
    await w.body.fill("복구 3회");
    await expect(saveStatus(page), "3회째 실패를 알림").toContainText("저장하지 못했어요");
    await page.waitForTimeout(4000);
    expect(sessions, "3회째에 또 세션을 만듦(반복 복구)").toBe(2);
    expect(lettersOfMap(map.milemapId).length).toBe(3);
  });

  test("[TC-115] 편지 쓰기에서 첫 단계까지 뒤로·앞으로: 같은 초안과 입력 유지, 뒤로 한 번 = 위치 @webkit", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("단계 이동 QA");
    await expect(saveStatus(page)).toHaveText("저장됨");
    const name = page.getByRole("textbox", { name: "이름", exact: true });
    await page.goBack();
    await expect(regionSearch(page), "편지 쓰기에서 뒤로 한 번 = 위치").toBeVisible();
    await page.goBack();
    await expect(name).toHaveValue(w.nickname);
    await page.goBack();
    await expect(outfitStep(page)).toBeVisible();
    await page.goForward();
    await expect(name).toHaveValue(w.nickname);
    await page.goForward();
    await expect(regionSearch(page)).toBeVisible();
    await page.goForward();
    await expect(w.body).toHaveValue("단계 이동 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(envelope(page)).toBeVisible();
    const ls = lettersOfMap(map.milemapId);
    expect(ls).toHaveLength(1);
    expect(ls[0].id).toBe(w.letterId);
    const g = (await asBrowser(page).getLetter(w.letterId)).body;
    expect(g).toMatchObject({ content: "단계 이동 QA", departureSigunguCode: REGION.해운대구 });
  });

  for (const [how, tag] of [["화면의 「뒤로」", ""], ["브라우저 뒤로 가기", " @webkit"]] as const) {
    test(`[TC-116] 저장 실패 뒤 첫 단계에서 ${how} → 이탈 확인에서 「계속 쓸게요」 → 입력 유지${tag}`, async ({ page }) => {
      const { map } = await newOwner(OWNER);
      const w = await openWrite(page, map.milemapId);
      await failPatches(page, 100);
      await w.body.fill("미저장 값");
      await expect(saveStatus(page)).toContainText("저장하지 못했어요");
      await back(page);
      await expect(regionSearch(page)).toBeVisible();
      await back(page);
      await expect(page.getByRole("textbox", { name: "이름", exact: true })).toBeVisible();
      await back(page);
      await expect(outfitStep(page)).toBeVisible();
      if (tag) await page.goBack();
      else await back(page);
      const dialog = page.getByRole("alertdialog", { name: "작성 중인 글이 저장되지 않았어요" }).or(page.getByRole("dialog", { name: "작성 중인 글이 저장되지 않았어요" }));
      await expect(dialog, "나가기 전에 확인 창이 떠야 함").toBeVisible();
      await expect(dialog.getByRole("button", { name: "나갈게요" })).toBeVisible();
      await dialog.getByRole("button", { name: "계속 쓸게요" }).click();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}/write$`));
      await page.unrouteAll({ behavior: "ignoreErrors" }); // 서버가 돌아온 뒤 다시 편지 쓰기까지
      await page.getByRole("button", { name: "마일로 요정에게 보내기" }).click();
      await page.getByRole("button", { name: "다음" }).click();
      await page.getByRole("button", { name: /에서 보내기$/ }).click();
      await expect(w.body).toHaveValue("미저장 값");
    });
  }

  test("[TC-117] 편지 쓰기에서 새로고침 → 같은 단계가 저장된 본문으로 다시 열리고, 뒤로 가면 위치 화면", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("새로고침 QA");
    await expect(saveStatus(page)).toHaveText("저장됨");
    await page.reload();
    await expect(bodyBox(page, OWNER)).toHaveValue("새로고침 QA");
    await page.goBack();
    await expect(regionSearch(page)).toBeVisible();
  });

  test("[TC-247] 닉네임: 빈 이름이면 안내하고 안 넘어감, 10자까지만 입력됨", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    await openWriteUI(page, map.milemapId);
    const name = await toNicknameUI(page);
    await name.fill("");
    await page.getByRole("button", { name: "다음" }).click({ force: true });
    await expect(page.getByText("닉네임을 적어 주세요")).toBeVisible();
    await expect(regionSearch(page)).toHaveCount(0);
    await name.click();
    await page.keyboard.type("가나다라마바사아자차카");
    expect((await name.inputValue()).length).toBe(10);
  });

  test("[TC-248] 같은 닉네임을 두 명이 써도 둘 다 저장되고 서로 안 바뀐다", async ({ page, browser }) => {
    const { map } = await newOwner(OWNER);
    const write = async (p: Page) => { const body = await startWritingUI(p, map.milemapId, OWNER, { nickname: "산타" }); await body.fill("같은 이름"); };
    await write(page);
    const ctx = await browser.newContext({ baseURL: "http://localhost:3100", viewport: { width: 390, height: 844 } });
    await write(await ctx.newPage());
    await expect.poll(() => lettersOfMap(map.milemapId).map((l) => l.nickname)).toEqual(["산타", "산타"]);
    await ctx.close();
  });
});
