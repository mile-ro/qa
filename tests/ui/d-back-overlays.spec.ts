import type { Actor } from "../support/api";
import { arriveFromElsewhereFast, disableWebShare } from "../support/d-helpers";
import { expect, instaTitle, shareTitle, test } from "../support/ui";

/**
 * 오버레이(시트 · 크게 보기 · 팝업)에서 브라우저 뒤로 가기. 다른 사이트(about:blank)에서 들어와서,
 * 오버레이가 history 를 쓰지 않으면 뒤로 가기가 사이트 밖으로 나가요.
 */
async function ownerInBrowser(api: Actor, name: string) {
  await api.session();
  const r = await api.createMap(name);
  expect(r.status).toBe(201);
  return r.body as { milemapId: string };
}

async function back(page: import("@playwright/test").Page) {
  await page.goBack({ waitUntil: "commit" }).catch(() => undefined);
  await page.waitForTimeout(1_000);
}

const CAUSE = "오버레이가 history 항목을 만들지 않아(shared/ui/Overlay.tsx BottomSheet · CaptureView.tsx 에 pushState/popstate 없음) 뒤로 가기가 이전 사이트로 나감";

test.describe("오버레이에서 브라우저 뒤로 가기 (추가 케이스)", () => {
  test("[TC-233] 메뉴 시트에서 뒤로 가기: 메뉴만 닫히고 /map 에 남는다 @webkit", async ({ page, api }) => {
    await ownerInBrowser(api, "QA메뉴뒤로");
    await arriveFromElsewhereFast(page, "/map");
    await expect(page.getByRole("heading", { name: "QA메뉴뒤로의 마일섬" })).toBeVisible();
    await page.getByRole("button", { name: "내 마일섬 메뉴" }).click();
    const sheet = page.getByRole("dialog", { name: "내 마일섬 메뉴" });
    await expect(sheet).toBeVisible();
    await back(page);
    expect(page.url(), `/map 에 남아야 함 — ${CAUSE} (MyMapPage.tsx menuOpen)`).toMatch(/localhost:\d+\/map$/);
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("heading", { name: "QA메뉴뒤로의 마일섬" })).toBeVisible();
  });

  test("[TC-234] 편지 받기 화면에서 뒤로 가기: 캡처 → 인스타 안내 → 첫 화면 → 섬 순서로 하나씩 닫힌다 @webkit", async ({ page, api }) => {
    await disableWebShare(page); // 안드로이드 인스타 인앱처럼 파일 공유가 안 되는 브라우저 → 「카드 캡처하기」
    await ownerInBrowser(api, "QA크게뒤로");
    await arriveFromElsewhereFast(page, "/map");
    await page.getByRole("button", { name: "편지 받기" }).click();
    await expect(shareTitle(page)).toBeVisible();
    await page.getByRole("button", { name: "인스타 스토리에 올리기" }).click();
    await page.getByRole("button", { name: "카드 캡처하기" }).click();
    const full = page.getByRole("dialog", { name: "캡처용 스토리 카드" });
    await expect(full).toBeVisible();
    await back(page);
    await expect(full).toBeHidden();
    await expect(instaTitle(page)).toBeVisible();
    await back(page);
    await expect(shareTitle(page)).toBeVisible();
    await back(page);
    await expect(shareTitle(page)).toBeHidden();
    expect(page.url()).toMatch(/localhost:\d+\/map$/);
  });
});
