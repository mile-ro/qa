import { newLetter, newOwner } from "../support/api";
import { OPEN, REGION } from "../support/env";
import { resetServerTime, setServerTime, sql } from "../support/infra";
import { closeArrival, expect, focusElf, letterCount, ownerMenu, sendLetterUI, sentPanel, test } from "../support/ui";
import { attachPhoto, deliveriesOf, fixture, startWriting } from "../support/c-helpers";
import { asOwner, COLLECTING, countRequests, extraPage, fetchWithServerDate, firstOpenedAt, letterStatus, ownerWithSealed, serverNowMs, useServerDate, waitServerPast } from "../support/e-helpers";

/**
 * e 범위: 수집 마감 · 개봉 시각 전환(TC-164~174). clock 프로젝트에서 한 줄로 돌려요.
 * 데이터는 수집 중(12/20)에 만들고 서버 시각을 옮겨요. 서버 시계는 설정한 시각부터 흘러서 「직전」은 1초 여유(:59.000)를 둬요.
 * 브라우저 화면은 useServerDate 로 응답 Date 헤더를 QA 서버 시각으로 맞춰요(운영에서 Date 헤더 = 서버 시계).
 */
test.afterEach(async () => {
  await resetServerTime();
});

const timer = (page: import("@playwright/test").Page) => page.getByRole("timer");

test.describe("0시 자동 전환 (화면)", () => {
  test("[TC-164] 주인 /map 을 열어 둔 채 카운트다운이 끝나면 새로고침 없이 C05 로 간다", async ({ page }) => {
    const { token } = await ownerWithSealed([{ content: "정각 전환 QA" }]);
    await setServerTime("2026-12-24T23:59:50+09:00");
    await useServerDate(page);
    await asOwner(page, token);
    const docs: string[] = []; // 문서(새로고침) 요청만. 클라이언트 이동은 안 셈
    page.on("request", (r) => r.isNavigationRequest() && r.frame() === page.mainFrame() && docs.push(r.url()));
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(timer(page)).toBeVisible();
    await expect(timer(page), "카운트다운이 서버 시각(23:59:5x) 기준").toHaveAttribute("aria-label", /오픈까지 0일 0시간 0분 \d+초$/);
    // 새로고침 없이 기다림
    await expect(page, "정각에 자동 재조회 → C05").toHaveURL(/\/map\/open$/, { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
    await expect(page.getByText(/1명의 요정이 내 섬에\s*찾아왔어요/)).toBeVisible();
    expect(await serverNowMs(), "전환은 서버 정각 뒤에").toBeGreaterThanOrEqual(Date.parse(OPEN));
    expect(docs, "사용자 새로고침 없이(문서 요청은 처음 /map 한 번)").toHaveLength(1);
  });

  test("[TC-165] 친구가 C01 을 열어 둔 채 정각이 지나면 편지 쓰기 버튼 대신 받는 시간이 끝났다는 안내", async ({ page }) => {
    await setServerTime(COLLECTING);
    const { map } = await newOwner("민지");
    await setServerTime("2026-12-24T23:59:52+09:00");
    await useServerDate(page);
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByRole("button", { name: "편지 쓰기" }), "정각 전에는 편지 쓰기").toBeVisible();
    await expect(timer(page)).toHaveAttribute("aria-label", /오픈까지 0일 0시간 0분 \d+초$/);
    await waitServerPast(OPEN);
    await expect(page.getByText(/편지를 받는 시간이\s*끝났어요/), "같은 탭에서 닫힘 안내").toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole("button", { name: "편지 쓰기" })).toHaveCount(0);
    await expect(timer(page), "카운트다운이 끝남").toHaveCount(0);
  });

  test("[TC-166] 작성(C02) 중 정각이 지나면 받는 시간 종료 안내 후 C01, 미완성 편지는 보내지지 않는다", async ({ page }) => {
    test.setTimeout(120_000);
    await setServerTime(COLLECTING);
    const { a, map } = await newOwner("민지");
    await setServerTime("2026-12-24T23:59:25+09:00");
    await useServerDate(page);
    const body = await startWriting(page, map.milemapId, "민지");
    await body.fill("정각 작성 중");
    expect(await serverNowMs(), "준비가 정각 전에 끝나야 함(준비가 너무 느림)").toBeLessThan(Date.parse(OPEN));
    const toast = page.getByText("받는 시간이 끝났어요");
    const seenToast = toast.waitFor({ state: "visible", timeout: 60_000 }).then(() => true, () => false);
    await waitServerPast(OPEN);
    // 정각 뒤 단계 이동 시도(아직 작성 화면이면)
    await page.getByRole("button", { name: "다 썼어요" }).click({ timeout: 2_000 }).catch(() => undefined);
    expect(await seenToast, "「받는 시간이 끝났어요」 안내").toBe(true);
    await expect(page, "C01 로 돌아감").toHaveURL(new RegExp(`/c/${map.milemapId}$`), { timeout: 15_000 });
    await expect(page.getByText(/편지를 받는 시간이\s*끝났어요/)).toBeVisible();
    const rows = sql(`select l.letter_id, l.status from letters l join maps m on m.map_id = l.map_id where m.public_id = '${map.milemapId}'`);
    for (const r of rows) {
      const [id, status] = r.split("|");
      expect(status, "미완성 편지는 봉인되지 않음").toBe("DRAFT");
      expect(deliveriesOf(Number(id))).toHaveLength(0);
    }
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(0);
  });

  test("[TC-167] 정각 직전 봉인해 C04 에 있으면 정각이 지나도 C04 유지, 다시 가 보면 정각 이후 지도", async ({ page }) => {
    test.setTimeout(150_000);
    await setServerTime(COLLECTING);
    const { map } = await newOwner("민지");
    await setServerTime("2026-12-24T23:59:10+09:00");
    await useServerDate(page);
    const body = await startWriting(page, map.milemapId, "민지");
    await body.fill("정각 직전 봉인");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await sendLetterUI(page);
    const sent = sentPanel(page);
    await expect(sent).toBeVisible();
    expect(await serverNowMs(), "봉인이 정각 전에 끝나야 함(준비가 너무 느림)").toBeLessThan(Date.parse(OPEN));
    await waitServerPast(OPEN, 120_000);
    await page.waitForTimeout(4_000); // 카운트다운 · 재조회가 돌 시간
    await expect(sent, "보내기 성공한 C04 유지").toBeVisible();
    await expect(page.getByText("받는 시간이 끝났어요")).toHaveCount(0);
    expect(page.url()).toMatch(new RegExp(`/c/${map.milemapId}/write`));
    // 다시 가 보면 정각 이후 지도
    await page.goto(`/c/${map.milemapId}`);
    await expect(page.getByText(/편지를 받는 시간이\s*끝났어요/)).toBeVisible();
    await expect(letterCount(page, 1)).toBeVisible();
  });
});

test.describe("창을 열어 둔 채 0시", () => {
  const states: [string, (page: import("@playwright/test").Page, nick: string) => Promise<void>][] = [
    ["편지 알림", async (p) => { await expect(p.getByRole("button", { name: "마일섬에서 보기" })).toBeVisible(); }],
    ["메뉴", async (p) => { await closeArrival(p); await ownerMenu(p).click(); await expect(p.getByRole("dialog")).toBeVisible(); }],
    ["새로 받기 창", async (p) => { await closeArrival(p); await ownerMenu(p).click(); await p.getByRole("button", { name: /관리 링크 새로 받기/ }).click(); await expect(p.getByRole("alertdialog").getByText("예전 링크는 바로 막혀요")).toBeVisible(); }],
    ["편지 받기", async (p) => { await closeArrival(p); await p.getByRole("button", { name: "편지 받기" }).click(); await expect(p.getByRole("button", { name: "링크만 복사" })).toBeVisible(); }],
    ["인스타 안내", async (p) => { await closeArrival(p); await p.getByRole("button", { name: "편지 받기" }).click(); await p.getByRole("button", { name: "인스타 스토리에 올리기" }).click(); await expect(p.getByRole("button", { name: "링크 복사" })).toBeVisible(); }],
    ["마일스톤 장식", async (p) => { await closeArrival(p); await p.getByRole("button", { name: /장식 보기$/ }).click(); await expect(p.getByRole("region", { name: "마일스톤 장식" })).toBeVisible(); }],
    ["요정에 다가감", async (p, nick) => { await closeArrival(p); await focusElf(p, nick); }],
  ];
  for (const [name, open] of states) {
    test(`[TC-268] ${name}: 열어 둔 채 0시가 되면 오픈 화면으로`, async ({ page }) => {
      const { token, letters } = await ownerWithSealed([{ content: "창 열어 둔 0시" }]);
      await setServerTime("2026-12-24T23:59:38+09:00");
      await useServerDate(page);
      await asOwner(page, token);
      await page.goto("/map");
      await open(page, letters[0].nickname);
      expect(await serverNowMs(), "준비가 정각 전에 끝나야 함").toBeLessThan(Date.parse(OPEN));
      await expect(page).toHaveURL(/\/map\/open$/, { timeout: 45_000 });
      await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
      await page.getByRole("button", { name: "편지 열기" }).click(); // 남은 창에 가리지 않고 눌림
      await expect(page.getByText("창 열어 둔 0시")).toBeVisible();
    });
  }
});

test.describe("0시 경계 (API)", () => {
  test("[TC-168] 열기: 오픈 직전(23:59:59)은 409 NOT_YET_ARRIVED · 연 시각 기록 없음, 정각부터 200 과 본문", async () => {
    const { a, letters } = await ownerWithSealed([{ content: "정각 개봉 QA" }]);
    const id = letters[0].letterId;
    expect(sql(`select to_char(arrived_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI:SS') from deliveries where letter_id = ${id}`)[0]).toBe("2026-12-25 00:00:00");
    await setServerTime("2026-12-24T23:59:59.000+09:00");
    const before = await a.open(id);
    expect(before.status).toBe(409);
    expect(before.body.code).toBe("NOT_YET_ARRIVED");
    expect(before.text).not.toContain("정각 개봉 QA");
    expect(firstOpenedAt(id), "직전 시도는 개봉 날짜를 남기지 않음").toBe("");
    await setServerTime(OPEN);
    const at = await a.open(id);
    expect(at.status).toBe(200);
    expect(at.body.content).toBe("정각 개봉 QA");
    expect(firstOpenedAt(id)).not.toBe("");
  });

  test("[TC-173] 정각 이후 미봉인 초안의 저장 · 닉네임 · 사진 주소 · 사진 삭제는 모두 409 MAILBOX_CLOSED, 값은 그대로", async () => {
    await setServerTime(COLLECTING);
    const { map } = await newOwner("민지");
    const l = await newLetter(map.milemapId, { content: "QA 초안 본문", region: REGION.해운대구 });
    const key = await attachPhoto(l.b, l.letterId, "snow.jpg");
    const before = await l.b.getLetter(l.letterId);
    await setServerTime("2026-12-25T00:00:01+09:00");
    const img = fixture("snow.jpg");
    const results = {
      저장: await l.b.patch(l.letterId, { content: "정각 뒤 새 본문" }),
      닉네임: await l.b.nickname(l.letterId),
      사진주소: await l.b.uploadUrl(l.letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: img.length }),
      사진삭제: await l.b.deletePhoto(l.letterId),
    };
    for (const [name, r] of Object.entries(results)) {
      expect.soft(r.status, `${name}: 409`).toBe(409);
      expect.soft(r.body?.code, `${name}: MAILBOX_CLOSED`).toBe("MAILBOX_CLOSED");
    }
    const after = await l.b.getLetter(l.letterId);
    expect(after.body.content, "본문 그대로").toBe("QA 초안 본문");
    expect(after.body.senderNickname, "닉네임 그대로").toBe(before.body.senderNickname);
    expect(after.body.photo, "사진 그대로").not.toBeNull();
    expect(after.body.photo?.url ?? "", "같은 사진 키").toContain(key);
    expect(after.body.status).toBe("DRAFT");
  });

  test("[TC-174] 정각 이후 이미 봉인한 자기 편지의 봉인 · 저장 · 사진 주소 · 삭제 · 닉네임은 409 ALREADY_SEALED 가 우선, 봉인 유지", async () => {
    await setServerTime(COLLECTING);
    const { map } = await newOwner("민지");
    const l = await newLetter(map.milemapId, { content: "봉인 QA", region: REGION.해운대구 });
    await attachPhoto(l.b, l.letterId, "snow.jpg");
    expect((await l.b.seal(l.letterId)).status).toBe(200);
    await setServerTime("2026-12-25T00:00:01+09:00");
    const img = fixture("snow.jpg");
    const results = {
      봉인: await l.b.seal(l.letterId),
      저장: await l.b.patch(l.letterId, { content: "정각 뒤 수정" }),
      사진주소: await l.b.uploadUrl(l.letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: img.length }),
      사진삭제: await l.b.deletePhoto(l.letterId),
      닉네임: await l.b.nickname(l.letterId),
    };
    for (const [name, r] of Object.entries(results)) {
      expect.soft(r.status, `${name}: 409`).toBe(409);
      expect.soft(r.body?.code, `${name}: ALREADY_SEALED 가 MAILBOX_CLOSED 보다 우선`).toBe("ALREADY_SEALED");
    }
    const after = await l.b.getLetter(l.letterId);
    expect(after.body.status).toBe("SEALED");
    expect(after.body.content).toBe("봉인 QA");
    expect(after.body.photo).not.toBeNull();
    expect(letterStatus(l.letterId)).toBe("SEALED");
  });
});

test.describe("기기 시계 · 시간대 · 재조회", () => {
  test("[TC-169] 한국 · 미국 시간대, 기기 시계 +10분이어도 같은 서버 정각에 표시 · 개봉이 바뀐다", async ({ browser }) => {
    test.setTimeout(120_000);
    const { a, token, letters } = await ownerWithSealed([{ content: "시간대 QA" }]);
    await setServerTime("2026-12-24T23:59:40+09:00");
    const server = await serverNowMs();
    const pages = [];
    for (const tz of ["Asia/Seoul", "America/Los_Angeles"]) {
      const { ctx, page } = await extraPage(browser, { timezoneId: tz });
      await page.clock.install({ time: server + 10 * 60_000 }); // 기기 시계 +10분(이미 정각 뒤)
      await useServerDate(page);
      await asOwner(page, token);
      await page.goto("/map");
      pages.push({ tz, ctx, page });
    }
    // 정각 전: 기기 시계로 조기 개봉하지 않음
    for (const { tz, page } of pages) {
      await expect(page.getByRole("heading", { name: "민지의 마일섬" }), tz).toBeVisible();
      await expect(page.getByRole("timer"), `${tz}: 서버 기준 카운트다운`).toHaveAttribute("aria-label", /오픈까지 0일 0시간 0분 \d+초$/);
    }
    expect(await serverNowMs()).toBeLessThan(Date.parse(OPEN));
    for (const { tz, page } of pages) expect(page.url(), `${tz}: 정각 전에는 /map`).not.toMatch(/\/map\/open/);
    const early = await a.open(letters[0].letterId);
    expect(early.status).toBe(409);
    // 서버 정각 뒤: 둘 다 C05
    await waitServerPast(OPEN);
    for (const { tz, page } of pages) {
      await expect(page, `${tz}: 서버 정각 뒤 C05`).toHaveURL(/\/map\/open$/, { timeout: 20_000 });
      await expect(page.getByRole("button", { name: "편지 열기" })).toBeVisible();
    }
    expect((await a.open(letters[0].letterId)).status).toBe(200);
    for (const { ctx } of pages) await ctx.close();
  });

  test("[TC-170] 정각 첫 재조회가 실패하거나 COLLECTING 이어도 뒤이은 재조회로 C05, 1분쯤 뒤부터는 30초 간격으로 계속 받는다", async ({ page, browser }) => {
    test.setTimeout(300_000); // 1분 뒤에도 30초마다 계속 받아서(frontend#197) 브라우저 시계를 4분 넘기는 데 오래 걸려요
    const { token, map } = await ownerWithSealed([{ content: "재조회 QA" }]);
    await setServerTime("2026-12-24T23:59:54+09:00");
    await useServerDate(page);
    await asOwner(page, token);
    // 서버가 처음 READY_TO_OPEN 을 줄 때 → 500(재시도 포함 두 번), 그다음 → COLLECTING 으로 바꿔 줌, 그 뒤 그대로
    let ready = 0;
    const mapPath = new RegExp(`/api/milemaps/${map.milemapId}$`);
    await page.route(mapPath, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const { res, headers } = await fetchWithServerDate(route);
      const body = await res.json().catch(() => null);
      if (body?.status === "READY_TO_OPEN" && ready < 3) {
        ready++;
        if (ready <= 2) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) });
        return route.fulfill({ response: res, headers, json: { ...body, status: "COLLECTING" } });
      }
      return route.fulfill({ response: res, headers });
    });
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page, "사용자 새로고침 없이 후속 재조회로 C05").toHaveURL(/\/map\/open$/, { timeout: 40_000 });
    expect(ready, "실패 · COLLECTING 응답을 거쳤음").toBe(3);

    // 정각 뒤(서버는 이미 0시 넘음)에도 계속 COLLECTING 만 오는 경우: 처음 약 1분은 3초 간격, 그 뒤엔 30초 간격으로 계속(frontend#197)
    const { ctx, page: p2 } = await extraPage(browser);
    await p2.clock.install({ time: await serverNowMs() });
    await useServerDate(p2);
    await asOwner(p2, token);
    await p2.route(mapPath, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const { res, headers } = await fetchWithServerDate(route);
      const body = await res.json().catch(() => null);
      return route.fulfill({ response: res, headers, json: { ...body, status: "COLLECTING" } });
    });
    const gets = countRequests(p2, "GET", mapPath);
    await p2.goto("/map");
    await expect(p2.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await p2.clock.runFor(5_000);
    await p2.clock.runFor(120_000);
    const n1 = gets();
    await p2.clock.runFor(120_000);
    const n2 = gets();
    expect(n1, "정각 뒤 재조회가 있었음").toBeGreaterThan(2);
    // 2분 동안 30초 간격이면 4번 안팎. 3초 간격(40번)으로 몰리지 않고, 멈추지도 않음
    expect(n2 - n1, "1분 뒤엔 30초 간격으로 계속 받음").toBeGreaterThanOrEqual(3);
    expect(n2 - n1, "1분 뒤엔 30초 간격으로 계속 받음").toBeLessThanOrEqual(5);
    await ctx.close();
  });

  test("[TC-172] 12/24 23:59 에 /map/open 을 직접 열면 C03 으로 돌아가고 본문이 안 보인다", async ({ page }) => {
    const { token } = await ownerWithSealed([{ content: "미리 보기 금지 QA" }]);
    await setServerTime("2026-12-24T23:59:00+09:00");
    await useServerDate(page);
    await asOwner(page, token);
    const opens = countRequests(page, "POST", /\/api\/letters\/\d+\/open$/);
    await page.goto("/map/open");
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(page.getByText("미리 보기 금지 QA")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "편지 열기" })).toHaveCount(0);
    expect(opens()).toBe(0);
  });
});

