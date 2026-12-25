import { arriveFromElsewhere, createMapUI, expect, KAKAO_TO_ME, miloTour, recordApi, test, toKeyCard } from "../support/ui";

test.describe("뒤로 가기 (추가 케이스)", () => {
  test("[TC-229] 만든 직후 마일로 안내에서 브라우저 뒤로 가기: 앞 안내로 돌아가고 만들기 화면으로 안 나간다 @webkit", async ({ page }) => {
    await arriveFromElsewhere(page, "/start");
    await createMapUI(page, "QA뒤로");
    await expect(page).toHaveURL(/\/map\?new=1/);
    await toKeyCard(page);
    await page.goBack();
    await expect(miloTour(page)).toHaveAttribute("data-step", "milestone");
    expect(page.url()).toMatch(/\/map/);
    for (const step of ["countdown", "elves", "island", "island"]) { // 첫 안내에서도 한 번 더
      await page.waitForTimeout(400); // 뒤로 가기를 다시 막는 시간
      await page.goBack();
      await expect(miloTour(page)).toHaveAttribute("data-step", step);
    }
    await page.waitForTimeout(400);
    await expect(miloTour(page), "첫 안내에서 뒤로 가도 안내가 남음").toHaveAttribute("data-step", "island");
    expect(page.url(), "만들기 화면으로 나가지 않음").toMatch(/\/map/);
    await toKeyCard(page); // 관리 링크를 잃지 않음
    await expect(miloTour(page).getByRole("button", { name: KAKAO_TO_ME }), "열쇠 카드가 그대로 남아 저장할 수 있음").toBeEnabled();
  });

  test("[TC-230] 마일섬을 만든 뒤 /start 로 다시 들어가면 새로 만들지 않고 /map @webkit", async ({ page }) => {
    await createMapUI(page, "QA재시도");
    await expect(miloTour(page)).toBeVisible();
    const api = recordApi(page);
    await page.goto("/start");
    await expect(page).toHaveURL(/\/map/);
    await expect(page.getByRole("heading", { name: "QA재시도의 마일섬" })).toBeVisible();
    expect(api.filter((r) => r.method === "POST" && r.url.endsWith("/api/milemaps"))).toHaveLength(0);
  });
});
