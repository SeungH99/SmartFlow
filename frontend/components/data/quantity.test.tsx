import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Quantity } from "./quantity";

const quantity = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-slot='quantity']")!;

test("a quantity has thousands separators and the num utility (tabular, right, no wrap)", () => {
  const { container } = render(<Quantity value={1284} />);
  expect(quantity(container).textContent).toBe("1,284");
  expect(quantity(container).className.split(/\s+/)).toContain("num");
});

test("zero and one million", () => {
  const { container, rerender } = render(<Quantity value={0} />);
  expect(quantity(container).textContent).toBe("0");
  rerender(<Quantity value={1000000} />);
  expect(quantity(container).textContent).toBe("1,000,000");
});

test("sizes use the number type tokens", () => {
  const { container, rerender } = render(<Quantity value={5} />);
  expect(quantity(container).className).toContain("text-num");
  rerender(<Quantity value={5} size="key" tone="strong" />);
  expect(quantity(container).className.split(/\s+/)).toEqual(expect.arrayContaining(["text-num-key", "text-strong"]));
  rerender(<Quantity value={5} size="large" tone="strong" />);
  expect(quantity(container).className).toContain("text-num-lg");
});

test("delta: plus for an increase, the real minus sign U+2212 for a decrease, no sign for zero", () => {
  const { container, rerender } = render(<Quantity value={1000} delta />);
  expect(quantity(container).textContent).toBe("+1,000");
  rerender(<Quantity value={-360} delta />);
  expect(quantity(container).textContent).toBe("\u2212360");
  expect(quantity(container).textContent!.codePointAt(0)).toBe(0x2212);
  expect(quantity(container).textContent).not.toContain("-");
  rerender(<Quantity value={0} delta />);
  expect(quantity(container).textContent).toBe("0");
});

test("a hidden label is read before the number and is not part of the number", () => {
  render(<Quantity value={-360} delta srLabel="실재고" />);
  const hidden = screen.getByText("실재고");
  expect(hidden.className).toContain("sr-only");
  expect(hidden.parentElement!.textContent).toBe("실재고 \u2212360");
});

test("a sellable zero is written in the warning colour with a hidden 판매 불가", () => {
  const { container } = render(<Quantity value={0} size="key" tone="strong" zeroLabel="판매 불가" />);
  expect(quantity(container).className).toContain("text-warning-text");
  expect(quantity(container).className).not.toContain("text-strong");
  expect(screen.getByText("판매 불가").className).toContain("sr-only");
  // A non-zero value never gets the note.
  const other = render(<Quantity value={3} tone="strong" zeroLabel="판매 불가" />);
  expect(other.container.textContent).toBe("3");
  expect(other.container.querySelector("[data-slot='quantity']")!.className).toContain("text-strong");
});

test("a quantity never animates: no transition, animation or motion class", () => {
  for (const props of [{ value: 5 }, { value: 5, size: "key" as const }, { value: -2, delta: true }, { value: 0, zeroLabel: "판매 불가" }]) {
    const { container, unmount } = render(<Quantity {...props} />);
    const names = quantity(container).className.split(/\s+/);
    expect(names.filter((name) => /transition|animate|duration|motion|ease|delay/.test(name))).toEqual([]);
    unmount();
  }
});
