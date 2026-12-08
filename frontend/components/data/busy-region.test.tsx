import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BusyRegion } from "./busy-region";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const region = () => document.querySelector<HTMLElement>("[data-slot='busy-region']")!;

function ui(busy: boolean) {
  return (
    <BusyRegion busy={busy} fallback={<p>스켈레톤</p>}>
      <p>이전 행</p>
    </BusyRegion>
  );
}

test("while it is not busy: no aria-busy and the content shows", () => {
  render(ui(false));
  expect(region().hasAttribute("aria-busy")).toBe(false);
  expect(screen.getByText("이전 행")).toBeTruthy();
  expect(screen.queryByText("스켈레톤")).toBeNull();
});

test("a request sets aria-busy at once and keeps the old rows", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  expect(region().getAttribute("aria-busy")).toBe("true");
  expect(screen.getByText("이전 행")).toBeTruthy();
  expect(screen.queryByText("스켈레톤")).toBeNull();
});

test("299ms: no skeleton yet. 300ms: the skeleton replaces the rows", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  wait(299);
  expect(screen.queryByText("스켈레톤")).toBeNull();
  expect(screen.getByText("이전 행")).toBeTruthy();
  wait(1);
  expect(screen.getByText("스켈레톤")).toBeTruthy();
  expect(screen.queryByText("이전 행")).toBeNull();
  expect(region().getAttribute("aria-busy")).toBe("true");
});

test("aria-busy stays for the whole request, also while a cached list is shown and also after the skeleton", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  for (const ms of [0, 100, 199, 1, 1000]) {
    wait(ms);
    expect(region().getAttribute("aria-busy")).toBe("true");
  }
});

test("when the request ends the rows are back and aria-busy is gone in the same render", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  wait(500);
  expect(screen.getByText("스켈레톤")).toBeTruthy();
  rerender(ui(false));
  expect(region().hasAttribute("aria-busy")).toBe(false);
  expect(screen.getByText("이전 행")).toBeTruthy();
  expect(screen.queryByText("스켈레톤")).toBeNull();
});

test("a request that ends within 300ms never shows the skeleton", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  wait(250);
  rerender(ui(false));
  wait(1000);
  expect(screen.queryByText("스켈레톤")).toBeNull();
});

test("the next request counts 300ms again", () => {
  const { rerender } = render(ui(false));
  rerender(ui(true));
  wait(250);
  rerender(ui(false));
  rerender(ui(true));
  wait(299);
  expect(screen.queryByText("스켈레톤")).toBeNull();
  wait(1);
  expect(screen.getByText("스켈레톤")).toBeTruthy();
});

test("busy on the first render counts from there", () => {
  render(ui(true));
  expect(region().getAttribute("aria-busy")).toBe("true");
  wait(299);
  expect(screen.queryByText("스켈레톤")).toBeNull();
  wait(1);
  expect(screen.getByText("스켈레톤")).toBeTruthy();
});

test("other props pass to the region", () => {
  render(<BusyRegion busy={false} fallback={null} id="list" className="p-4">내용</BusyRegion>);
  expect(region().id).toBe("list");
});
