import { newOwner } from "../support/api";
import { REGION } from "../support/env";
import { attachJson, fixture, gaEvents, gaHits, stubGtag, type GaHit } from "../support/d-helpers";
import { expect, pickRegion, startWritingUI, test } from "../support/ui";

/**
 * GA 이벤트. 3100 은 GA 가 꺼진 빌드라, GA ID(G-QATEST0001)를 넣은 dev 서버 3110 에서 봐요(/api 는 같은 8080).
 * 외부 gtag.js 는 빈 스크립트로 막고 gtag() 가 dataLayer 에 쌓은 값만 봐요(e2e/analytics.spec.ts 와 같은 방식).
 * 3110 이 떠 있지 않으면 건너뛰어요.
 */
const GA_WEB = "http://localhost:3110";
test.use({ baseURL: GA_WEB });

test.beforeAll(async () => {
  const up = await fetch(GA_WEB).then((r) => r.ok).catch(() => false);
  test.skip(!up, "GA 켠 dev 서버(3110)가 없음");
});

test.beforeEach(async ({ page, context }) => {
  await stubGtag(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: GA_WEB });
});

const named = (hits: GaHit[], name: string) => hits.filter((h) => h.name === name);
const common = (h: GaHit | undefined) => h && { season: h.params?.season, entry_from: h.params?.entry_from, in_app: h.params?.in_app };

test.describe("GA 이벤트 (GA 켠 빌드 3110)", () => {
  test("[TC-213] 주인 행동 이벤트(map_create_start/done, share_link_share, manage_link_copy, manage_recover)와 공통 필드", async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await page.getByRole("button", { name: "내 마일맵 만들기" }).click();
    await expect(page).toHaveURL(/\/start/);
    await page.getByRole("textbox", { name: "내 이름" }).fill("QAGA주인");
    await page.getByRole("button", { name: "다음" }).click();
    await pickRegion(page, "마포", /서울 마포구/);
    const created = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/milemaps") && r.status() === 201);
    await page.getByRole("button", { name: /마일맵 만들기/ }).click();
    const manageUrl: string = (await (await created).json()).manageUrl;
    await expect(page.getByText(/관리 링크, 꼭 챙기세요/)).toBeVisible();
    await page.getByRole("button", { name: "링크만 복사" }).click();
    await expect(page.getByText("관리 링크 복사 완료")).toBeVisible();
    await page.getByRole("button", { name: "편지 받기" }).click();
    await page.getByRole("dialog", { name: "스토리에 올리기" }).getByRole("button", { name: "링크 복사", exact: true }).click();
    await expect(page.getByRole("button", { name: "링크 복사 완료" })).toBeVisible();
    const first = await gaEvents(page);

    await context.clearCookies();
    await page.goto(`/m/${manageUrl.split("/m/")[1]}`);
    await expect(page.getByRole("heading", { name: "QAGA주인의 마일맵" })).toBeVisible();
    await expect.poll(async () => named(await gaEvents(page), "manage_recover").length).toBeGreaterThan(0);
    const second = await gaEvents(page);
    await attachJson("GA 이벤트", { first: first.map((h) => [h.name, h.params]), second: second.map((h) => [h.name, h.params]) });

    for (const n of ["map_create_start", "map_create_done", "manage_link_copy", "share_link_share"]) {
      const ev = named(first, n);
      expect.soft(ev.length, `${n} 1번`).toBe(1);
      expect.soft(common(ev[0]), `${n} 공통 필드`).toEqual({ season: "christmas", entry_from: "landing", in_app: false });
    }
    expect.soft(named(first, "map_create_done")[0]?.params?.sido).toBe("11");
    expect.soft(named(first, "manage_link_copy")[0]?.params?.method).toBe("copy");
    expect.soft(named(first, "share_link_share")[0]?.params?.method).toBe("copy");
    const rec = named(second, "manage_recover");
    expect.soft(rec.map((h) => h.params?.ok)).toEqual([true]);
    expect.soft(common(rec[0])).toEqual({ season: "christmas", entry_from: "manage", in_app: false });
    expect(test.info().errors).toHaveLength(0);
  });

  test("[TC-214] 친구 행동 이벤트(visit_map, letter_start, letter_sent)와 사진·스티커 값", async ({ page }) => {
    test.setTimeout(150_000);
    const { map } = await newOwner("QAGA친구");
    const body = await startWritingUI(page, map.milemapId, "QAGA친구");
    await body.fill("GA 친구 QA");
    await page.locator("input[type=file]").setInputFiles(fixture("snow.jpg"));
    await expect(page.getByRole("img", { name: "편지에 붙인 사진" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "다 썼어요" }).click();
    await page.locator("label input[type=file]").setInputFiles(fixture("portrait.png"));
    await expect(page.getByText("스티커 완성")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("button", { name: "이 스티커에 담기" }).click();
    // 스티커를 올리면 바로 위치 단계로 가요
    await pickRegion(page, "해운대", /부산 해운대구/);
    await page.getByRole("button", { name: "다음" }).click();
    await page.getByRole("button", { name: "봉인하기" }).click();
    await expect.poll(async () => named(await gaEvents(page), "letter_sent").length, { timeout: 20_000 }).toBe(1);
    const ev = await gaEvents(page);
    await attachJson("GA 이벤트", ev.map((h) => [h.name, h.params]));
    const visit = named(ev, "visit_map");
    expect.soft(visit.length).toBeGreaterThanOrEqual(1);
    expect.soft(visit[0]?.params).toMatchObject({ is_owner: false, season: "christmas", entry_from: "visitor", in_app: false });
    expect.soft(named(ev, "letter_start").length, "letter_start 1번").toBe(1);
    expect.soft(named(ev, "letter_sent")[0]?.params).toMatchObject({ sticker_count: 1, has_photo: true, entry_from: "visitor" });
    expect(test.info().errors).toHaveLength(0);
  });

  test("[TC-216] GA 로 나가는 값에 관리 토큰·마일맵 ID·본문·이름이 없고 경로는 패턴으로 바뀐다", async ({ page, context }) => {
    test.setTimeout(120_000);
    const sent: string[] = [];
    context.on("request", (r) => {
      if (/google-analytics|googletagmanager/.test(r.url())) sent.push(r.url() + " " + (r.postData() ?? ""));
    });
    const { map, token } = await newOwner("QA민지", REGION.마포구);
    const body = await startWritingUI(page, map.milemapId, "QA민지");
    await body.fill("QA-PRIVATE-072");
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    const nickname = (await page.getByText(/^From\. /).textContent())!.replace("From. ", "").trim();
    const visitorHits = await gaHits(page);

    await context.clearCookies();
    await page.goto(`/m/${token}`);
    await expect(page.getByRole("heading", { name: "QA민지의 마일맵" })).toBeVisible();
    await expect.poll(async () => named(await gaEvents(page), "manage_recover").length).toBeGreaterThan(0);
    const manageHits = await gaHits(page);

    const all = [...visitorHits, ...manageHits].map((h) => h.raw).join("\n") + "\n" + sent.join("\n");
    await attachJson("GA hit 전체", { visitor: visitorHits.map((h) => h.raw), manage: manageHits.map((h) => h.raw), network: sent });
    expect(all).toContain("/c/[mapId]");
    expect(all).toContain("/m/[token]");
    for (const [what, v] of [["관리 토큰", token], ["마일맵 ID", map.milemapId], ["편지 본문", "QA-PRIVATE-072"], ["마일맵 이름", "QA민지"], ["닉네임", nickname]] as const) {
      expect.soft(all, `GA 로 ${what}(${v}) 가 나가면 안 됨`).not.toContain(v);
    }
    expect(test.info().errors).toHaveLength(0);
  });

  test("[TC-219] in_app 은 인앱 UA(인스타·카톡)에서 true, 일반 브라우저에서 false 이고 기록이 기능을 막지 않는다", async ({ browser }) => {
    test.setTimeout(90_000);
    const { map } = await newOwner("QA인앱");
    const uas = {
      일반: undefined,
      instagram: "Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UP1A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 Instagram 330.0.0.0.0 Android",
      kakaotalk: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.8.0",
    } as const;
    const got: Record<string, unknown> = {};
    for (const [name, ua] of Object.entries(uas)) {
      const ctx = await browser.newContext({ baseURL: GA_WEB, viewport: { width: 390, height: 844 }, ...(ua ? { userAgent: ua } : {}) });
      const p = await ctx.newPage();
      await stubGtag(p);
      await p.route("https://tiles.openfreemap.org/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await p.goto(`/c/${map.milemapId}`);
      await expect(p.getByRole("button", { name: "편지 쓰기" }), `${name}: 기능이 그대로`).toBeVisible();
      await expect.poll(async () => named(await gaEvents(p), "visit_map").length).toBeGreaterThan(0);
      got[name] = named(await gaEvents(p), "visit_map")[0]?.params?.in_app;
      await p.getByRole("button", { name: "편지 쓰기" }).click();
      await expect(p).toHaveURL(/\/write$/);
      await ctx.close();
    }
    await attachJson("visit_map in_app", got);
    expect(got).toEqual({ 일반: false, instagram: true, kakaotalk: true });
  });
});
