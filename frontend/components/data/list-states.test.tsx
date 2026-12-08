import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { ReadError } from "@/lib/query";
import type { Problem } from "@/lib/api";
import { ListEmpty, ListError, ListLoading, ListNoResults, type SkeletonColumn } from "./list-states";

const columns: SkeletonColumn[] = [
  { header: "상품 · SKU", width: 180, subWidth: 96 },
  { header: "판매 가능", width: 56, align: "right" },
  { header: <span className="sr-only">이력</span>, width: 56 },
];

test("loading: the real column heads, 9 rows, bars in the column widths, hidden status sentence", () => {
  const { container } = render(<ListLoading tableLabel="재고 목록" columns={columns} />);
  expect(screen.getByRole("status").textContent).toBe("목록을 불러오는 중입니다");
  expect(screen.getByRole("region", { name: "재고 목록" })).toBeTruthy();
  expect(screen.getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["상품 · SKU", "판매 가능", "이력"]);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(9);
  const bars = container.querySelectorAll<HTMLElement>("tbody tr:first-child [data-slot='skeleton']");
  // product bar, its sub bar, the quantity bar, the history bar
  expect([...bars].map((bar) => bar.style.width)).toEqual(["180px", "96px", "56px", "56px"]);
  // The quantity bar sits at the right edge and the numbers column head is right aligned.
  expect(bars[2].className).toContain("ml-auto");
  expect(screen.getAllByRole("columnheader")[1].className.split(/\s+/)).toContain("num");
  expect(container.querySelector("table")!.getAttribute("aria-busy")).toBe("true");
  // No number or zero is drawn in the cells.
  expect(container.querySelector("tbody")!.textContent).toBe("");
});

test("loading: the pulse is motion-safe only", () => {
  const { container } = render(<ListLoading tableLabel="재고 목록" columns={columns} />);
  const bars = [...container.querySelectorAll("[data-slot='skeleton']")];
  expect(bars.length).toBeGreaterThan(0);
  for (const bar of bars) {
    const pulse = bar.className.split(/\s+/).filter((name) => name.includes("pulse"));
    expect(pulse).toEqual(["motion-safe:animate-pulse"]);
  }
});

test("loading: rows={0} draws the head only (the first 300ms of a first load)", () => {
  const { container } = render(<ListLoading tableLabel="주문 목록" columns={columns} rows={0} />);
  expect(container.querySelectorAll("tbody tr")).toHaveLength(0);
  expect(screen.getAllByRole("columnheader")).toHaveLength(3);
});

test("loading: the sentence can be changed or left out", () => {
  const first = render(<ListLoading tableLabel="재고 목록" columns={columns} label="재고를 불러오는 중입니다" />);
  expect(screen.getByRole("status").textContent).toBe("재고를 불러오는 중입니다");
  first.unmount();
  render(<ListLoading tableLabel="재고 목록" columns={columns} label={false} />);
  expect(screen.queryByRole("status")).toBeNull();
});

test("loading: a footer skeleton by default, none when the real pager stays", () => {
  const withFoot = render(<ListLoading tableLabel="재고 목록" columns={columns} />);
  expect(withFoot.container.querySelectorAll("[aria-hidden='true'] [data-slot='skeleton']").length).toBeGreaterThan(0);
  expect(withFoot.container.querySelector("[data-slot='table-scroll']")!.className).toContain("rounded-b-none");
  withFoot.unmount();
  const noFoot = render(<ListLoading tableLabel="재고 목록" columns={columns} foot={false} />);
  expect(noFoot.container.querySelector("[data-slot='table-scroll']")!.className).not.toContain("rounded-b-none");
});

test("first empty: title and text, left aligned, no button unless given", () => {
  const { container } = render(<ListEmpty title="아직 주문이 없습니다" description="첫 주문은 [주문 초안 작성]으로 만듭니다. 만든 주문은 여기에 표시됩니다." />);
  expect(screen.getByText("아직 주문이 없습니다").className).toContain("text-strong");
  expect(screen.queryByRole("button")).toBeNull();
  const names = container.firstElementChild!.className.split(/\s+/);
  expect(names).toEqual(expect.arrayContaining(["items-start", "py-12", "px-6"]));
  expect(names).not.toContain("text-center");
  expect(names).not.toContain("items-center");
});

test("first empty can carry a secondary action", () => {
  render(<ListEmpty title="상품이 준비되어야 합니다"><button type="button">안내</button></ListEmpty>);
  expect(screen.getByRole("button", { name: "안내" })).toBeTruthy();
});

test("no results: the summary and 필터 초기화", async () => {
  const onReset = vi.fn();
  render(<ListNoResults title="조건에 맞는 주문이 없습니다" summary="상태: 출고 완료 · 9건 중 0건" onReset={onReset} />);
  expect(screen.getByText("상태: 출고 완료 · 9건 중 0건")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "필터 초기화" }));
  expect(onReset).toHaveBeenCalledTimes(1);
});

test("no results at the first filter: no reset button", () => {
  render(<ListNoResults title="아직 주문이 없습니다" summary="영업 담당이 주문을 확정하면 출고할 주문이 여기에 표시됩니다." />);
  expect(screen.queryByRole("button")).toBeNull();
});

const problem: Problem = { code: "STORAGE_BUSY", status: 503, requestId: "req_c3d1f0a8" };

test("error: a danger alert (not an empty state) with the retry button", async () => {
  const onRetry = vi.fn();
  render(<ListError title="주문 목록을 불러오지 못했습니다" description="서버가 응답하지 않았습니다. 조직과 현재 필터(확정)는 그대로입니다." onRetry={onRetry} />);
  const alert = screen.getByRole("alert");
  expect(alert.getAttribute("data-tone")).toBe("danger");
  expect(alert.getAttribute("tabindex")).toBe("-1");
  expect(within(alert).getByText("주문 목록을 불러오지 못했습니다")).toBeTruthy();
  expect(within(alert).getByText(/조직과 현재 필터\(확정\)는 그대로입니다/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

test("error: request ID, the time to the second in Korea time, and the closed 지원 정보", () => {
  render(
    <ListError
      title="주문 목록을 불러오지 못했습니다"
      description="서버가 응답하지 않았습니다."
      error={new ReadError("problem", problem)}
      occurredAt="2026-12-03T05:31:12Z"
      onRetry={() => {}}
    />,
  );
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("요청 ID req_c3d1f0a8");
  expect(alert.textContent).toContain("2026-12-03 14:31:12");
  expect(alert.querySelector("time")!.getAttribute("datetime")).toBe("2026-12-03T14:31:12+09:00");
  const support = alert.querySelector("details")!;
  expect(support.hasAttribute("open")).toBe(false);
  expect(support.textContent).toContain("STORAGE_BUSY \u00b7 503");
});

test("error: with no request ID and no problem there is no meta line", () => {
  render(<ListError title="목록을 불러오지 못했습니다" description="x" error={new ReadError("unavailable")} onRetry={() => {}} />);
  const alert = screen.getByRole("alert");
  expect(alert.textContent).not.toContain("요청 ID");
  expect(alert.querySelector("details")).toBeNull();
});

test("error: while retrying the button is busy and does not fire again", async () => {
  const onRetry = vi.fn();
  render(<ListError title="목록을 불러오지 못했습니다" description="x" onRetry={onRetry} retrying />);
  const button = screen.getByRole("button", { name: "다시 시도" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  await userEvent.click(button);
  expect(onRetry).not.toHaveBeenCalled();
});
