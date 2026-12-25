import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { resetServerTime, setServerTime } from "../support/infra";
import { closingMilo, expect, passClosingMilo, test } from "../support/ui";
import { AFTER_OPEN, asOwner, COLLECTING, ownerWithSealed, useServerDate } from "../support/e-helpers";
import { adminPost, makePng, uploadFace } from "../support/f-helpers";

/**
 * 12/24 최신화로 추가한 12/25 이후 케이스(clock 프로젝트, 한 줄로).
 * - TC-280 지운 편지는 열리지 않고, 얼굴은 열기 응답에도 와요(backend#92 · #101)
 * - TC-281 편지 모아 보기와 저장(frontend#209)
 */
test.afterEach(async () => {
  await resetServerTime();
});

const next = (page: Page) => page.getByRole("button", { name: /^(다음 편지|다 읽었어요)$/ });

test("[TC-280] 관리자가 지운 편지는 12/25 에 열리지 않고 편지 수에서 빠지며, 남은 편지를 다 읽으면 OPENED. 열기 응답에 얼굴 주소", async () => {
  await setServerTime(COLLECTING);
  const { a, map } = await newOwner("민지", REGION.마포구);
  const face = await newLetter(map.milemapId, { content: "얼굴 편지", region: REGION.해운대구 });
  const key = await uploadFace(face.b, face.letterId, makePng(120, 120));
  expect((await face.b.patch(face.letterId, { characterFaceKey: key })).status).toBe(204);
  expect((await face.b.seal(face.letterId)).status).toBe(200);
  const gone = await newLetter(map.milemapId, { content: "지운 편지", region: REGION.마포구, seal: true });
  expect((await adminPost(`/api/admin/maps/${map.milemapId}/letters/${gone.letterId}/delete`)).status).toBe(200);

  await setServerTime(AFTER_OPEN);
  const m = await a.getMap(map.milemapId);
  expect(m.body).toMatchObject({ status: "READY_TO_OPEN", letterCount: 1 });
  const g = await a.open(gone.letterId);
  expect([g.status, g.body.code], "지운 편지 열기").toEqual([404, "LETTER_NOT_FOUND"]);
  const o = await a.open(face.letterId);
  expect(o.status, o.text).toBe(200);
  expect(o.body.content).toBe("얼굴 편지");
  expect(o.body.characterFaceUrl, "열기 응답의 얼굴").toMatch(/character-face/);
  expect((await a.getMap(map.milemapId)).body.status, "남은 편지를 다 읽음").toBe("OPENED");
});

test("[TC-281] 다 읽기 전엔 모아 보기로 못 들어가고, 다 읽은 뒤 「편지 모아 보고 저장하기」 → 요정을 누르면 펼쳐지고, 사진 한 장 · 전체 파일로 저장", async ({ page }) => {
  test.setTimeout(180_000);
  const { token, map, letters } = await ownerWithSealed([{ content: "모아 보기 첫 편지" }, { content: "모아 보기 <b>둘째</b> 편지", region: REGION.마포구 }]);
  await setServerTime(AFTER_OPEN);
  await useServerDate(page);
  await asOwner(page, token);
  await page.goto("/map/letters");
  await expect(page, "다 읽기 전에는 개봉 화면으로").toHaveURL(/\/map\/open$/);

  await page.getByRole("button", { name: "편지 열기" }).click();
  await expect(page.getByText("모아 보기 첫 편지", { exact: true }).or(page.getByText("모아 보기 <b>둘째</b> 편지", { exact: true }))).toBeVisible();
  await next(page).click();
  await next(page).click(); // 다 읽었어요
  await passClosingMilo(page);
  await closingMilo(page).getByRole("button", { name: "편지 모아 보고 저장하기" }).click();
  await expect(page).toHaveURL(/\/map\/letters$/);
  await expect(page.getByRole("heading", { name: /민지의 2026\s*크리스마스 마일섬/ })).toBeVisible();

  const [n1, n2] = letters.map((l) => l.nickname);
  const card1 = page.getByRole("button", { name: new RegExp(`^${n1}`) });
  const card2 = page.getByRole("button", { name: new RegExp(`^${n2}`) });
  await card1.click();
  await expect(page.getByText(`From. ${n1}`)).toBeVisible();
  await card2.click();
  await expect(page.getByText(`From. ${n2}`)).toBeVisible();
  await expect(page.getByText(`From. ${n1}`), "한 번에 한 통만 펼침").toHaveCount(0);

  const one = page.waitForEvent("download");
  await page.getByRole("button", { name: "이 편지 사진으로 저장" }).click();
  const png = await one;
  expect(png.suggestedFilename()).toBe(`마일로-편지-${n2}.png`);
  expect(readFileSync(await png.path()).readUInt32BE(16), "폭 1080 그림").toBe(1080);

  const saveAll = page.getByRole("button", { name: "편지 2통 모두 파일로 저장" });
  await expect(saveAll).toBeEnabled({ timeout: 40_000 });
  const all = page.waitForEvent("download");
  await saveAll.click();
  const html = readFileSync(await (await all).path(), "utf8");
  expect(html.match(/<details/g), "편지 2통").toHaveLength(2);
  expect(html).toContain("모아 보기 첫 편지");
  expect(html, "편지 속 태그는 글자로만").toContain("모아 보기 &lt;b&gt;둘째&lt;/b&gt; 편지");
  // 그림이 data: base64 로 들어가서 「/m/」 글자 자체는 우연히 나올 수 있어요. 관리 토큰과 관리 링크 주소로 봐요
  expect(html, "관리 토큰은 파일에 없음").not.toContain(token);
  expect(html, "관리 링크 주소는 파일에 없음").not.toMatch(/https?:\/\/[^"'\s]+\/m\//);
  void map;
});
