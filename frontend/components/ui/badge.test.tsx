import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { StatusBadge, isStatus, type Status } from "./badge";

const expected: Record<Status, string> = {
  DRAFT: "초안",
  CONFIRMED: "확정",
  SHIPPED: "출고 완료",
  CANCELLED: "취소됨",
  AVAILABLE: "판매 가능",
  OUT_OF_STOCK: "판매 불가",
};
const values = Object.keys(expected) as Status[];

function renderAll() {
  render(<>{values.map((status) => <StatusBadge key={status} status={status} />)}</>);
  return values.map((status) => document.querySelector<HTMLElement>(`[data-status="${status}"]`)!);
}

test("여섯 값이 각각 정해진 한국어 라벨로 보인다", () => {
  const badges = renderAll();
  expect(badges.map((badge) => badge.textContent)).toEqual(values.map((status) => expected[status]));
});

test("색이 없어도 구분되도록 값마다 글리프 모양이 다르다", () => {
  const glyphs = renderAll().map((badge) => badge.querySelector("svg")!.getAttribute("data-glyph"));
  expect(glyphs.every(Boolean)).toBe(true);
  expect(new Set(glyphs).size).toBe(values.length);
});

test("글리프는 12px이고 장식이다", () => {
  for (const badge of renderAll()) {
    const svg = badge.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("12");
    expect(svg.getAttribute("height")).toBe("12");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
  }
});

test("영어 API 값은 배지 글자에 넣지 않는다", () => {
  for (const badge of renderAll()) expect(badge.textContent).not.toMatch(/[A-Z_]{4,}/);
});

test("여섯 값이 아니면 배지를 그리지 않는다", () => {
  const { container } = render(<StatusBadge status={"ARCHIVED" as Status} />);
  expect(container.innerHTML).toBe("");
  expect(isStatus("ARCHIVED")).toBe(false);
  expect(isStatus("CANCELLED")).toBe(true);
  expect(isStatus("toString")).toBe(false);
  expect(isStatus("SHIPPED")).toBe(true);
});

test("모양은 높이 24px, radius-xs, label 13/18/500이고 알약 모양이 아니다", () => {
  render(<StatusBadge status="CONFIRMED" />);
  const names = screen.getByText("확정").className.split(/\s+/);
  expect(names).toEqual(expect.arrayContaining([
    "h-6", "px-2", "border", "rounded-xs", "text-label", "border-info-border", "bg-info-bg", "text-info-text",
  ]));
  // 알약(radius-btn, radius-full)은 누를 수 있는 것에만 쓴다. 배지는 누를 수 없다.
  expect(names).not.toContain("rounded-full");
  expect(names).not.toContain("rounded-btn");
});

test("값마다 상태색의 면, 글자, 테두리를 쓰고 초안은 중립이다", () => {
  const tones = Object.fromEntries(renderAll().map((badge) => [badge.dataset.status, badge.className.split(/\s+/)]));
  expect(tones.DRAFT).toEqual(expect.arrayContaining(["bg-surface-2", "text-muted", "border-panel"]));
  expect(tones.CONFIRMED).toEqual(expect.arrayContaining(["bg-info-bg", "text-info-text", "border-info-border"]));
  expect(tones.SHIPPED).toEqual(expect.arrayContaining(["bg-success-bg", "text-success-text", "border-success-border"]));
  expect(tones.AVAILABLE).toEqual(expect.arrayContaining(["bg-success-bg", "text-success-text", "border-success-border"]));
  expect(tones.OUT_OF_STOCK).toEqual(expect.arrayContaining(["bg-warning-bg", "text-warning-text", "border-warning-border"]));
});

test("취소됨은 초안과 같은 중립 색이고 원 안의 ×로 구분한다(danger 색을 쓰지 않는다)", () => {
  render(<><StatusBadge status="DRAFT" /><StatusBadge status="CANCELLED" /></>);
  const draft = document.querySelector<HTMLElement>('[data-status="DRAFT"]')!;
  const cancelled = document.querySelector<HTMLElement>('[data-status="CANCELLED"]')!;
  for (const name of ["border-panel", "bg-surface-2", "text-muted"]) expect(cancelled.className).toContain(name);
  expect(cancelled.className).not.toMatch(/danger/);
  expect(cancelled.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-x");
  expect(draft.querySelector("svg")!.getAttribute("data-glyph")).toBe("dashed-circle");
});
