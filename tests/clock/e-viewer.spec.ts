import type { Page } from "@playwright/test";
import { Actor, MISSING_UUID, newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { closeArrival, closingMilo, expect, expectRead, focusElf, letterPopup, manageCard, passClosingMilo, readCount, rereadLetter, saveManageCardUI, test } from "../support/ui";
import { attachPhoto } from "../support/c-helpers";
import { hideLetter } from "../support/b-helpers";
import { pasteManage } from "../support/a-helpers";
import { collectPageErrors } from "../support/d-helpers";
import { AFTER_OPEN, asOwner, COLLECTING, countRequests, extraPage, firstOpenedAt, ownerWithSealed, useServerDate } from "../support/e-helpers";

/**
 * e 범위: 정각 이후 도착 · 개봉 뷰어 C05 · C06 · C07 (TC-175~193). clock 프로젝트에서 한 줄로 돌려요.
 * 편지는 수집 중(12/20)에 봉인하고, 서버 시각을 12/25 09:00 으로 옮긴 뒤 봐요.
 */
test.afterEach(async () => {
  await resetServerTime();
});

const PHOTO = (page: Page) => page.getByRole("img", { name: "편지에 붙인 사진" });
const next = (page: Page) => page.getByRole("button", { name: /^(다음 편지|다 읽었어요)$/ });

/** 주인 브라우저로 C05 까지 */
async function toC05(page: Page, token: string) {
  await useServerDate(page);
  const me = await asOwner(page, token);
  await page.goto("/map");
  await expect(page).toHaveURL(/\/map\/open$/);
  return me;
}

/** 뷰어에 보이는 편지 순서(= 지도 핀 순서) */
async function viewerOrder(me: Actor, milemapId: string): Promise<number[]> {
  const m = await me.getMap(milemapId);
  return (m.body.pins as { letterId: number | null }[]).flatMap((p) => (p.letterId === null ? [] : [p.letterId]));
}

test.describe("C05 도착", () => {
  test("[TC-175] 봉인 0통이면 「도착한 편지가 없어요」, 빈 뷰어를 열지 않고 지도로 간 뒤 0통 화면을 반복하지 않는다", async ({ page }) => {
    await setServerTime(COLLECTING);
    const { token } = await newOwner("민지");
    await setServerTime(AFTER_OPEN);
    await toC05(page, token);
    await expect(page.getByText("도착한 편지가 없어요")).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 열기" }), "빈 뷰어를 여는 버튼 없음").toHaveCount(0);
    await expect(readCount(page)).toHaveCount(0);
    await page.getByRole("button", { name: "내 마일섬으로" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    // 같은 브라우저로 다시 접속
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(page.url(), "0통 화면을 반복하지 않음").toMatch(/\/map$/);
    await expect(page.getByText("도착한 편지가 없어요")).toHaveCount(0);
  });

  test("[TC-176] 메리 크리스마스 · 2명의 요정, 섬의 요정은 각자 고른 옷", async ({ page }) => {
    await setServerTime(COLLECTING);
    const { token, map } = await newOwner("민지", REGION.마포구);
    for (const [region, design] of [[REGION.서울중구, "MILO_SANTA"], [REGION.해운대구, "MILO_SNOWMAN"]] as const) {
      const l = await newLetter(map.milemapId, { content: design, region });
      expect((await l.b.patch(l.letterId, { envelopeDesign: design })).status).toBe(204);
      expect((await l.b.seal(l.letterId)).status).toBe(200);
    }
    await setServerTime(AFTER_OPEN);
    const me = await toC05(page, token);
    await expect(page.getByText("메리 크리스마스!")).toBeVisible();
    await expect(page.getByText(/2명의 요정이 내 섬에\s*찾아왔어요/)).toBeVisible();
    const pins = (await me.getMap(map.milemapId)).body.pins as { envelopeDesign: string }[];
    expect(pins.map((p) => p.envelopeDesign).sort()).toEqual(["MILO_SANTA", "MILO_SNOWMAN"]);
    await test.info().attach("도착 화면(옷은 그림으로 확인)", { body: await page.screenshot(), contentType: "image/png" });
  });
});

test.describe("C06 편지 보기", () => {
  test("[TC-177] 첫 편지 열기: 본문 · 사진 배치 · 보낸 이름 · 지역 · 시각이 정확하고 마지막 안내 뒤 C07", async ({ page }) => {
    await setServerTime(COLLECTING);
    const o = await newOwner("민지", REGION.마포구);
    const l = await newLetter(o.map.milemapId, { content: "도착 QA", region: REGION.해운대구 });
    const layout = { x: 0.1, y: 0.2, scale: 1.2 };
    await attachPhoto(l.b, l.letterId, "snow.jpg", "image/jpeg", layout);
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    await setServerTime(AFTER_OPEN);
    const me = await toC05(page, o.token);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText("도착 QA")).toBeVisible();
    await expect(page.getByText("To. 민지")).toBeVisible();
    await expect(page.getByText(`From. ${l.nickname}`), "보낸 이름(닉네임)").toBeVisible();
    await expect(page.getByRole("dialog", { name: "받은 편지" }).getByText("부산 해운대구"), "출발 지역").toBeVisible();
    await expect(PHOTO(page)).toBeVisible();
    const style = (await PHOTO(page).getAttribute("style")) ?? "";
    expect(style, "사진 배치 x·y").toContain("object-position: 10% 20%");
    expect(style, "사진 배치 scale").toContain("scale(1.2)");
    // 시각은 화면에 없어서(LetterPaper.tsx) 응답으로 확인
    const r = await me.open(l.letterId);
    expect(r.body.arrivedAt).toBe("2026-12-25T00:00:00+09:00");
    expect(r.body.departureSigunguCode).toBe(REGION.해운대구);
    expect(r.body.arrivalSigunguCode).toBe(REGION.마포구);
    expect(r.body.departedAt).toBeTruthy();
    await expectRead(page, 1, 1);
    await page.getByRole("button", { name: "다 읽었어요" }).click();
    await expect(closingMilo(page)).toBeVisible();
  });

  test("[TC-178] 사진 없는 편지는 본문이 바로 읽히고 빈 사진 오류가 없으며 API photo 는 null", async ({ page }) => {
    const { token, a, letters } = await ownerWithSealed([{ content: "사진 없는 편지" }]);
    await setServerTime(AFTER_OPEN);
    const errors = collectPageErrors(page);
    const broken: string[] = [];
    page.on("response", (res) => res.request().resourceType() === "image" && res.status() >= 400 && broken.push(res.url()));
    await toC05(page, token);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText("사진 없는 편지")).toBeVisible();
    await expect(PHOTO(page)).toHaveCount(0);
    await expect(page.getByText("편지를 열지 못했어요")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(broken, "깨진 이미지 요청 없음").toEqual([]);
    const r = await a.open(letters[0].letterId);
    expect(r.status).toBe(200);
    expect(r.body.photo).toBeNull();
  });

  test("[TC-179] 「‹ ›」 · 화살표 키로 이전 · 다음 편지, 「2/3」은 읽은 만큼만 늘고, 긴 본문은 세로로 끝까지 읽힌다", async ({ page }) => {
    const long = ["셋", ...Array.from({ length: 45 }, (_, i) => `긴 본문 ${i + 1}번째 줄`), "셋 끝"].join("\n");
    const { token, map, letters } = await ownerWithSealed([{ content: "하나" }, { content: "둘" }, { content: long }]);
    await setServerTime(AFTER_OPEN);
    const me = await toC05(page, token);
    const text = new Map(letters.map((l, i) => [l.letterId, ["하나", "둘", "셋"][i]]));
    const order = (await viewerOrder(me, map.milemapId)).map((id) => text.get(id)!);
    expect(order.sort()).toEqual(["둘", "셋", "하나"]);
    const ordered = (await viewerOrder(me, map.milemapId)).map((id) => text.get(id)!);
    const at = async (i: number, read: number, how: string) => {
      await expectRead(page, 3, read, `${how}: 읽은 만큼 ${read}/3`);
      await expect(page.getByText(ordered[i], { exact: true }).or(page.getByText(new RegExp(`^${ordered[i]}\\n`))).first(), `${how}: ${ordered[i]}`).toBeVisible();
      await expect(next(page), "열리면 다음이 눌림").toBeEnabled();
    };
    await page.getByRole("button", { name: "편지 열기" }).click();
    await at(0, 1, "처음");
    await expect(page.getByRole("button", { name: "이전 편지" }), "첫 편지에는 ‹ 없음").toHaveCount(0);
    await next(page).click();
    await at(1, 2, "› 버튼");
    await page.getByRole("button", { name: "이전 편지" }).click();
    await at(0, 2, "‹ 버튼");
    await page.keyboard.press("ArrowRight");
    await at(1, 2, "→");
    await page.keyboard.press("ArrowLeft");
    await at(0, 2, "←");
    const target = ordered.indexOf("셋");
    for (let i = 0; i < target; i++) { await page.keyboard.press("ArrowRight"); await at(i + 1, Math.max(2, i + 2), "긴 본문까지"); }
    const last = page.getByText("셋 끝");
    await expect(last).toBeAttached();
    const box = (await letterPopup(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 15; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(80); }
    await expect(page.getByText("긴 본문 45번째 줄"), "세로 스크롤로 긴 본문 끝까지 읽힘").toBeInViewport({ ratio: 0.01 });
    await expectRead(page, 3, Math.max(2, target + 1), "스크롤은 넘기기가 아님");
  });

  test("[TC-180] 처음에서 이전은 안 넘어가고, → 길게 눌러도 한 통만, 마지막에서 빠른 두 번 탭은 완료 한 번", async ({ page }) => {
    const { token, map } = await ownerWithSealed([{ content: "첫째" }, { content: "둘째" }, { content: "셋째" }]);
    await setServerTime(AFTER_OPEN);
    await toC05(page, token);
    const opens = countRequests(page, "POST", /\/api\/letters\/\d+\/open$/);
    const mapGets = countRequests(page, "GET", new RegExp(`/api/milemaps/${map.milemapId}$`));
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expectRead(page, 3, 1);
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(300);
    await expectRead(page, 3, 1, "처음에서 이전으로 안 넘어감");
    await expect(next(page)).toBeEnabled();
    // 다음 편지가 아직 안 열렸으면 → 를 길게 눌러도 건너뛰지 않아요
    let release = () => {};
    const hold = new Promise<void>((r) => { release = r; });
    await page.route(/\/api\/letters\/\d+\/open$/, async (route) => { await hold; await route.fallback(); });
    for (let i = 0; i < 6; i++) await page.keyboard.down("ArrowRight"); // 두 번째부터 repeat=true
    await page.keyboard.up("ArrowRight");
    await page.waitForTimeout(500);
    await expectRead(page, 3, 2, "안 열린 편지를 건너뛰지 않음");
    release();
    await expect(next(page)).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await expectRead(page, 3, 3);
    await expect(page.getByText("셋째")).toBeVisible();
    await expect(next(page)).toBeEnabled();
    const before = mapGets();
    await next(page).dblclick().catch(() => undefined);
    await expect(closingMilo(page)).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(mapGets() - before, "마지막 완료(마일섬 재조회)는 한 번만").toBe(1);
    expect(opens(), "세 통을 한 번씩 열었음(건너뛴 편지 없음)").toBe(3);
  });

  // 12/24 frontend#207: 한 통이 안 열려도 다음 편지로 넘어가요. 못 연 편지가 남으면 마무리 인사 대신 개봉 첫 화면(C05)으로 돌아가요
  test("[TC-181] 다음 편지 열기가 5xx 면 「편지를 열지 못했어요」, 다음 편지로 넘어갈 수 있고, 못 연 편지가 남으면 C05 로 돌아가 다시 읽는다", async ({ page }) => {
    const texts = ["편지 가", "편지 나", "편지 다"];
    const { token, map, letters } = await ownerWithSealed(texts.map((content) => ({ content })));
    await setServerTime(AFTER_OPEN);
    const me = await toC05(page, token);
    const order = await viewerOrder(me, map.milemapId);
    const contentOf = new Map(letters.map((l, i) => [l.letterId, texts[i]]));
    let failing = true; // 뷰어는 pins 순서로 열어요. 두 번째 편지만 실패
    await page.route(new RegExp(`/api/letters/${order[1]}/open$`), (route) => {
      if (failing) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "서버에 문제가 생겼습니다. 잠시 후 다시 시도해 주세요." }) });
      return route.fallback();
    });
    await page.goto("/map/open");
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText(contentOf.get(order[0])!, { exact: true })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("편지를 열지 못했어요"), "실패 안내").toBeVisible();
    await expect(page.getByRole("button", { name: "다시 열기" })).toBeVisible();
    await expect(next(page), "못 연 편지에서도 › 로 넘어갈 수 있음").toBeEnabled();
    await next(page).click();
    await expect(page.getByText(contentOf.get(order[2])!, { exact: true }), "세 번째 편지").toBeVisible();
    await next(page).click(); // 「다 읽었어요」
    await expect(page.getByRole("button", { name: "편지 열기" }), "못 연 편지가 남아 개봉 첫 화면으로").toBeVisible();
    await expect(closingMilo(page), "마무리 인사는 안 나옴").toHaveCount(0);
    expect((await me.getMap(map.milemapId)).body.status, "아직 다 읽지 않음").toBe("READY_TO_OPEN");
    // 정상화 뒤 다시 읽기
    failing = false;
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText(contentOf.get(order[0])!, { exact: true })).toBeVisible();
    await next(page).click();
    await expect(page.getByText(contentOf.get(order[1])!, { exact: true }), "이번엔 두 번째 편지가 열림").toBeVisible();
    await next(page).click();
    await expect(page.getByText(contentOf.get(order[2])!, { exact: true })).toBeVisible();
    await next(page).click();
    await expect(closingMilo(page), "다 읽으면 마무리 인사").toBeVisible();
  });

  test("[TC-182] 다 읽은 뒤 지도를 다시 받지 못해도 오류 문구 없이 마일로의 인사로 마무리된다", async ({ page }) => {
    const { token, map, a } = await ownerWithSealed([{ content: "마지막 QA" }]);
    await setServerTime(AFTER_OPEN);
    await toC05(page, token);
    let failing = false;
    await page.route(new RegExp(`/api/milemaps/${map.milemapId}$`), (route) =>
      failing && route.request().method() === "GET"
        ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) })
        : route.fallback());
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText("마지막 QA")).toBeVisible();
    failing = true;
    await page.getByRole("button", { name: "다 읽었어요" }).click();
    await passClosingMilo(page);
    await expect(page.getByText(/못했어요|불러오지 못/)).toHaveCount(0);
    failing = false;
    expect((await a.getMap(map.milemapId)).body.status).toBe("OPENED");
    await page.goto("/map"); // 다시 들어와도 읽은 상태
    await expect(closingMilo(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "편지 열기" })).toHaveCount(0);
  });

  test("[TC-183] 3통 중 1통만 열고 닫으면 READY_TO_OPEN, 새로 접속해 남은 편지까지 열면 OPENED", async ({ page }) => {
    const { token, a, map, letters } = await ownerWithSealed([{ content: "가가" }, { content: "나나" }, { content: "다다" }]);
    await setServerTime(AFTER_OPEN);
    await toC05(page, token);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expectRead(page, 3, 1);
    await expect(page.getByText(/^(가가|나나|다다)$/).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
    expect(letters.filter((l) => firstOpenedAt(l.letterId) !== "")).toHaveLength(1);
    expect((await a.getMap(map.milemapId)).body.status, "남은 편지가 있는 동안").toBe("READY_TO_OPEN");
    // 새로 접속
    await page.goto("/map");
    await expect(page).toHaveURL(/\/map\/open$/);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await next(page).click();
    await expectRead(page, 3, 2);
    await expect.poll(() => letters.filter((l) => firstOpenedAt(l.letterId) !== "").length).toBe(2);
    expect((await a.getMap(map.milemapId)).body.status).toBe("READY_TO_OPEN");
    await next(page).click();
    await expectRead(page, 3, 3);
    await expect.poll(() => letters.filter((l) => firstOpenedAt(l.letterId) !== "").length).toBe(3);
    expect((await a.getMap(map.milemapId)).body.status, "마지막 편지가 열리면").toBe("OPENED");
    await next(page).click();
    await expect(closingMilo(page)).toBeVisible();
  });
});

test.describe("C07 다 읽은 뒤", () => {
  test("[TC-184] 마일로의 인사 → 섬에서 요정 · 봉투를 눌러 다시 읽고 「‹ ›」로 이어 보고, 닫으면 섬으로 돌아온다", async ({ page }) => {
    const { token, a, letters } = await ownerWithSealed([{ content: "마포 다시 읽기", region: REGION.마포구 }, { content: "부산 다시 읽기", region: REGION.해운대구 }]);
    await setServerTime(AFTER_OPEN);
    for (const l of letters) expect((await a.open(l.letterId)).status).toBe(200);
    await toC05(page, token);
    await passClosingMilo(page);
    await closingMilo(page).getByRole("button", { name: "내 마일섬으로" }).click();
    await expect(page).toHaveURL(/\/map$/);
    const popup = letterPopup(page);
    for (const [l, content] of [[letters[0], "마포 다시 읽기"], [letters[1], "부산 다시 읽기"]] as const) {
      await rereadLetter(page, l.nickname);
      await expect(popup.getByText(content), "요정에 해당하는 본문").toBeVisible();
      const other = content.startsWith("마포") ? "부산 다시 읽기" : "마포 다시 읽기";
      await page.getByRole("button", { name: "다음 편지" }).click();
      await expect(popup.getByText(other)).toBeVisible();
      await page.getByRole("button", { name: "다음 편지" }).click();
      await expect(popup.getByText(content), "끝에서 처음으로 이어짐").toBeVisible();
      await page.keyboard.press("Escape");
      await expect(popup).toBeHidden();
      await page.getByRole("button", { name: "섬 전체 보기" }).click();
      await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    }
  });

  test("[TC-269] 마일로의 인사: 글자 나오는 중 누르면 다 보이고, 「내 마일섬으로」 뒤 새로고침해도 다시 안 뜬다", async ({ page }) => {
    const { token } = await ownerWithSealed([{ content: "인사 QA" }]);
    await setServerTime(AFTER_OPEN);
    await toC05(page, token);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await next(page).click();
    await passClosingMilo(page);
    await closingMilo(page).getByRole("button", { name: "내 마일섬으로" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await page.reload();
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(closingMilo(page)).toHaveCount(0);
    expect(page.url()).toMatch(/\/map$/);
  });

  test("[TC-185] C07 에서 관리 링크 다시 저장 → 교체 확인 → 새 링크로 같은 지도 복구, 이전 링크는 무효", async ({ page, context, browser }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const { token: oldToken, a, map, letters } = await ownerWithSealed([{ content: "링크 교체 QA" }]);
    await setServerTime(AFTER_OPEN);
    for (const l of letters) await a.open(l.letterId);
    await toC05(page, oldToken);
    await expect(closingMilo(page)).toBeVisible();
    await passClosingMilo(page);
    await closingMilo(page).getByRole("button", { name: "관리 링크 새로 받기" }).click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg.getByText("예전 링크는 바로 막혀요")).toBeVisible();
    await dlg.getByRole("button", { name: "새로 받기" }).click();
    const sheet = manageCard(page);
    await expect(sheet.getByText(/새 관리 링크로\s*언제든 열어요/), "C00 에 새 주소").toBeVisible();
    const newToken = (await saveManageCardUI(page)).split("/m/")[1]; // 12/23부터 링크는 카톡(없으면 복사)으로만
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(oldToken);

    const { ctx, page: p2 } = await extraPage(browser);
    await p2.goto(`/m/${newToken}`);
    await expect(p2).toHaveURL(/\/map(\/open)?$/);
    const me2 = new Actor(p2.request);
    expect((await me2.me()).body.milemapId, "새 주소로 같은 지도").toBe(map.milemapId);
    await expect(closingMilo(p2).or(p2.getByRole("heading", { name: "민지의 마일섬" }))).toBeVisible();
    const old = await new Actor(p2.request).recover(oldToken);
    expect(old.status, "이전 주소는 무효").toBe(404);
    expect(old.body.code).toBe("INVALID_MANAGE_TOKEN");
    await ctx.close();
  });
});

test.describe("열기 API 권한 · 기록", () => {
  test("[TC-186] 도착 편지 열기는 주인 A 만 200, 작성자 B · 친구 C 는 403 NOT_RECIPIENT, 무세션은 401 NO_SESSION", async () => {
    const { a, map, letters } = await ownerWithSealed([{ content: "권한 QA" }]);
    const c = await Actor.fresh("friend-c");
    await c.session();
    await newLetter(map.milemapId, { actor: c }); // C 도 같은 지도 친구
    const none = await Actor.fresh("no-session");
    await setServerTime(AFTER_OPEN);
    const id = letters[0].letterId;
    const byA = await a.open(id);
    expect(byA.status).toBe(200);
    expect(byA.body.content).toBe("권한 QA");
    for (const [who, actor] of [["작성자 B", letters[0].b], ["친구 C", c]] as const) {
      const r = await actor.open(id);
      expect(r.status, who).toBe(403);
      expect(r.body.code, who).toBe("NOT_RECIPIENT");
      expect(r.text, who).not.toContain("권한 QA");
    }
    const r = await none.open(id);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("NO_SESSION");
  });

  test("[TC-187] 수집 중 B 는 자기 본문을 보고, A 의 일반 조회는 content · photo 가 null, A 의 개봉은 409 NOT_YET_ARRIVED", async () => {
    await setServerTime(COLLECTING);
    const o = await newOwner("민지");
    const l = await newLetter(o.map.milemapId, { content: "수집 중 비공개 QA", region: REGION.해운대구 });
    await attachPhoto(l.b, l.letterId, "snow.jpg");
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    const byB = await l.b.getLetter(l.letterId);
    expect(byB.status).toBe(200);
    expect(byB.body.content).toBe("수집 중 비공개 QA");
    expect(byB.body.photo).not.toBeNull();
    const byA = await o.a.getLetter(l.letterId);
    expect(byA.status).toBe(200);
    expect(byA.body.content).toBeNull();
    expect(byA.body.photo).toBeNull();
    expect(byA.text).not.toContain("수집 중 비공개 QA");
    const open = await o.a.open(l.letterId);
    expect(open.status).toBe(409);
    expect(open.body.code).toBe("NOT_YET_ARRIVED");
  });

  test("[TC-188] 없는 편지 ID 와 배송 없는 초안은 열기 404 LETTER_NOT_FOUND, 개봉 기록 없음", async () => {
    await setServerTime(COLLECTING);
    const o = await newOwner("민지");
    const draft = await newLetter(o.map.milemapId, { content: "봉인 안 한 초안", region: REGION.해운대구 });
    await setServerTime(AFTER_OPEN);
    for (const [what, id] of [["없는 ID", 2_000_000_000], ["배송 없는 초안", draft.letterId]] as const) {
      const r = await o.a.open(id);
      expect(r.status, what).toBe(404);
      expect(r.body.code, what).toBe("LETTER_NOT_FOUND");
    }
    expect(firstOpenedAt(draft.letterId), "개봉 기록 없음").toBe("");
    void MISSING_UUID;
  });

  test("[TC-189] 두 번 열어도 200 이고 first_opened_at 은 처음 값 그대로", async () => {
    const { a, letters } = await ownerWithSealed([{ content: "두 번 열기 QA" }]);
    const id = letters[0].letterId;
    await setServerTime(AFTER_OPEN);
    expect((await a.open(id)).status).toBe(200);
    const first = firstOpenedAt(id);
    expect(first).toMatch(/^2026-12-25 00:0\d:|^2026-12-25 09:00/); // DB 는 UTC 로 저장
    await setServerTime("2026-12-27T15:00:00+09:00");
    const again = await a.open(id);
    expect(again.status).toBe(200);
    expect(again.body.content).toBe("두 번 열기 QA");
    expect(firstOpenedAt(id), "최초 값 유지").toBe(first);
  });

  test("[TC-190] 뷰어에서 쿠키가 사라지면 다음 편지 401 → C09, 관리 링크로 복구 뒤 같은 지도 · 편지를 읽는다", async ({ page, context }) => {
    const { token, map, letters } = await ownerWithSealed([{ content: "쿠키 하나" }, { content: "쿠키 둘" }]);
    await setServerTime(AFTER_OPEN);
    const me = await toC05(page, token);
    const order = await viewerOrder(me, map.milemapId);
    const byId = new Map(letters.map((l, i) => [l.letterId, ["쿠키 하나", "쿠키 둘"][i]]));
    const contents = order.map((id) => byId.get(id)!);
    const opens401 = countRequests(page, "POST", /\/api\/letters\/\d+\/open$/);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText(contents[0], { exact: true })).toBeVisible();
    await context.clearCookies();
    await expect(next(page)).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("heading", { name: /이 기기엔\s*마일섬이 없어요/ }), "401 뒤 C09").toBeVisible();
    expect(opens401()).toBeGreaterThanOrEqual(2);
    // 이 C09 는 같은 /map 화면 안에서 보여요
    await pasteManage(page, map.manageUrl);
    await expect(page).toHaveURL(/\/map\/open$/);
    expect((await new Actor(page.request).me()).body.milemapId, "같은 지도").toBe(map.milemapId);
    await page.getByRole("button", { name: "편지 열기" }).click();
    await expect(page.getByText(contents[0], { exact: true })).toBeVisible();
    await expect(next(page)).toBeEnabled();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText(contents[1], { exact: true }), "복구 뒤 다음 편지").toBeVisible();
  });

  test("[TC-191] 공개 2통 + 숨김 1통: 공개 2통만 열면 OPENED · letterCount=2, 숨김 편지는 목록에 없다", async ({ page }) => {
    const { token, a, map, letters } = await ownerWithSealed([{ content: "공개 1" }, { content: "공개 2" }, { content: "숨김 3" }]);
    hideLetter(letters[2].letterId);
    await setServerTime(AFTER_OPEN);
    const m0 = await a.getMap(map.milemapId);
    expect(m0.body.letterCount).toBe(2);
    expect((m0.body.pins as { letterId: number }[]).map((p) => p.letterId)).not.toContain(letters[2].letterId);
    await toC05(page, token);
    await expect(page.getByText(/2명의 요정이 내 섬에\s*찾아왔어요/)).toBeVisible();
    for (const l of letters.slice(0, 2)) expect((await a.open(l.letterId)).status).toBe(200);
    const m = await a.getMap(map.milemapId);
    expect(m.body.status, "숨긴 편지가 완료를 막지 않음").toBe("OPENED");
    expect(m.body.letterCount).toBe(2);
    expect((m.body.pins as { letterId: number }[]).map((p) => p.letterId)).not.toContain(letters[2].letterId);
  });

  test("[TC-192] 오픈 전 주인 지도: 요정과 봉투를 눌러도 편지가 안 열리고 남은 시간만 보이며 /map/open 직접 진입도 수집 지도", async ({ page }) => {
    const { token } = await ownerWithSealed([{ content: "오픈 전 비밀 QA", region: REGION.마포구 }]);
    await setServerTime("2026-12-24T20:00:00+09:00");
    await useServerDate(page);
    const me = await asOwner(page, token);
    const opens = countRequests(page, "POST", /\/api\/letters\/\d+\/open$/);
    await page.goto("/map");
    await expect(page.getByRole("timer")).toBeVisible();
    const m = await me.getMap((await me.me()).body.milemapId);
    const nick = m.body.pins[0].senderNickname as string;
    await closeArrival(page);
    await focusElf(page, nick);
    await expect(page.getByText(`이 동네에서 편지 1통이 왔어요`)).toBeVisible();
    const env = page.getByRole("button", { name: `${nick}의 편지`, exact: true });
    await env.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText(new RegExp(`뒤에 ${nick}의 편지가 열려요`)), "남은 시간만").toBeVisible();
    await expect(letterPopup(page)).toHaveCount(0);
    await page.goto("/map/open");
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("timer"), "수집 상태 지도").toBeVisible();
    await expect(page.getByRole("dialog", { name: "받은 편지" })).toHaveCount(0);
    await expect(page.getByText("오픈 전 비밀 QA")).toHaveCount(0);
    expect(opens(), "편지 열기 요청 없음").toBe(0);
  });

  test("[TC-193] 지도 상태: 개봉 전 READY_TO_OPEN → 1통 연 뒤 READY_TO_OPEN → 2통 연 뒤 OPENED, letterCount 는 계속 2", async () => {
    const { a, map, letters } = await ownerWithSealed([{ content: "상태 1" }, { content: "상태 2" }]);
    await setServerTime(AFTER_OPEN);
    const s0 = (await a.getMap(map.milemapId)).body;
    expect([s0.status, s0.letterCount]).toEqual(["READY_TO_OPEN", 2]);
    expect((await a.open(letters[0].letterId)).status).toBe(200);
    const s1 = (await a.getMap(map.milemapId)).body;
    expect([s1.status, s1.letterCount]).toEqual(["READY_TO_OPEN", 2]);
    expect((await a.open(letters[1].letterId)).status).toBe(200);
    const s2 = (await a.getMap(map.milemapId)).body;
    expect([s2.status, s2.letterCount]).toEqual(["OPENED", 2]);
  });
});
