import { defineConfig, devices } from "@playwright/test";
import { baseURL } from "./tests/e2e/helpers/env";

// 브라우저 E2E 설정. 실행 중인 Compose 스택(게이트웨이 http://127.0.0.1:3000)에 붙는다.
// 스택은 직접 띄운다: docker compose up --build --detach --wait, 그다음 seed_demo.
// 주소는 E2E_BASE_URL로 바꾼다. Chromium만 쓴다.
const inCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./tests/e2e",
  // 테스트가 같은 조직(새봄유통)의 재고를 바꾸므로 한 번에 하나씩, 파일과 테스트 순서에 기대지 않게 쓴다.
  fullyParallel: false,
  workers: 1,
  // 재시도는 불안정한 테스트를 가리므로 쓰지 않는다.
  retries: 0,
  forbidOnly: inCI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // 목록은 터미널에, HTML 리포트는 playwright-report/에 남긴다(CI는 실패하면 아티팩트로 올린다).
  reporter: [["list"], ["html", { open: "never" }]],
  outputDir: "test-results",
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL,
    // 실패했을 때만 트레이스와 스크린샷을 남긴다. CI는 이것을 리포트 아티팩트로 올린다.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    // Windows에서 애니메이션 효과를 끈 PC와 CI가 같은 조건(0ms 모션)이 되도록 고정한다.
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
});
