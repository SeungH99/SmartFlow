import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Pagination, tableAboveFooter } from "./pagination";

const previous = "eyJsIjoicHJvZHVjdHMiLCJkIjoicCJ9";
const next = "eyJsIjoicHJvZHVjdHMiLCJkIjoibiJ9";

function setup({ count = 1284, previousCursor = previous, nextCursor = next, unit = "개" }: { count?: number; previousCursor?: string | null; nextCursor?: string | null; unit?: string } = {}) {
  const onCursorChange = vi.fn();
  const view = render(
    <Pagination count={count} previousCursor={previousCursor} nextCursor={nextCursor} unit={unit} onCursorChange={onCursorChange} />,
  );
  return { ...view, onCursorChange };
}

test("the total with the number formatting and the unit, with no range text", () => {
  setup();
  expect(screen.getByText("총 1,284개")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/1–50|–/);
});

test("orders use 건", () => {
  setup({ unit: "건" });
  expect(screen.getByText("총 1,284건")).toBeTruthy();
});

test("only 이전 and 다음, in a nav named 페이지: no page numbers", () => {
  setup();
  expect(screen.getByRole("navigation", { name: "페이지" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "이전 페이지" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "다음 페이지" })).toBeTruthy();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["이전", "다음"]);
  expect(document.querySelector("[aria-current]")).toBeNull();
});

test("a press passes the cursor on exactly as it was received", async () => {
  // Characters a base64url cursor can carry; nothing may be decoded, re-encoded or lowercased on the way.
  const { onCursorChange } = setup({ previousCursor: "Ab-_9", nextCursor: "Zy_-0" });
  await userEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
  expect(onCursorChange).toHaveBeenLastCalledWith("Zy_-0");
  await userEvent.click(screen.getByRole("button", { name: "이전 페이지" }));
  expect(onCursorChange).toHaveBeenLastCalledWith("Ab-_9");
  expect(onCursorChange).toHaveBeenCalledTimes(2);
});

test("on the first page (no previous cursor) 이전 is aria-disabled and does nothing; it is not the disabled attribute, so a focused button keeps the focus", async () => {
  const { onCursorChange } = setup({ previousCursor: null });
  const button = screen.getByRole("button", { name: "이전 페이지" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
  button.focus();
  expect(document.activeElement).toBe(button);
  await userEvent.click(button);
  expect(onCursorChange).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "다음 페이지" }).hasAttribute("aria-disabled")).toBe(false);
});

test("at the end (no next cursor) 다음 is aria-disabled and does nothing", async () => {
  const { onCursorChange } = setup({ nextCursor: null });
  const button = screen.getByRole("button", { name: "다음 페이지" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(button);
  expect(onCursorChange).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "이전 페이지" }).hasAttribute("aria-disabled")).toBe(false);
});

test("a single page: both buttons are disabled", () => {
  setup({ count: 3, previousCursor: null, nextCursor: null, unit: "건" });
  expect(screen.getByText("총 3건")).toBeTruthy();
  expect(screen.getByRole("button", { name: "이전 페이지" }).getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("button", { name: "다음 페이지" }).getAttribute("aria-disabled")).toBe("true");
});

test("the 390px form is the same: both buttons stay and are 44px", () => {
  setup();
  for (const name of ["이전 페이지", "다음 페이지"]) {
    const classes = screen.getByRole("button", { name }).className.split(/\s+/);
    expect(classes).not.toContain("max-md:hidden");
    expect(classes).toContain("max-md:min-w-11");
    expect(classes).toContain("max-md:min-h-11");
  }
});

test("no rows: no pager", () => {
  const { container } = setup({ count: 0, previousCursor: null, nextCursor: null });
  expect(container.innerHTML).toBe("");
});

test("it stays a footer of the table: the table above drops its bottom corners", () => {
  const { container } = setup();
  expect(container.firstElementChild!.className).toContain("rounded-b-md");
  expect(tableAboveFooter).toBe("rounded-b-none border-b-0");
});
