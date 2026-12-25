import { statSync } from "node:fs";
import { newLetter, newOwner } from "../support/api";
import { REGION } from "../support/env";
import { fixture, report } from "../support/d-helpers";
import { expect, letterCount, startWritingUI, test } from "../support/ui";

/**
 * 성능 지표(멘토 모니터링 문서 기준). 기준은 잠정이라 숫자를 주석·첨부로 남겨요.
 * 로컬은 Next dev 서버(첫 방문 컴파일 포함)라 운영 빌드보다 느려요. 그래서 한 번 데운 뒤(warm) 값으로 판정하고 첫 값도 같이 남겨요.
 */
test.describe("성능·모니터링 (화면)", () => {
  test("[TC-241] 관리 링크로 들어와 지도와 편지 수가 보이기까지 3초 이내 (편지 5통, 쿠키 없음)", async ({ page, context }) => {
    test.setTimeout(120_000);
    const { map, token, a } = await newOwner("QA관리성능");
    for (let i = 0; i < 5; i++) await newLetter(map.milemapId, { content: `성능 ${i}`, region: REGION.마포구, seal: true });
    const renewToken = async () => (await a.renewLink(map.milemapId)).body.manageUrl.split("/m/")[1] as string;

    const measure = async (t: string) => {
      await context.clearCookies();
      const t0 = Date.now();
      await page.mainFrame().goto(`/m/${t}`, { waitUntil: "commit" });
      await expect(letterCount(page, 5)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("img", { name: /의 마일섬\. 요정 5명/ })).toBeVisible({ timeout: 30_000 });
      return Date.now() - t0;
    };
    const cold = await measure(token);
    // 복구는 같은 토큰으로 몇 번이고 되지만, 실제처럼 새 링크로 한 번 더
    const warm = await measure(await renewToken());
    report("관리 링크 → 지도·편지 수 (첫 방문, dev 컴파일 포함)", cold);
    report("관리 링크 → 지도·편지 수 (warm)", warm);
    // 로컬 next dev 는 운영 빌드보다 몇 배 느려서 3초 판정은 운영 빌드 · 스테이징에서만 해요(QA_PERF_STRICT=1). 로컬은 숫자만 남겨요
    if (process.env.QA_PERF_STRICT === "1") {
      expect(warm, "warm 기준 3초(/m → POST 복구 → /map 이동 → me·마일섬 조회 → 지도 캔버스)").toBeLessThanOrEqual(3_000);
    } else test.info().annotations.push({ type: "성능", description: `개발 서버 warm ${warm}ms. 3초 판정은 운영 빌드에서(QA_PERF_STRICT=1)` });
  });

  test("[TC-243] 랜딩 첫 화면과 「내 마일섬 만들기」가 3초 안에 보인다", async ({ page, context }) => {
    const measure = async () => {
      await context.clearCookies();
      const t0 = Date.now();
      await page.mainFrame().goto("/", { waitUntil: "commit" });
      await expect(page.getByRole("button", { name: "내 마일섬 만들기" })).toBeVisible({ timeout: 30_000 });
      const visible = Date.now() - t0;
      const fcp = await page.evaluate(() => performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint")?.startTime ?? -1);
      return { visible, fcp };
    };
    const cold = await measure();
    const warm = await measure();
    report("랜딩 버튼 표시 (첫 방문)", cold.visible);
    report("랜딩 버튼 표시 (warm)", warm.visible);
    report("랜딩 FCP (warm)", warm.fcp >= 0 ? warm.fcp : "측정 안 됨(브라우저가 paint 항목을 안 줌)");
    expect(warm.visible).toBeLessThanOrEqual(3_000);
  });

  test("[TC-244] 4000×3000 사진을 붙이면 5초 안에 미리보기·저장이 끝나고 올린 파일은 원본보다 작다", async ({ page }) => {
    test.setTimeout(90_000);
    const { map } = await newOwner("QA사진성능");
    const body = await startWritingUI(page, map.milemapId, "QA사진성능");
    await body.fill("사진 성능 QA");
    const original = statSync(fixture("big.jpg")).size;
    let putBytes = -1;
    let putType = "";
    page.on("request", (r) => {
      if (r.method() === "PUT" && /\/letters\/\d+\/photo\//.test(r.url())) {
        putBytes = r.postDataBuffer()?.length ?? -1;
        putType = r.headers()["content-type"] ?? "";
      }
    });
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/api\/letters\/\d+$/.test(r.url()) && (r.request().postData() ?? "").includes("photoKey"), { timeout: 60_000 });
    const t0 = Date.now();
    await page.locator("input[type=file]").setInputFiles(fixture("big.jpg"));
    await expect(page.getByRole("img", { name: "편지에 붙인 사진" })).toBeVisible({ timeout: 60_000 });
    const preview = Date.now() - t0;
    const res = await saved;
    const done = Date.now() - t0;
    expect(res.status()).toBe(204);
    report("사진 미리보기", preview);
    report("사진 저장 완료(줄이기+주소+PUT+PATCH)", done);
    report("원본 크기", original, "B");
    report("올린 크기", putBytes, "B");
    expect(putType).toBe("image/jpeg");
    expect(putBytes).toBeGreaterThan(0);
    expect(putBytes, "올린 파일이 원본보다 작아야 함").toBeLessThan(original);
    expect(done, "5초 안에 저장").toBeLessThanOrEqual(5_000);
  });
});
