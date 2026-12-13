import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { StatusBadge, isStatus, type Status } from "./badge";

const expected: Record<Exclude<Status, "ACTIVE" | "INACTIVE" | "DEACTIVATED">, string> = {
  DRAFT: "초안",
  CONFIRMED: "확정",
  PARTIALLY_SHIPPED: "일부 출고",
  SHIPPED: "출고 완료",
  CLOSED: "종결",
  CANCELLED: "취소됨",
  ORDERED: "발주됨",
  PENDING_APPROVAL: "승인 대기",
  REJECTED: "반려",
  RECEIVED: "입고 완료",
  AVAILABLE: "판매 가능",
  OUT_OF_STOCK: "판매 불가",
};
const values = Object.keys(expected) as (keyof typeof expected)[];

// 상품 화면의 두 값은 주문 상태와 한 목록에 나오지 않아 글리프를 나눠 쓴다(출고 완료, 판매 불가와 같은 모양).
test("상품의 사용과 사용 안 함은 한국어 라벨과 글리프를 가진다", () => {
  render(<><StatusBadge status="ACTIVE" /><StatusBadge status="INACTIVE" /></>);
  const active = document.querySelector<HTMLElement>('[data-status="ACTIVE"]')!;
  const inactive = document.querySelector<HTMLElement>('[data-status="INACTIVE"]')!;
  expect([active.textContent, inactive.textContent]).toEqual(["사용", "사용 안 함"]);
  expect(active.className).toContain("bg-success-bg");
  for (const name of ["border-panel", "bg-surface-2", "text-muted"]) expect(inactive.className).toContain(name);
  expect(active.querySelector("svg")!.getAttribute("data-glyph")).toBe("filled-circle-check");
  expect(inactive.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-minus");
  expect(isStatus("INACTIVE")).toBe(true);
});

test("구성원의 비활성은 사용 안 함과 같은 글리프의 중립 배지다", () => {
  render(<StatusBadge status="DEACTIVATED" />);
  const badge = document.querySelector<HTMLElement>('[data-status="DEACTIVATED"]')!;
  expect(badge.textContent).toBe("비활성");
  for (const name of ["border-panel", "bg-surface-2", "text-muted"]) expect(badge.className).toContain(name);
  expect(badge.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-minus");
});

function renderAll() {
  render(<>{values.map((status) => <StatusBadge key={status} status={status} />)}</>);
  return values.map((status) => document.querySelector<HTMLElement>(`[data-status="${status}"]`)!);
}

test("여덟 값이 각각 정해진 한국어 라벨로 보인다", () => {
  const badges = renderAll();
  expect(badges.map((badge) => badge.textContent)).toEqual(values.map((status) => expected[status]));
});

test("색이 없어도 구분되도록 한 목록에 나오는 값끼리는 글리프 모양이 다르다", () => {
  const glyphOf = Object.fromEntries(renderAll().map((badge) => [badge.dataset.status, badge.querySelector("svg")!.getAttribute("data-glyph")]));
  expect(Object.values(glyphOf).every(Boolean)).toBe(true);
  // 주문 상태 여섯은 한 목록(주문 목록의 필터와 열)에 나온다. 일부 출고는 원 + 가로선, 종결은 체크로 기존 모양을 다시 쓴다(2.0 I-4, 새 글리프 없음).
  const orderStatuses = ["DRAFT", "CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"];
  expect(new Set(orderStatuses.map((status) => glyphOf[status])).size).toBe(orderStatuses.length);
  expect(glyphOf.AVAILABLE).not.toBe(glyphOf.OUT_OF_STOCK);
});

test("일부 출고는 확정과 같은 info 색에 원 + 가로선, 종결은 중립 색에 체크다(새 색과 새 글리프가 없다)", () => {
  render(<><StatusBadge status="PARTIALLY_SHIPPED" /><StatusBadge status="CLOSED" /></>);
  const partial = document.querySelector<HTMLElement>('[data-status="PARTIALLY_SHIPPED"]')!;
  const closed = document.querySelector<HTMLElement>('[data-status="CLOSED"]')!;
  for (const name of ["border-info-border", "bg-info-bg", "text-info-text"]) expect(partial.className).toContain(name);
  for (const name of ["border-panel", "bg-surface-2", "text-muted"]) expect(closed.className).toContain(name);
  expect(partial.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-minus");
  expect(closed.querySelector("svg")!.getAttribute("data-glyph")).toBe("check");
  expect([partial.textContent, closed.textContent]).toEqual(["일부 출고", "종결"]);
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

test("정해진 값이 아니면 배지를 그리지 않는다", () => {
  const { container } = render(<StatusBadge status={"ARCHIVED" as Status} />);
  expect(container.innerHTML).toBe("");
  expect(isStatus("ARCHIVED")).toBe(false);
  expect(isStatus("CANCELLED")).toBe(true);
  expect(isStatus("toString")).toBe(false);
  expect(isStatus("SHIPPED")).toBe(true);
  expect(isStatus("PARTIALLY_SHIPPED")).toBe(true);
  expect(isStatus("CLOSED")).toBe(true);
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

// 2.0 I-8(SB 상태 배지 값): 승인 대기는 warning 색에 원 + 가로선, 반려는 danger 색에 원 + ×다(새 색, 새 글리프 없음). 반려와 취소됨은 같은 글리프이고 색으로 갈린다.
test("승인 대기는 warning 색의 원 + 가로선이고 반려는 danger 색의 원 + ×다", () => {
  render(<><StatusBadge status="PENDING_APPROVAL" /><StatusBadge status="REJECTED" /></>);
  const pending = document.querySelector<HTMLElement>('[data-status="PENDING_APPROVAL"]')!;
  const rejected = document.querySelector<HTMLElement>('[data-status="REJECTED"]')!;
  for (const name of ["bg-warning-bg", "text-warning-text", "border-warning-border"]) expect(pending.className).toContain(name);
  for (const name of ["bg-danger-bg", "text-danger-text", "border-danger-border"]) expect(rejected.className).toContain(name);
  expect(pending.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-minus");
  expect(rejected.querySelector("svg")!.getAttribute("data-glyph")).toBe("circle-x");
});
