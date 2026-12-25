import { newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { browserSession, lettersOfMap } from "../support/b-helpers";
import { userIdOf } from "../support/a-helpers";
import { expect, hasMineDialog, outfitStep, test } from "../support/ui";

/**
 * 12/24 최신화로 추가한 화면 케이스.
 * - TC-278 이미 보낸 섬에 다시 쓰러 오면 안내(frontend#213, backend#101 의 409 ALREADY_WROTE)
 * - TC-279 내 마일섬이 있는 브라우저에서 편지 쓰기 전에 묻기(frontend#172)
 */

test.describe("한 섬에 한 통 (화면)", () => {
  test("[TC-278] 이미 편지를 보낸 섬에서 「편지 쓰기」 → 「이미 편지를 보냈어요!」, 섬 둘러보기 · 다시 눌러도 같은 안내 · 나도 받아 보기", async ({ page, api }) => {
    const { map } = await newOwner("민지", REGION.마포구);
    await api.session();
    await newLetter(map.milemapId, { actor: api, content: "첫 편지", region: REGION.해운대구, seal: true });
    const notice = page.getByRole("dialog", { name: "이미 편지를 보냈어요" });
    const open = async () => {
      await page.getByRole("button", { name: "편지 쓰기" }).click();
      await expect(notice).toBeVisible({ timeout: 20_000 });
      await expect(notice).toContainText("민지님에게");
      await expect(notice).toContainText("한 섬에는 한 통만 보낼 수 있어요");
      await expect(outfitStep(page), "쓰기 단계는 안 나옴").toHaveCount(0);
    };
    await page.goto(`/c/${map.milemapId}`);
    await open();
    await notice.getByRole("button", { name: "섬 둘러보기" }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}$`));
    await expect(page.getByRole("heading", { name: "민지의 마일섬" })).toBeVisible();
    await open(); // 새로고침 없이 다시 눌러도
    await notice.getByRole("button", { name: "나도 받아 보기" }).click();
    await expect(page).toHaveURL(/\/start/);
    expect(lettersOfMap(map.milemapId), "새 초안이 생기지 않음").toHaveLength(1);
  });
});

test.describe("내 마일섬이 있는 브라우저 (화면)", () => {
  test("[TC-279] 내 마일섬이 있으면 「편지 쓰기」 전에 묻는다: 내 마일섬 보기 → /map, 편지 쓰기 → 같은 세션으로 작성, 나도 받아 보기 → /map", async ({ page, api }) => {
    await api.session();
    expect((await api.createMap("비비", REGION.강남구)).status).toBe(201);
    const me = userIdOf(await browserSession(page));
    const { map } = await newOwner("민지", REGION.마포구);

    await page.goto(`/c/${map.milemapId}`);
    await page.getByRole("button", { name: "편지 쓰기" }).click();
    const ask = hasMineDialog(page);
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("비비님, 이미 마일섬이 있어요!");
    await expect(ask).toContainText("민지님에게 편지를 쓸까요");
    await ask.getByRole("button", { name: "내 마일섬 보기" }).click();
    await expect(page).toHaveURL(/\/map$/);
    await expect(page.getByRole("heading", { name: "비비의 마일섬" })).toBeVisible();

    await page.goto(`/c/${map.milemapId}`);
    await page.getByRole("button", { name: "편지 쓰기" }).click();
    await ask.getByRole("button", { name: "편지 쓰기" }).click();
    await expect(page).toHaveURL(new RegExp(`/c/${map.milemapId}/write$`));
    await expect(outfitStep(page)).toBeVisible();
    await expect.poll(() => lettersOfMap(map.milemapId).map((l) => l.senderId), { message: "보낸 사람은 이 브라우저의 기존 사용자" }).toEqual([me]);
    expect((await api.me()).body.milemapName, "내 마일섬은 그대로").toBe("비비");

    await page.goto(`/c/${map.milemapId}`);
    await page.getByRole("button", { name: "나도 받아 보기" }).click();
    await expect(page, "토스트 없이 내 마일섬으로").toHaveURL(/\/map$/);
  });
});
