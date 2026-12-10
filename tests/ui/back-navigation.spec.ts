import { arriveFromElsewhere, createMapUI, expect, recordApi, test } from "../support/ui";

test.describe("뒤로 가기 (추가 케이스)", () => {
  test("[TC-229] 만든 직후 C00에서 브라우저 뒤로 가기 @webkit", async ({ page }) => {
    await arriveFromElsewhere(page, "/start");
    await createMapUI(page, "QA뒤로");
    await expect(page).toHaveURL(/\/map\?new=1/);
    await expect(page.getByText(/관리 링크, 꼭 챙기세요/)).toBeVisible();

    await page.goBack();
    // 기대: C00 이 유지되거나 지도에 남고, 만들기 화면(기준 위치)으로 돌아가 멈추지 않는다
    await page.waitForTimeout(1500);
    const onStart = /\/start/.test(page.url());
    const sheetVisible = await page.getByText(/관리 링크, 꼭 챙기세요/).isVisible().catch(() => false);
    const notice = await page.getByText(/관리 링크를 새로 받아/).isVisible().catch(() => false);
    expect.soft(onStart, "뒤로 가기 뒤 /start(만들기 화면)로 돌아감").toBe(false);
    expect(sheetVisible || notice, "관리 링크 시트나 새로 받으라는 안내가 보여야 함").toBe(true);
  });

  test("[TC-230] C00에서 뒤로 간 뒤 만들기 버튼 다시 누르기 @webkit", async ({ page }) => {
    await arriveFromElsewhere(page, "/start");
    await createMapUI(page, "QA재시도");
    await page.goBack();
    await expect(page).toHaveURL(/\/start/);
    const api = recordApi(page);
    await page.getByRole("button", { name: /마일맵 만들기/ }).click();
    // 기대: 버튼이 반응해 새 지도 없이 /map 으로 간다
    await expect(page, "만들기 버튼이 반응하지 않음(요청도 이동도 없음)").toHaveURL(/\/map/, { timeout: 8_000 });
    expect(api.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
  });
});
