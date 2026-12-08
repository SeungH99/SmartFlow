import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { pageItems, Pagination, tableAboveFooter } from "./pagination";

const dots = null;

function setup(page: number, count = 1284, pageSize = 50, unit = "개") {
  const onPageChange = vi.fn();
  const view = render(<Pagination page={page} count={count} pageSize={pageSize} unit={unit} onPageChange={onPageChange} />);
  return { ...view, onPageChange };
}

test("the range text and total, with the unit", () => {
  setup(1);
  expect(screen.getByText("1\u201350 / 1,284개")).toBeTruthy();
});

test("orders use 건; the last page range is cut at the total", () => {
  setup(26, 1284, 50, "건");
  expect(screen.getByText("1,251\u20131,284 / 1,284건")).toBeTruthy();
});

test("button names follow the sheets: 이전 페이지, 다음 페이지, the numbers, in a nav named 페이지", () => {
  setup(1);
  const nav = screen.getByRole("navigation", { name: "페이지" });
  expect(nav).toBeTruthy();
  expect(screen.getByRole("button", { name: "이전 페이지" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "다음 페이지" })).toBeTruthy();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["이전", "1", "2", "3", "26", "다음"]);
});

test("the current page has aria-current=page", () => {
  setup(2);
  const current = screen.getAllByRole("button").filter((button) => button.getAttribute("aria-current") === "page");
  expect(current.map((button) => button.textContent)).toEqual(["2"]);
  expect(current[0].className).toContain("aria-[current=page]:bg-surface-3");
});

test("clicking a number or 다음 or 이전 asks for that page", async () => {
  const { onPageChange } = setup(5);
  await userEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
  expect(onPageChange).toHaveBeenLastCalledWith(6);
  await userEvent.click(screen.getByRole("button", { name: "이전 페이지" }));
  expect(onPageChange).toHaveBeenLastCalledWith(4);
  await userEvent.click(screen.getByRole("button", { name: "26" }));
  expect(onPageChange).toHaveBeenLastCalledWith(26);
  expect(onPageChange).toHaveBeenCalledTimes(3);
});

test("clicking the current page does nothing", async () => {
  const { onPageChange } = setup(5);
  const current = screen.getAllByRole("button").find((button) => button.getAttribute("aria-current") === "page")!;
  await userEvent.click(current);
  expect(onPageChange).not.toHaveBeenCalled();
});

test("at the first page 이전 is aria-disabled and does nothing; it is not the disabled attribute, so a focused button keeps the focus", async () => {
  const { onPageChange } = setup(1);
  const previous = screen.getByRole("button", { name: "이전 페이지" });
  expect(previous.getAttribute("aria-disabled")).toBe("true");
  expect(previous.hasAttribute("disabled")).toBe(false);
  previous.focus();
  expect(document.activeElement).toBe(previous);
  await userEvent.click(previous);
  expect(onPageChange).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "다음 페이지" }).hasAttribute("aria-disabled")).toBe(false);
});

test("at the last page 다음 is aria-disabled and does nothing", async () => {
  const { onPageChange } = setup(26);
  const next = screen.getByRole("button", { name: "다음 페이지" });
  expect(next.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(next);
  expect(onPageChange).not.toHaveBeenCalled();
});

test("a single page: both ends are disabled and 1 is current", () => {
  setup(1, 3, 50, "건");
  expect(screen.getByText("1\u20133 / 3건")).toBeTruthy();
  expect(screen.getByRole("button", { name: "이전 페이지" }).getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("button", { name: "다음 페이지" }).getAttribute("aria-disabled")).toBe("true");
});

test("the 390px form is the position text, and the numbers are hidden below 768px", () => {
  setup(3);
  expect(screen.getByText("3 / 26").className).toContain("md:hidden");
  const numbers = screen.getAllByRole("button").filter((button) => /^\d+$/.test(button.textContent ?? ""));
  for (const button of numbers) expect(button.className.split(/\s+/)).toContain("max-md:hidden");
  // 이전 and 다음 stay at 390px, 44px high.
  expect(screen.getByRole("button", { name: "이전 페이지" }).className).toContain("max-md:min-h-11");
});

test("no rows: no pager", () => {
  const { container } = setup(1, 0);
  expect(container.innerHTML).toBe("");
});

test("it stays a footer of the table: the table above drops its bottom corners", () => {
  const { container } = setup(1);
  expect(container.firstElementChild!.className).toContain("rounded-b-md");
  expect(tableAboveFooter).toBe("rounded-b-none border-b-0");
});

test("page items: all pages up to seven", () => {
  expect(pageItems(1, 1)).toEqual([1]);
  expect(pageItems(2, 3)).toEqual([1, 2, 3]);
  expect(pageItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

test("page items: the sheet's page 1 of 26 is 1 2 3 ... 26", () => {
  expect(pageItems(1, 26)).toEqual([1, 2, 3, dots, 26]);
  expect(pageItems(2, 26)).toEqual([1, 2, 3, dots, 26]);
  expect(pageItems(3, 26)).toEqual([1, 2, 3, 4, dots, 26]);
});

test("page items: in the middle and at the end", () => {
  expect(pageItems(13, 26)).toEqual([1, dots, 12, 13, 14, dots, 26]);
  expect(pageItems(24, 26)).toEqual([1, dots, 23, 24, 25, 26]);
  expect(pageItems(26, 26)).toEqual([1, dots, 24, 25, 26]);
  expect(pageItems(25, 26)).toEqual([1, dots, 24, 25, 26]);
});

test("page items: a gap that hides exactly one page shows it", () => {
  expect(pageItems(5, 9)).toEqual([1, dots, 4, 5, 6, dots, 9]);
  expect(pageItems(4, 9)).toEqual([1, 2, 3, 4, 5, dots, 9]);
  expect(pageItems(6, 9)).toEqual([1, dots, 5, 6, 7, 8, 9]);
});

test("page items never repeat or leave the range", () => {
  for (let last = 1; last <= 40; last += 1) {
    for (let current = 1; current <= last; current += 1) {
      const items = pageItems(current, last);
      const pages = items.filter((item): item is number => typeof item === "number");
      expect(pages).toEqual([...new Set(pages)].sort((a, b) => a - b));
      expect(pages.includes(1) && pages.includes(last) && pages.includes(current)).toBe(true);
      expect(pages.every((page) => page >= 1 && page <= last)).toBe(true);
      expect(items[0]).toBe(1);
      expect(items[items.length - 1]).toBe(last);
    }
  }
});

test("a page past the last one is shown as the last page, and a press of it still reaches the screen", async () => {
  const user = userEvent.setup();
  const { onPageChange } = setup(30);
  expect(screen.getByText("1,251–1,284 / 1,284개")).toBeTruthy();
  const current = screen.getAllByRole("button").filter((button) => button.getAttribute("aria-current") === "page");
  expect(current.map((button) => button.textContent)).toEqual(["26"]);
  expect(screen.getByText("26 / 26")).toBeTruthy();
  expect(screen.getByRole("button", { name: "다음 페이지" }).getAttribute("aria-disabled")).toBe("true");
  await user.click(screen.getByRole("button", { name: "이전 페이지" }));
  expect(onPageChange).toHaveBeenLastCalledWith(25);
  await user.click(current[0]);
  expect(onPageChange).toHaveBeenLastCalledWith(26);
});
