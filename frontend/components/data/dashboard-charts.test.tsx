import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import { chartColors, TrendChart } from "./dashboard-charts";

// 그래프 파일에서 CSS 변수 문자열로 남은 색(Recharts가 문자열 prop으로만 받는 자리)은 chartColors 한 곳이다. 그 변수가 tokens.css에서
// 이름이 바뀌거나 사라지면 선이 색 없이 그려지므로 여기서 실패하게 한다. 세 테마 블록(다크, 라이트 두 곳)에 모두 있어야 한다.
const tokens = readFileSync(join(process.cwd(), "app", "tokens.css"), "utf8");
const source = readFileSync(join(process.cwd(), "components", "data", "dashboard-charts.tsx"), "utf8");

describe("chartColors", () => {
  test("모든 변수가 tokens.css의 세 블록에 선언돼 있다", () => {
    for (const value of Object.values(chartColors)) {
      const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
      expect(name, value).toBeTruthy();
      const declared = tokens.match(new RegExp(`^\\s*${name}\\s*:`, "gm")) ?? [];
      expect(declared.length, `${name}은 다크, [data-theme=light], prefers-color-scheme: light에 모두 있다`).toBeGreaterThanOrEqual(3);
    }
  });

  test("그래프 소스에는 chartColors 밖에 var(--...) 색이나 hex가 없다", () => {
    const outside = source.split("\n").filter((line) => !line.trimStart().startsWith("//") && !/^\s+(grid|baseline|cursor): "var\(/.test(line));
    expect(outside.filter((line) => /var\(--|#[0-9a-fA-F]{3,8}\b/.test(line))).toEqual([]);
  });
});

describe("TrendChart", () => {
  test("구간이 없으면 쓰러지지 않고 한 줄만 그린다(390px 눈금 계산도 같다)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const narrow of [false, true]) {
      const { unmount } = render(<TrendChart trend={{ granularity: "day", buckets: [] }} money narrow={narrow} summary="요약" />);
      expect(screen.getByText("표시할 구간이 없습니다.")).toBeTruthy();
      unmount();
    }
    warn.mockRestore();
  });

  test("구간 하나만 있어도 쓰러지지 않는다", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<TrendChart trend={{ granularity: "day", buckets: [{ start: "2026-12-10", end: "2026-12-10", first: 0, second: 0 }] }} money narrow summary="요약" />);
    expect(screen.getByRole("group", { name: "요약" })).toBeTruthy();
    warn.mockRestore();
  });
});
