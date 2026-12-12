import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { FilterBar } from "./filter-bar";

const options = [
  { value: "ALL", label: "전체" },
  { value: "AVAILABLE", label: "판매 가능" },
  { value: "OUT_OF_STOCK", label: "판매 불가" },
];

function setup(overrides: Partial<Parameters<typeof FilterBar>[0]> = {}) {
  const onSubmit = vi.fn();
  const onChange = vi.fn();
  const view = render(
    <FilterBar
      search={{ label: "SKU 검색", placeholder: "예: TWL-4080", help: "SKU 앞부분", value: "", onSubmit }}
      segment={{ label: "재고 상태", options, value: "ALL", onChange }}
      status="1,284개 SKU · 12-03 14:20 기준"
      {...overrides}
    />,
  );
  return { ...view, onSubmit, onChange };
}

test("order: search, segment, then the status line on the right", () => {
  const { container } = setup();
  const bar = container.querySelector("[data-slot='filter-bar']")!;
  const order = [...bar.children].map((child) => child.tagName + ":" + (child.getAttribute("role") ?? ""));
  expect(order).toEqual(["FORM:search", "DIV:", "P:status"]);
  expect(screen.getByRole("status").textContent).toBe("1,284개 SKU · 12-03 14:20 기준");
  expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
});

test("the search field has its label, the hint inside the label, a placeholder and the / shortcut", () => {
  setup();
  const input = screen.getByRole("textbox", { name: /SKU 검색/ });
  expect(input.getAttribute("placeholder")).toBe("예: TWL-4080");
  expect(input.getAttribute("aria-keyshortcuts")).toBe("/");
  expect(screen.getByLabelText(/SKU 앞부분/)).toBe(input);
});

test("typing does not search; Enter submits the trimmed text once", async () => {
  const { onSubmit } = setup();
  const input = screen.getByRole("textbox");
  await userEvent.type(input, "  twl-40 ");
  expect(onSubmit).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith("twl-40");
});

test("the 검색 button submits the trimmed text the same way as Enter (Decisions 138)", async () => {
  const { onSubmit } = setup();
  await userEvent.type(screen.getByRole("textbox"), "  TWL ");
  expect(onSubmit).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "검색" }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith("TWL");
});

test("clearing the text and pressing Enter submits an empty search", async () => {
  const onSubmit = vi.fn();
  render(<FilterBar search={{ label: "SKU 검색", value: "twl", onSubmit }} />);
  await userEvent.clear(screen.getByRole("textbox"));
  await userEvent.keyboard("{Enter}");
  expect(onSubmit).toHaveBeenCalledWith("");
});

test("the text follows the address when the committed value changes (back button, reset)", async () => {
  const onSubmit = vi.fn();
  const { rerender } = render(<FilterBar search={{ label: "SKU 검색", value: "twl", onSubmit }} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  expect(input.value).toBe("twl");
  await userEvent.type(input, "x");
  expect(input.value).toBe("twlx");
  rerender(<FilterBar search={{ label: "SKU 검색", value: "", onSubmit }} />);
  expect(input.value).toBe("");
  // The same committed value again does not wipe what the person is typing.
  await userEvent.type(input, "ab");
  rerender(<FilterBar search={{ label: "SKU 검색", value: "", onSubmit }} />);
  expect(input.value).toBe("ab");
});

test("the segment is a single-select group named by its label; the pressed one is checked", () => {
  setup();
  expect(screen.getByRole("radiogroup", { name: "재고 상태" })).toBeTruthy();
  const items = ["전체", "판매 가능", "판매 불가"].map((name) => screen.getByRole("radio", { name }));
  expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
});

test("choosing another segment calls onChange; pressing the pressed one does nothing", async () => {
  const { onChange } = setup();
  const items = screen.getAllByRole("radio");
  await userEvent.click(items[0]);
  expect(onChange).not.toHaveBeenCalled();
  await userEvent.click(items[1]);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith("AVAILABLE");
});

test("the segment is one Tab stop and arrows move between the choices", async () => {
  const { onChange } = setup();
  // The search field, the 검색 button, then the segment.
  await userEvent.tab();
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "검색" }));
  await userEvent.tab();
  const items = screen.getAllByRole("radio");
  expect(document.activeElement).toBe(items[0]);
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(items[1]);
  await userEvent.keyboard(" ");
  expect(onChange).toHaveBeenCalledWith("AVAILABLE");
});

test("the / key moves the focus to the search field, except while typing in a field", async () => {
  setup();
  const input = screen.getByRole("textbox");
  expect(document.activeElement).not.toBe(input);
  await userEvent.keyboard("/");
  expect(document.activeElement).toBe(input);
  // The slash is not typed into the field by the shortcut.
  expect((input as HTMLInputElement).value).toBe("");
  // While the field has the focus a slash is a letter.
  await userEvent.keyboard("a/b");
  expect((input as HTMLInputElement).value).toBe("a/b");
});

test("the / key is left alone with a modifier or inside another field", async () => {
  render(
    <>
      <input aria-label="other" />
      <FilterBar search={{ label: "SKU 검색", value: "", onSubmit: () => {} }} />
    </>,
  );
  const other = screen.getByLabelText("other");
  await userEvent.click(other);
  await userEvent.keyboard("/");
  expect(document.activeElement).toBe(other);
  expect((other as HTMLInputElement).value).toBe("/");
  (other as HTMLInputElement).blur();
  await userEvent.keyboard("{Control>}/{/Control}");
  expect(document.activeElement).not.toBe(screen.getByRole("textbox", { name: /SKU 검색/ }));
});

test("widths follow the breakpoints (280, 240, full) and the fields stack below 768px", () => {
  const { container } = setup();
  const form = container.querySelector("form")!;
  expect(form.className.split(/\s+/)).toContain("max-md:w-full");
  // The 280/240 widths belong to the field (label and input), so the 검색 button sits beside it.
  expect(form.firstElementChild!.className.split(/\s+/)).toEqual(expect.arrayContaining(["max-md:flex-1", "md:w-60", "xl:w-70"]));
  expect(screen.getByRole("status").className).toContain("max-md:w-full");
});

test("search and segment are each optional", () => {
  render(<FilterBar status="다시 읽는 중" />);
  expect(screen.queryByRole("search")).toBeNull();
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("다시 읽는 중");
});

afterEach(() => void vi.useRealTimers());

test("submit mode (default) never sends by itself, however long the pause", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  const { onSubmit } = setup();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "TWL" } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(5000)));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "검색" })).toBeTruthy();
});

test("debounce mode: no 검색 button, 249ms nothing, 250ms one call with the trimmed text, Enter at once", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  const onSubmit = vi.fn();
  render(<FilterBar search={{ label: "주문 검색", value: "", onSubmit, mode: "debounce" }} />);
  expect(screen.queryByRole("button", { name: "검색" })).toBeNull();
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: " SO " } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(249)));
  expect(onSubmit).not.toHaveBeenCalled();
  await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith("SO");
  // The person is still typing: what was typed is not replaced by the committed text.
  expect((input as HTMLInputElement).value).toBe(" SO ");

  fireEvent.change(input, { target: { value: "SO-9" } });
  fireEvent.submit(input.closest("form")!);
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(onSubmit).toHaveBeenLastCalledWith("SO-9");
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(onSubmit).toHaveBeenCalledTimes(2);
});

test("debounce mode: no pause is counted while an IME is composing; it starts at compositionend", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  const onSubmit = vi.fn();
  render(<FilterBar search={{ label: "주문 검색", value: "", onSubmit, mode: "debounce" }} />);
  const input = screen.getByRole("textbox");
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "ㅅ" } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  fireEvent.change(input, { target: { value: "수건" } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  expect(onSubmit).not.toHaveBeenCalled();
  // Enter while composing only confirms the letters.
  fireEvent.submit(input.closest("form")!);
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  await act(async () => void (await vi.advanceTimersByTimeAsync(249)));
  expect(onSubmit).not.toHaveBeenCalled();
  await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith("수건");
});

test("the single toggle (2.0 기능 3) is a button with aria-pressed under its own label, after the segment, and pressing the pressed one turns it off", async () => {
  const onToggle = vi.fn();
  const { container, rerender } = render(
    <FilterBar
      segment={{ label: "재고 상태", options, value: "ALL", onChange: vi.fn() }}
      toggle={{ label: "안전재고", text: "부족", pressed: false, onChange: onToggle }}
      status="1,284개 SKU"
    />,
  );
  const bar = container.querySelector("[data-slot='filter-bar']")!;
  expect([...bar.children].map((child) => child.tagName)).toEqual(["DIV", "DIV", "P"]);
  const toolbar = screen.getByRole("toolbar", { name: "안전재고" });
  const button = screen.getByRole("button", { name: "부족" });
  expect(toolbar.contains(button)).toBe(true);
  expect(button.getAttribute("aria-pressed")).toBe("false");

  await userEvent.click(button);
  expect(onToggle).toHaveBeenLastCalledWith(true);

  rerender(
    <FilterBar
      segment={{ label: "재고 상태", options, value: "ALL", onChange: vi.fn() }}
      toggle={{ label: "안전재고", text: "부족", pressed: true, onChange: onToggle }}
      status="부족 4개"
    />,
  );
  expect(screen.getByRole("button", { name: "부족" }).getAttribute("aria-pressed")).toBe("true");
  await userEvent.click(screen.getByRole("button", { name: "부족" }));
  expect(onToggle).toHaveBeenLastCalledWith(false);
});
