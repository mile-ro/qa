import type { Page, Request } from "@playwright/test";
import { createMapUI, expect, pickRegion, recordApi, test } from "../support/ui";
import { browserSession, mapCountOfUser, ownerHeader, toLocationStep, userIdOf } from "../support/a-helpers";

const nameBox = (page: Page) => page.getByRole("textbox", { name: "내 이름" });
const nameHeading = (page: Page) => page.getByRole("heading", { name: /내 이름을 정해주세요/ });

/** POST /api/milemaps 본문 기록 */
function recordCreateBodies(page: Page) {
  const bodies: any[] = [];
  page.on("request", (r: Request) => {
    if (r.method() === "POST" && r.url().endsWith("/api/milemaps")) bodies.push(r.postDataJSON());
  });
  return bodies;
}

test.describe("마일맵 만들기 A02·A07 (화면)", () => {
  test("[TC-014] 민지 · 서울 마포구로 만들면 0통 마일맵 하나와 C00 관리 링크", async ({ page, api }) => {
    await createMapUI(page, "민지", "마포", /서울 마포구/);
    await expect(page).toHaveURL(/\/map\?new=1/);
    const sheet = page.getByRole("dialog", { name: "관리 링크 저장" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("관리 링크, 꼭 챙기세요!")).toBeVisible();
    const shown = (await sheet.getByText(/\/m\//).first().textContent()) ?? "";
    const me = await api.me();
    const map = await api.getMap(me.body.milemapId);
    expect(map.body).toMatchObject({ name: "민지", ownerSigunguCode: "11440", letterCount: 0, isOwner: true });
    expect(mapCountOfUser(userIdOf(await browserSession(page.context())))).toBe(1);
    // 시트의 링크가 이 지도 전용(복구하면 같은 지도) 인지
    const token = shown.trim().split("/m/")[1];
    expect(token, "시트에 관리 링크 원문").toMatch(/^[A-Za-z0-9_-]{20,}$/);
    const other = await page.context().browser()!.newContext();
    const r = await other.request.post("http://localhost:8080/api/milemaps/sessions", { data: { token } });
    expect(r.status()).toBe(200);
    expect((await r.json()).milemapId).toBe(me.body.milemapId);
    await other.close();
  });

  for (const name of ["가", "가".repeat(20)]) {
    test(`[TC-015] 이름 ${name.length}자: 카운터와 최종 이름 일치`, async ({ page, api }) => {
      const bodies = recordCreateBodies(page);
      await page.goto("/start");
      await nameBox(page).fill(name);
      await expect(page.getByText(`${name.length}/20`)).toBeVisible();
      await page.getByRole("button", { name: "다음" }).click();
      await pickRegion(page, "마포", /서울 마포구/);
      await page.getByRole("button", { name: /마일맵 만들기/ }).click();
      await expect(page).toHaveURL(/\/map/);
      expect(bodies.at(-1).name).toBe(name);
      const me = await api.me();
      expect((await api.getMap(me.body.milemapId)).body.name).toBe(name);
    });
  }

  test("[TC-016] 21자 붙여넣기: 21자 이름으로 진행되지 않는다", async ({ page }) => {
    const bodies = recordCreateBodies(page);
    await page.goto("/start");
    await nameBox(page).fill("가".repeat(21));
    const value = await nameBox(page).inputValue();
    if (value.length > 20) {
      await page.getByRole("button", { name: "다음" }).click({ force: true });
      await expect(page.getByText("이름은 20자까지 쓸 수 있어요")).toBeVisible();
      await expect(nameHeading(page)).toBeVisible();
    } else {
      // 입력이 20자로 잘림 → 진행은 20자 이름으로만
      expect(value).toBe("가".repeat(20));
      await expect(page.getByText("20/20")).toBeVisible();
      await page.getByRole("button", { name: "다음" }).click();
      await expect(page.getByRole("heading", { name: new RegExp(`^${"가".repeat(20)}님의`) })).toBeVisible();
      await pickRegion(page, "마포", /서울 마포구/);
      await page.getByRole("button", { name: /마일맵 만들기/ }).click();
      await expect(page).toHaveURL(/\/map/);
    }
    expect(bodies.filter((b) => (b.name as string).length > 20)).toHaveLength(0);
  });

  test("[TC-017] 빈 이름 · 공백 3개는 안내 후 이름 단계에 머문다", async ({ page }) => {
    const log = recordApi(page);
    await page.goto("/start");
    for (const v of ["", "   "]) {
      await nameBox(page).fill(v);
      await page.getByRole("button", { name: "다음" }).click({ force: true }); // aria-disabled 라도 실제 탭은 눌려요
      await expect(page.getByText("이름을 써 주세요").first(), `입력 ${JSON.stringify(v)}`).toBeVisible();
      await expect(nameHeading(page)).toBeVisible();
      await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeHidden();
    }
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
  });

  test("[TC-018] 이모지 10개는 20/20 으로 받고 11번째는 들어가지 않는다(서버와 같음)", async ({ page, api }) => {
    const bodies = recordCreateBodies(page);
    await page.goto("/start");
    await nameBox(page).pressSequentially("😀".repeat(10));
    await expect(page.getByText("20/20")).toBeVisible();
    await nameBox(page).pressSequentially("😀");
    await expect(page.getByText("20/20")).toBeVisible();
    expect(await nameBox(page).inputValue()).toBe("😀".repeat(10));
    await page.getByRole("button", { name: "다음" }).click();
    await pickRegion(page, "마포", /서울 마포구/);
    await page.getByRole("button", { name: /마일맵 만들기/ }).click();
    await expect(page).toHaveURL(/\/map/);
    expect(bodies.at(-1).name).toBe("😀".repeat(10));
    expect((await api.me()).body.milemapId).toBeTruthy();
  });

  test("[TC-020] 위치 단계에서 뒤로 → 이름 수정 → 생성 요청엔 최종 이름 @webkit", async ({ page }) => {
    const bodies = recordCreateBodies(page);
    await toLocationStep(page, "민지");
    await expect(page.getByText(/만든 뒤에는 바꿀 수 없어요/)).toBeVisible();
    await page.getByRole("button", { name: "뒤로" }).click();
    await expect(nameBox(page)).toHaveValue("민지");
    await nameBox(page).fill("민지QA");
    await page.getByRole("button", { name: "다음" }).click();
    await expect(page.getByRole("heading", { name: /민지QA님의/ })).toBeVisible();
    await pickRegion(page, "마포", /서울 마포구/);
    await expect(page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" })).toBeVisible();
    await page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" }).click();
    await expect(page).toHaveURL(/\/map/);
    expect(bodies.length).toBeGreaterThan(0); // 세션 없이 들어와 401 → 세션 → 재전송이면 2건
    for (const b of bodies) expect(b).toEqual({ name: "민지QA", sigunguCode: "11440" });
  });

  test("[TC-021] /start 의 「이미 마일맵이 있어요」 → C09, 새 지도 없음", async ({ page, api }) => {
    const log = recordApi(page);
    await page.goto("/start");
    await page.getByRole("link", { name: "이미 마일맵이 있어요" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("heading", { name: /이 기기엔\s*마일맵이 없어요/ })).toBeVisible();
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
    const me = await api.me();
    expect(me.status === 401 || me.body.milemapId === null).toBe(true);
  });

  test("[TC-022] 지역을 안 고르고 만들기 → 지역 선택 안내, 요청 없음", async ({ page }) => {
    const log = recordApi(page);
    await toLocationStep(page, "민지");
    await page.getByRole("button", { name: "마일맵 만들기" }).click({ force: true }); // aria-disabled 라도 실제 탭은 눌려요
    await expect(page.getByText("지역을 골라 주세요")).toBeVisible();
    await expect(page).toHaveURL(/\/start$/);
    expect(log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
  });

  test("[TC-024] 첫 생성 요청 5xx → 입력 유지 · 재시도 성공, 지도는 1개", async ({ page, api }) => {
    let n = 0;
    await page.route("**/api/milemaps", async (route) => {
      if (route.request().method() === "POST" && n++ === 0)
        return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "INTERNAL_ERROR", message: "x" }) });
      return route.continue();
    });
    await toLocationStep(page, "민지");
    await pickRegion(page, "마포", /서울 마포구/);
    const cta = page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" });
    await cta.click();
    await expect(page.getByText("마일맵을 만들지 못했어요. 다시 눌러 주세요")).toBeVisible();
    await expect(page.getByRole("heading", { name: /민지님의/ })).toBeVisible();
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page).toHaveURL(/\/map\?new=1/);
    await expect(page.getByRole("dialog", { name: "관리 링크 저장" })).toBeVisible();
    const me = await api.me();
    expect((await api.getMap(me.body.milemapId)).body).toMatchObject({ name: "민지", ownerSigunguCode: "11440" });
    expect(mapCountOfUser(userIdOf(await browserSession(page.context())))).toBe(1);
  });
});

test.describe("지역 선택 A07 (화면)", () => {
  test("[TC-029] 「중구」 검색: 서울 중구 · 부산 중구 구분, 마지막 선택 코드로 전송", async ({ page, api }) => {
    const bodies = recordCreateBodies(page);
    await toLocationStep(page, "민지");
    await page.getByRole("searchbox", { name: "동네, 구 이름" }).fill("중구");
    const seoul = page.getByRole("button", { name: /서울 중구/ }).first();
    const busan = page.getByRole("button", { name: /부산 중구/ }).first();
    await expect(seoul).toBeVisible();
    await expect(busan).toBeVisible();
    await seoul.click();
    await expect(page.getByRole("button", { name: "서울 중구에서 마일맵 만들기" })).toBeVisible();
    await busan.click();
    await expect(page.getByRole("button", { name: "부산 중구에서 마일맵 만들기" })).toBeVisible();
    await page.getByRole("button", { name: "부산 중구에서 마일맵 만들기" }).click();
    await expect(page).toHaveURL(/\/map/);
    expect(bodies.at(-1).sigunguCode).toBe("26110");
    const me = await api.me();
    expect((await api.getMap(me.body.milemapId)).body.ownerSigunguCode).toBe("26110");
  });

  test("[TC-030] 결과 없음 안내 → 검색어 지우고 마포구 선택", async ({ page }) => {
    await toLocationStep(page, "민지");
    const box = page.getByRole("searchbox", { name: "동네, 구 이름" });
    await box.fill("없는동네QA");
    await expect(page.getByText("찾는 지역이 없어요. 구 이름으로 찾아 보세요")).toBeVisible();
    await box.fill("");
    await expect(page.getByText("찾는 지역이 없어요")).toBeHidden();
    await pickRegion(page, "마포", /서울 마포구/);
    await expect(page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" })).toBeVisible();
  });

  test("[TC-031] 현재 위치(마포 좌표) → 마포구 선택, 요청엔 시군구 코드 5자리만", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 37.566, longitude: 126.902 });
    const bodies = recordCreateBodies(page);
    const all: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/api/")) all.push(`${r.url()} ${r.postData() ?? ""}`); });
    await toLocationStep(page, "민지");
    await page.getByRole("button", { name: "현재 위치" }).click();
    const cta = page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" });
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page).toHaveURL(/\/map/);
    for (const b of bodies) expect(b).toEqual({ name: "민지", sigunguCode: "11440" });
    expect(all.join("\n"), "좌표가 서버로 나가면 안 됨").not.toMatch(/37\.56|126\.90/);
  });

  test("[TC-032] 위치 권한 거부 → 실패 안내, 검색으로 마포구 선택 후 생성", async ({ page }) => {
    await page.addInitScript(() => {
      const geo = { getCurrentPosition: (_ok: unknown, err: (e: unknown) => void) => setTimeout(() => err({ code: 1, message: "User denied Geolocation", PERMISSION_DENIED: 1 }), 50), watchPosition: () => 0, clearWatch: () => undefined };
      Object.defineProperty(navigator, "geolocation", { configurable: true, value: geo });
    });
    await toLocationStep(page, "민지");
    await page.getByRole("button", { name: "현재 위치" }).click();
    await expect(page.getByText("위치를 못 찾았어요. 직접 골라 주세요")).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeFocused();
    await pickRegion(page, "마포", /서울 마포구/);
    await page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" }).click();
    await expect(page).toHaveURL(/\/map\?new=1/);
  });

  test("[TC-033] 위치 응답이 오지 않아도 제한 시간 뒤 안내, 수동으로 해운대구", async ({ page }) => {
    await page.addInitScript(() => {
      const geo = { getCurrentPosition: () => undefined, watchPosition: () => 0, clearWatch: () => undefined }; // 콜백 없음(인앱)
      Object.defineProperty(navigator, "geolocation", { configurable: true, value: geo });
    });
    await toLocationStep(page, "민지");
    await page.getByRole("button", { name: "현재 위치" }).click();
    await expect(page.getByText("위치를 못 찾았어요. 직접 골라 주세요")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "현재 위치" })).not.toHaveAttribute("aria-busy", "true");
    await pickRegion(page, "해운대", /부산 해운대구/);
    await expect(page.getByRole("button", { name: "부산 해운대구에서 마일맵 만들기" })).toBeVisible();
  });

  test("[TC-034] 도쿄 좌표: 국내 지역을 임의로 고르지 않고 수동 선택 안내", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 35.6762, longitude: 139.6503 });
    await toLocationStep(page, "민지");
    await page.getByRole("button", { name: "현재 위치" }).click();
    await expect(page.getByText("위치를 못 찾았어요. 직접 골라 주세요")).toBeVisible();
    await expect(page.getByRole("button", { name: "마일맵 만들기", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /에서 마일맵 만들기$/ })).toHaveCount(0);
  });

  test("[TC-035] 최근 지역은 다시 고를 수 있고, 저장소가 막혀도 검색 · 선택은 된다", async ({ page, browser }) => {
    // 1) 같은 브라우저에서 한 번 마포구로 만든 이력 → 다른 사용자로 새 위치 단계
    await createMapUI(page, "최근QA", "마포", /서울 마포구/);
    const recent = await page.evaluate(() => localStorage.getItem("milero.recentSigungu"));
    expect(recent).toContain("11440");
    await page.context().clearCookies();
    await toLocationStep(page, "민지");
    const recentRow = page.getByRole("button", { name: /서울 마포구/ }).first();
    await expect(recentRow, "검색 없이 최근 지역이 보여야 함").toBeVisible();
    await recentRow.click();
    await expect(page.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" })).toBeVisible();

    // 2) 저장소가 막힌 브라우저
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ko-KR", baseURL: "http://localhost:3100" });
    const p2 = await ctx.newPage();
    await p2.route("https://tiles.openfreemap.org/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await p2.addInitScript(() => {
      const thrower = { get() { throw new DOMException("blocked", "SecurityError"); } };
      Object.defineProperty(window, "localStorage", thrower);
      Object.defineProperty(window, "sessionStorage", thrower);
    });
    const errors: string[] = [];
    p2.on("pageerror", (e) => errors.push(e.message));
    await p2.goto("/start");
    await p2.waitForTimeout(1500); // dev hydration
    await p2.getByRole("textbox", { name: "내 이름" }).fill("민지");
    await p2.getByRole("button", { name: "다음" }).click();
    await pickRegion(p2, "마포", /서울 마포구/);
    await p2.getByRole("button", { name: "서울 마포구에서 마일맵 만들기" }).click();
    await expect(p2).toHaveURL(/\/map/);
    await ctx.close();
  });
});
