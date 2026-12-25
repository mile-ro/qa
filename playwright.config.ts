import { defineConfig, devices } from "@playwright/test";

/**
 * 마일로 QA 자동화. 진짜 백엔드(로컬 Docker) + 가짜 S3 · KMS + 프론트 dev 서버에 붙여서 돌려요.
 *   스택 띄우기: bash stack/start.sh   (끄기: bash stack/stop.sh)
 *   전체 실행:   bash run.sh            (api·ui 병렬 → clock 순서대로 → 결과 CSV)
 * 실패한 테스트는 영상(video) · 트레이스 · 스크린샷을 results/artifacts 에 남겨요.
 */
export const WEB = "http://localhost:3100";

const mobile = { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, locale: "ko-KR", timezoneId: "Asia/Seoul" };

// 3D 섬을 CPU 로 그리면 컴퓨터가 버벅여 시간 초과가 나요. 그래픽 카드로 그리게 해요(윈도우)
const gpu = { launchOptions: { args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu"] } };

export default defineConfig({
  outputDir: "results/artifacts",
  fullyParallel: true,
  workers: Number(process.env.WORKERS ?? 4),
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    ["json", { outputFile: process.env.PW_JSON ?? "results/run.json" }],
    ["html", { outputFolder: process.env.PW_HTML ?? "results/html", open: "never" }],
  ],
  use: {
    baseURL: WEB,
    ...mobile,
    video: "retain-on-failure",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 15_000,
  },
  projects: [
    // 서버 계약(API) 테스트. 브라우저 없이 요청만 보내요
    { name: "api", testDir: "tests/api" },
    // 화면 테스트(안드로이드 크롬 크기)
    { name: "ui", testDir: "tests/ui", use: gpu },
    // 아이폰 사파리 엔진. @webkit 태그만
    { name: "ui-webkit", testDir: "tests/ui", grep: /@webkit/, use: { ...devices["iPhone 14"], locale: "ko-KR", timezoneId: "Asia/Seoul" } },
    // 서버 시각을 옮기는 테스트. 서버 시계가 하나라 run.sh 에서 따로 --workers=1 로 돌려요
    { name: "clock", testDir: "tests/clock", use: gpu },
  ],
});
