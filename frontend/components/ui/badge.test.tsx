import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { StatusBadge, isStatus, type Status } from "./badge";

const expected: Record<Status, string> = {
  DRAFT: "초안",
  CONFIRMED: "확정",
  SHIPPED: "출고 완료",
  AVAILABLE: "판매 가능",
  OUT_OF_STOCK: "판매 불가",
};
const values = Object.keys(expected) as Status[];

function renderAll() {
  render(<>{values.map((status) => <StatusBadge key={status} status={status} />)}</>);
  return values.map((status) => document.querySelector<HTMLElement>(`[data-status="${status}"]`)!);
}

test("다섯 값이 각각 정해진 한국어 라벨로 보인다", () => {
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

test("다섯 값이 아니면 배지를 그리지 않는다", () => {
  const { container } = render(<StatusBadge status={"CANCELLED" as Status} />);
  expect(container.innerHTML).toBe("");
  expect(isStatus("CANCELLED")).toBe(false);
  expect(isStatus("toString")).toBe(false);
  expect(isStatus("SHIPPED")).toBe(true);
});

test("모양은 높이 22px, radius-xs이고 알약 모양이 아니다", () => {
  render(<StatusBadge status="CONFIRMED" />);
  const names = screen.getByText("확정").className.split(/\s+/);
  expect(names).toEqual(expect.arrayContaining(["h-5.5", "rounded-xs", "border-info-border", "bg-info-bg", "text-info-text"]));
  expect(names).not.toContain("rounded-full");
});
