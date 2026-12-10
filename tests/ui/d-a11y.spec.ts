import { newOwner, type Actor } from "../support/api";
import { collectPageErrors, report } from "../support/d-helpers";
import { expect, pickRegion, recordApi, startWritingUI, test } from "../support/ui";

async function ownerInBrowser(api: Actor, name: string) {
  await api.session();
  const r = await api.createMap(name);
  expect(r.status).toBe(201);
  return r.body as { milemapId: string; manageUrl: string; shareUrl: string };
}

/** 줄바꿈이 섞인 800자 본문 */
const LONG = Array.from({ length: 60 }, (_, i) => `${String(i + 1).padStart(2, "0")}번째 줄 메리 크리스마스 QA`).join("\n").slice(0, 800);

/** 버튼 가운데를 눌렀을 때 그 버튼이 맞는지(겹친 요소에 가리지 않음) */
const notCovered = (loc: import("@playwright/test").Locator) =>
  loc.evaluate((el) => {
    document.querySelectorAll("nextjs-portal").forEach((p) => ((p as HTMLElement).style.display = "none")); // dev 서버 표시(운영엔 없음)
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && (hit === el || el.contains(hit));
  });

async function longLetterToObjectStep(page: import("@playwright/test").Page, owner = "QA긴글") {
  const { map } = await newOwner(owner);
  const body = await startWritingUI(page, map.milemapId, owner);
  await body.fill(LONG);
  await expect(body).toHaveValue(LONG);
  return { map, body };
}

test.describe("모바일 작은 화면 (320×568)", () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test("[TC-207] 800자 본문을 써도 입력칸·저장 상태·「다 썼어요」를 볼 수 있다 (가상 키보드 제외) @webkit", async ({ page }) => {
    const { body } = await longLetterToObjectStep(page);
    // 본문 끝에 이어 쓰기: 브라우저가 커서 위치로 스크롤해요
    await body.focus();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("!");
    await expect(body).toHaveValue(LONG + "!");
    const caretBottom = await body.evaluate((el) => el.getBoundingClientRect().bottom - window.innerHeight);
    expect(caretBottom, "본문 끝(커서 줄)이 화면 안에 있어야 함(칸 아래 여백 16px 허용)").toBeLessThanOrEqual(16);
    await expect(page.getByRole("status").filter({ hasText: /저장/ })).toBeVisible();
    // 하단 버튼은 고정이 아니라 글 아래에 있어요. 스크롤로 닿고 다른 것에 가리지 않는지
    const done = page.getByRole("button", { name: "다 썼어요" });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport();
    expect(await notCovered(done), "「다 썼어요」가 다른 요소에 가려지면 안 됨").toBe(true);
    await done.click();
    await expect(page.getByRole("button", { name: /에 담기$/ }).first()).toBeVisible();
  });
});

test.describe("가로 화면", () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test("[TC-208] 가로 화면에서 긴 본문·다음 단계·메뉴 시트를 조작할 수 있다", async ({ page, api, context }) => {
    await longLetterToObjectStep(page, "QA가로");
    await page.getByRole("button", { name: "다 썼어요" }).click();
    const put = page.getByRole("button", { name: /에 담기$/ }).first();
    await put.scrollIntoViewIfNeeded();
    await expect(put).toBeInViewport();
    await put.click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();

    await context.clearCookies();
    await ownerInBrowser(api, "QA가로주인");
    await page.goto("/map");
    await page.getByRole("button", { name: "내 마일맵 메뉴" }).click();
    const renew = page.getByRole("button", { name: /관리 링크 새로 받기/ });
    await renew.scrollIntoViewIfNeeded();
    await expect(renew, "시트의 마지막 항목까지 닿아야 함").toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "내 마일맵 메뉴" })).toBeHidden();
  });
});

test.describe("데스크톱 200% 확대 (1280×800 → CSS 640×400)", () => {
  test.use({ viewport: { width: 640, height: 400 }, deviceScaleFactor: 2, isMobile: false, hasTouch: false });

  test("[TC-208] 200% 확대에서 긴 본문 작성과 다음 단계 이동이 겹침 없이 된다", async ({ page }) => {
    await longLetterToObjectStep(page, "QA확대");
    const done = page.getByRole("button", { name: "다 썼어요" });
    await done.scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport();
    expect(await notCovered(done), "「다 썼어요」가 다른 요소에 가려지면 안 됨").toBe(true);
    await done.click();
    const put = page.getByRole("button", { name: /에 담기$/ }).first();
    await put.scrollIntoViewIfNeeded();
    await put.click();
    await expect(page.getByRole("searchbox", { name: "동네, 구 이름" })).toBeVisible();
  });
});

test.describe("시트·접근성", () => {
  test("[TC-209] 키보드로 연 시트에 포커스가 들어가고 배경이 막히며, 닫으면 트리거로 돌아온다", async ({ page, api }) => {
    await ownerInBrowser(api, "QA포커스");
    await page.goto("/map");
    const trigger = page.getByRole("button", { name: "내 마일맵 메뉴" });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "내 마일맵 메뉴" });
    await expect(sheet).toBeVisible();
    await expect(sheet).toBeFocused();
    expect(await trigger.evaluate((el) => !!el.closest("[inert]")), "배경(트리거 포함)이 inert 로 막혀야 함").toBe(true);
    const fab = page.getByRole("button", { name: "편지 받기" });
    expect(await fab.evaluate((el) => !!el.closest("[inert]")), "배경 버튼이 막혀야 함").toBe(true);

    const outside: string[] = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const a = document.activeElement;
        const dlg = document.querySelector('[role="dialog"][aria-label="내 마일맵 메뉴"]');
        if (!a || a === document.body) return "body";
        return dlg?.contains(a) ? "in" : (a.textContent || a.getAttribute("aria-label") || a.tagName).trim().slice(0, 30);
      });
      if (where !== "in" && where !== "body") outside.push(where);
    }
    expect(outside, "Tab 이 시트 밖(배경)으로 나가면 안 됨").toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(trigger, "닫은 뒤 트리거로 포커스 복귀").toBeFocused();
  });

  test("[TC-210] 트리거를 빠르게 두 번 눌러도 시트가 하나만 열리고 바로 닫히지 않으며, 딤을 누르면 닫힌다 @webkit", async ({ page, api }) => {
    await ownerInBrowser(api, "QA더블탭");
    await page.goto("/map");
    await page.getByRole("button", { name: "편지 받기" }).dblclick();
    const sheet = page.getByRole("dialog", { name: "스토리에 올리기" });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(500);
    await expect(sheet, "더블탭 직후 바로 닫히면 안 됨").toBeVisible();
    expect(await page.getByRole("dialog", { name: "스토리에 올리기" }).count(), "시트가 중복으로 뜨면 안 됨").toBe(1);
    await page.mouse.click(195, 40); // 시트 위 딤
    await expect(sheet).toBeHidden();
  });

  test("[TC-211] 오류 문구는 상태 영역(aria-live)으로 읽히고, 만들기 중에는 버튼이 busy 이며 두 번 눌러도 한 번만 보낸다 (화면 읽기 도구 자체는 수동)", async ({ page }) => {
    await page.goto("/start");
    await page.getByRole("button", { name: "다음" }).click({ force: true }); // aria-disabled 라도 눌러서 이유를 알려 줘요
    const live = page.locator('[aria-live="polite"], [role="alert"], [role="status"]').filter({ hasText: /이름/ });
    await expect(live.first(), "빈 이름 오류가 읽히는 영역에 떠야 함").toBeVisible();

    await page.getByRole("textbox", { name: "내 이름" }).fill("QA읽기");
    await page.getByRole("button", { name: "다음" }).click();
    await pickRegion(page, "마포", /서울 마포구/);
    const log = recordApi(page);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/milemaps", async (route) => {
      if (route.request().method() === "POST") await gate;
      await route.continue();
    });
    const create = page.getByRole("button", { name: /마일맵 만들기/ });
    await create.click();
    await expect(create).toHaveAttribute("aria-busy", "true");
    await create.click({ force: true });
    await create.click({ force: true });
    release();
    await expect(page).toHaveURL(/\/map/);
    // 세션 없이 /start 로 바로 와서 첫 요청은 401 → 세션 받고 다시 보내요. 그 401 은 빼고 셉니다
    const creates = log.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps") && r.status !== 401);
    expect(creates.map((r) => r.status), "만들기 요청은 한 번(201), 중복 409 없음").toEqual([201]);
  });
});

test.describe("동작 줄이기", () => {
  test.use({ reducedMotion: "reduce" });

  test("[TC-212] 동작 줄이기 설정이면 지도 눈 효과가 멈추고 지도·버튼은 그대로 쓸 수 있다 (편지 뷰어는 clock/d-open.spec.ts) @webkit", async ({ page, api }) => {
    await ownerInBrowser(api, "QA동작");
    await page.goto("/map");
    await expect(page.getByRole("heading", { name: "QA동작의 마일맵" })).toBeVisible();
    const anims = await page.evaluate(() => [...document.querySelectorAll('[class*="flake"]')].map((e) => getComputedStyle(e).animationName));
    expect(anims.length).toBeGreaterThan(0);
    expect(anims.filter((n) => n !== "none"), "눈송이 애니메이션이 꺼져야 함").toEqual([]);
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(page.getByRole("dialog", { name: "스토리에 올리기" })).toBeVisible();
  });
});

test.describe("공유 유입·GA 꺼짐", () => {
  test("[TC-218] /?from=story 로 들어온 새 사용자는 랜딩에서 마일맵 만들기를 진행할 수 있다", async ({ page }) => {
    await page.goto("/?from=story");
    const cta = page.getByRole("button", { name: "내 마일맵 만들기" });
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page).toHaveURL(/\/start/);
    await page.getByRole("textbox", { name: "내 이름" }).fill("QA스토리");
    await page.getByRole("button", { name: "다음" }).click();
    await pickRegion(page, "마포", /서울 마포구/);
    await page.getByRole("button", { name: /마일맵 만들기/ }).click();
    await expect(page).toHaveURL(/\/map/);
    await expect(page.getByText(/관리 링크, 꼭 챙기세요/)).toBeVisible();
  });

  test("[TC-217] GA ID 가 없는 빌드(3100)에서는 GA 요청·초기화 오류 없이 랜딩·친구·관리 링크 흐름이 된다", async ({ page, context }) => {
    const errors = collectPageErrors(page);
    const ga: string[] = [];
    context.on("request", (r) => {
      if (/googletagmanager|google-analytics|analytics\.google/.test(r.url())) ga.push(r.url());
    });
    const { map, token } = await newOwner("QA무GA");
    await page.goto("/");
    await expect(page.getByRole("button", { name: "내 마일맵 만들기" })).toBeVisible();
    expect(await page.evaluate(() => typeof (window as { gtag?: unknown }).gtag)).toBe("undefined");
    const body = await startWritingUI(page, map.milemapId, "QA무GA");
    await body.fill("GA 없음 QA");
    await expect(page.getByRole("status").filter({ hasText: "저장됨" })).toBeVisible();
    await context.clearCookies();
    await page.goto(`/m/${token}`);
    await expect(page.getByRole("heading", { name: "QA무GA의 마일맵" })).toBeVisible();
    report("GA 외부 요청 수", ga.length, "건");
    expect(ga, "GA 외부 요청이 없어야 함").toEqual([]);
    expect(errors, "초기화 오류가 없어야 함").toEqual([]);
  });
});
