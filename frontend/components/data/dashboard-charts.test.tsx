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

// 2.0 I-5(7-E, E2-12, SB-ERP-S09-1440-negative 4번): 구간 순매출이 음수일 수 있다. Y축 아래 한계가 0이 아니라 가장 작은 값에 맞는 눈금이고, 0 기준선은 그 위에 한 줄로 남는다.
// 선이 0 기준선 아래로 내려가 그려진다(조용히 잘리지 않는다). jsdom은 크기가 없어 ResponsiveContainer가 그리지 못하므로 같은 크기를 정해 주는 대역으로 바꾼다.
// 눈금 글자는 jsdom이 글자 크기를 재지 못해 그려지지 않으므로, 격자선(눈금마다 한 줄)과 0 기준선, 선의 좌표로 확인한다.
describe("TrendChart with a negative net revenue", () => {
  async function renderFixedSize(buckets: { start: string; end: string; first: number; second: number }[]) {
    vi.resetModules();
    vi.doMock("recharts", async (importOriginal) => {
      const actual = await importOriginal<typeof import("recharts")>();
      const { cloneElement } = await import("react");
      return {
        ...actual,
        ResponsiveContainer: ({ children }: { children: React.ReactElement<{ width?: number; height?: number }> }) => cloneElement(children, { width: 640, height: 232 }),
      };
    });
    const { TrendChart: Chart } = await import("./dashboard-charts");
    const view = render(<Chart trend={{ granularity: "day", buckets }} money narrow={false} summary="요약" />);
    // Recharts의 축 묶음 이름(xAxis, yAxis)은 CSS를 만들지 않는 라이브러리 이름이라 검사에서 뺀다.
    view.container.querySelectorAll(".xAxis, .yAxis").forEach((node) => node.classList.remove("xAxis", "yAxis"));
    const gridYs = Array.from(view.container.querySelectorAll(".recharts-cartesian-grid-horizontal line")).map((node) => Number(node.getAttribute("y1")));
    const zeroY = Number(view.container.querySelector(".recharts-reference-line-line")!.getAttribute("y1"));
    const linePath = view.container.querySelector(".recharts-line .recharts-line-curve")?.getAttribute("d") ?? "";
    const pointYs = Array.from(linePath.matchAll(/[ML]\s*[\d.-]+[ ,]\s*([\d.-]+)/g)).map((match) => Number(match[1]));
    return { view, gridYs, zeroY, pointYs };
  }

  test("the lower limit follows the smallest value: the 0 line is above the bottom gridline, and the lowest point is drawn below the 0 line, inside the chart", async () => {
    const { gridYs, zeroY, pointYs } = await renderFixedSize([
      { start: "2026-12-02", end: "2026-12-02", first: 1_300_000, second: 520_000 },
      { start: "2026-12-03", end: "2026-12-03", first: 400_000, second: 0 },
      { start: "2026-12-04", end: "2026-12-04", first: -420_000, second: 520_000 },
      { start: "2026-12-05", end: "2026-12-05", first: 100_000, second: 90_000 },
    ]);
    // −50만 · 0 · 50만 · 100만 · 150만: five gridlines, the 0 line is the second from the bottom.
    expect(gridYs).toHaveLength(5);
    const bottom = Math.max(...gridYs);
    expect(gridYs).toContain(zeroY);
    expect(zeroY).toBeLessThan(bottom);
    expect(pointYs).toHaveLength(4);
    // A larger y is lower on the screen: the −42만 point lies below the 0 line and above the bottom limit (−50만).
    expect(Math.max(...pointYs)).toBeGreaterThan(zeroY);
    expect(Math.max(...pointYs)).toBeLessThan(bottom);
    // The point of 130만 is above the 0 line.
    expect(Math.min(...pointYs)).toBeLessThan(zeroY);
  });

  test("with no bucket below 0 the 0 line is the bottom gridline, as before", async () => {
    const { gridYs, zeroY } = await renderFixedSize([{ start: "2026-12-02", end: "2026-12-02", first: 2_036_000, second: 0 }]);
    expect(gridYs).toHaveLength(4);
    expect(zeroY).toBe(Math.max(...gridYs));
  });
});
