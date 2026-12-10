import fs from "node:fs";
import path from "node:path";
import type { Page, Route } from "@playwright/test";
import { newLetter, newOwner, upload } from "../support/api";
import { NICKNAMES, REGION } from "../support/env";
import { expect, pickRegion, test } from "../support/ui";
import { asBrowser, holdPatchResponse, lettersOfMap } from "../support/b-helpers";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "../../fixtures", name));
const OWNER = "민지";
const saveStatus = (page: Page) => page.locator("p[data-status]");
const objectStep = (page: Page) => page.getByRole("button", { name: /에 담기$/ });

/** 새 방문자로 작성 화면 열기. 초안 응답(letterId·닉네임·상태)을 같이 돌려줘요 */
async function openWrite(page: Page, milemapId: string) {
  const draftRes = page.waitForResponse((r) => r.url().endsWith("/api/letters") && r.request().method() === "POST", { timeout: 60_000 });
  await page.goto(`/c/${milemapId}`);
  // dev 서버가 느리면 hydration 전에 누른 클릭이 사라져서, 쓰기 화면으로 갈 때까지 다시 눌러요
  await expect(async () => {
    if (!/\/write$/.test(page.url())) await page.getByRole("button", { name: "편지 쓰기" }).click({ timeout: 3000 }).catch(() => undefined);
    await expect(page).toHaveURL(new RegExp(`/c/${milemapId}/write$`), { timeout: 3000 });
  }).toPass({ timeout: 45_000 });
  const body = page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` });
  await expect(body).toBeVisible();
  const r = await draftRes;
  const json = await r.json();
  return { body, letterId: json.letterId as number, nickname: json.senderNickname as string, status: r.status() };
}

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
    expect(w.status).toBe(201);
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
    await page.getByRole("button", { name: "뒤로" }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await page.getByRole("button", { name: "편지 쓰기" }).click();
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
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toBeVisible();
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
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/letters/${w.letterId}/nickname`));
    await page.getByRole("button", { name: "다시 뽑기" }).click();
    const next = (await (await res).json()).senderNickname as string;
    expect(next).not.toBe(w.nickname);
    await expect(page.getByText(`From. ${next}`)).toBeVisible();
    await page.reload();
    await expect(page.getByText(`From. ${next}`)).toBeVisible();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("닉네임 QA");
    await expect(page.getByRole("button", { name: "사진 빼기" })).toBeVisible();
  });

  test("[TC-096] 봉인 뒤 완료 화면에는 다시 뽑기가 없음", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    const me = asBrowser(page);
    await w.body.fill("봉인");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: "봉투에 담기" }).click();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: "봉인하기" }).click();
    await expect(page.getByRole("button", { name: "닫기" })).toBeVisible();
    await expect(page.getByRole("button", { name: "다시 뽑기" })).toHaveCount(0);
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
      await expect(objectStep(page)).toHaveCount(0);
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
    await expect(objectStep(page), "저장이 끝나기 전에 오브제 단계로 넘어감").toHaveCount(0);
    release();
    await expect(objectStep(page).first()).toBeVisible();
    expect((await asBrowser(page).getLetter(w.letterId)).body.content).toBe("마지막 글자까지 QA!");
    await page.reload();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("마지막 글자까지 QA!");
  });

  test("[TC-106] 「다 썼어요」 저장 5xx → 본문 유지·진행 안 함 → 다시 누르면 진행", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await failPatches(page, 1);
    await w.body.fill("실패 후 다시 저장");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(page.getByText("저장하지 못했어요. 다시 눌러 주세요")).toBeVisible();
    await expect(objectStep(page)).toHaveCount(0);
    await expect(w.body).toHaveValue("실패 후 다시 저장");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await expect(objectStep(page).first()).toBeVisible();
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
    await expect(objectStep(page).first()).toBeVisible();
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
    await objectStep(page).first().click();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: "봉인하기" }).click();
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
    await expect(objectStep(page).first()).toBeVisible();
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
    await expect(objectStep(page)).toHaveCount(0);
    expect((await me.seal(w.letterId)).body.code).toBe("MISSING_FIELDS");
  });

  test("[TC-112] 위치 단계에서 쿠키를 잃으면 새 세션·새 초안으로 본문·오브제·지역 보존, 새 닉네임 안내", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("세션 복구 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: "봉투에 담기" }).click();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.context().clearCookies();
    await page.getByRole("button", { name: "다음" }).click();
    const toast = page.getByText(/이어 쓸 수 있게 다시 연결했어요\. 이름이 .+\(으\)로 바뀌었어요/);
    await expect(toast).toBeVisible();
    const newName = (await toast.innerText()).match(/이름이 (.+?)\(으\)로/)![1];
    await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
    const me = asBrowser(page);
    const cur = await me.createLetter({ milemapId: map.milemapId });
    expect(cur.status).toBe(200);
    expect(cur.body.letterId).not.toBe(w.letterId);
    expect(cur.body.senderNickname).toBe(newName);
    const g = (await me.getLetter(cur.body.letterId)).body;
    expect(g).toMatchObject({ content: "세션 복구 QA", envelopeDesign: "ENVELOPE", departureSigunguCode: REGION.해운대구 });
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
    await expect(page.getByText(/다시 연결했어요.*사진과 사진 스티커는 다시 붙여 주세요/)).toBeVisible();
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

  test("[TC-115] C02→A03→A07 에서 뒤로·앞으로: 같은 초안과 입력 유지, 위치에서 뒤로 한 번 = 오브제 @webkit", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("단계 이동 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: "봉투에 담기" }).click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.goBack();
    await expect(page.getByRole("button", { name: "봉투에 담기" }), "위치에서 뒤로 한 번 = 오브제").toBeVisible();
    await page.goBack();
    await expect(page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` })).toHaveValue("단계 이동 QA");
    await page.goForward();
    await expect(page.getByRole("button", { name: "봉투에 담기" })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
    const ls = lettersOfMap(map.milemapId);
    expect(ls).toHaveLength(1);
    expect(ls[0].id).toBe(w.letterId);
    const g = (await asBrowser(page).getLetter(w.letterId)).body;
    expect(g).toMatchObject({ content: "단계 이동 QA", departureSigunguCode: REGION.해운대구 });
  });

  test("[TC-116] 저장 실패 뒤 뒤로 → 이탈 확인에서 「계속 쓸게요」 → 입력 유지", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await failPatches(page, 100);
    await w.body.fill("미저장 값");
    await expect(saveStatus(page)).toContainText("저장하지 못했어요");
    await page.getByRole("button", { name: "뒤로" }).click();
    const dialog = page.getByRole("alertdialog", { name: "작성 중인 글이 저장되지 않았어요" }).or(page.getByRole("dialog", { name: "작성 중인 글이 저장되지 않았어요" }));
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "나갈게요" })).toBeVisible();
    await dialog.getByRole("button", { name: "계속 쓸게요" }).click();
    await expect(dialog).toBeHidden();
    await expect(w.body).toHaveValue("미저장 값");
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}/write$`));
  });

  test("[TC-116] 저장 실패 뒤 브라우저(안드로이드) 뒤로 가기에도 이탈 확인 @webkit", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await failPatches(page, 100);
    await w.body.fill("미저장 값");
    await expect(saveStatus(page)).toContainText("저장하지 못했어요");
    await page.goBack();
    await page.waitForTimeout(1000);
    const dialog = page.getByRole("alertdialog", { name: "작성 중인 글이 저장되지 않았어요" }).or(page.getByRole("dialog", { name: "작성 중인 글이 저장되지 않았어요" }));
    const stayed = /\/write$/.test(page.url());
    expect(stayed && (await dialog.isVisible()),
      "브라우저 뒤로 가기는 이탈 확인 없이 C01 로 나감(fe src/app/c/[mapId]/write/WriteFlow.tsx:462-466 의 확인 Dialog 는 화면의 「뒤로」 버튼에만 연결, popstate 는 경로가 바뀌면 그냥 넘김 :228)").toBe(true);
  });

  test("[TC-117] A07에서 새로고침 → C02에 저장 본문, 뒤로 가기가 중간 단계로 돌려보내지 않음", async ({ page }) => {
    const { map } = await newOwner(OWNER);
    const w = await openWrite(page, map.milemapId);
    await w.body.fill("새로고침 QA");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.getByRole("button", { name: "봉투에 담기" }).click();
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("button", { name: "봉인하기" })).toBeVisible();
    await page.getByRole("button", { name: "다시 볼게요" }).dispatchEvent("click"); // dev 오버레이가 덮을 때가 있어요
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible(); // A07
    await page.reload();
    const body = page.getByRole("textbox", { name: `${OWNER}에게 쓸 편지` });
    await expect(body).toHaveValue("새로고침 QA");
    await page.goBack();
    await page.waitForTimeout(1000);
    const atObject = await page.getByRole("button", { name: "봉투에 담기" }).isVisible();
    const atLocation = await page.getByRole("searchbox", { name: "동네, 구 이름" }).isVisible();
    test.info().annotations.push({ type: "새로고침 뒤 뒤로", description: `url=${page.url()} 오브제=${atObject} 위치=${atLocation}` });
    expect(atObject || atLocation, "새로고침 뒤 뒤로 가기가 이전 중간 단계(오브제/위치)로 돌려보냄 (fe src/app/c/[mapId]/write/WriteFlow.tsx:226 은 새로고침한 현재 칸만 compose 로 바꾸고 앞 칸들의 writeStep 은 남겨 둬서 popstate(:227-237)가 오브제 단계로 보냄)").toBe(false);
  });
});
