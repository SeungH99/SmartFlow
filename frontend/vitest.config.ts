import { defineConfig } from "vitest/config";

// 컴포넌트 테스트(components/**), 훅 테스트(lib/**/*.test.tsx), 페이지 테스트(app/**/*.test.tsx)만 Vitest로 돌린다. tests/*.test.mjs는 지금처럼 node --test가 돌린다.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "jsdom",
    include: ["components/**/*.test.tsx", "lib/**/*.test.tsx", "app/**/*.test.tsx"],
    setupFiles: ["./tests/vitest.setup.ts"],
  },
});
