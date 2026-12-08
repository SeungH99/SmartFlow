import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { PendingValue } from "./pending-value";

const root = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-slot='pending-value']")!;

test("checking: the hidden sentence says the last confirmed value and that it is being checked", () => {
  const { container } = render(<PendingValue lastConfirmed={1240} state="checking" />);
  expect(screen.getByText("마지막 확인값 1,240, 확인 중").className).toContain("sr-only");
  // The readable text of the cell is that sentence only: the visible parts are hidden from assistive technology.
  const visible = [...root(container).children].filter((child) => child.getAttribute("aria-hidden") === "true");
  expect(visible).toHaveLength(2);
  expect(root(container).children).toHaveLength(3);
});

test("unconfirmed: the hidden sentence is 마지막 확인값 {값}, 결과 미확정", () => {
  render(<PendingValue lastConfirmed={1240} state="unconfirmed" />);
  expect(screen.getByText("마지막 확인값 1,240, 결과 미확정")).toBeTruthy();
});

test("underline, icon and label are aria-hidden", () => {
  const { container } = render(<PendingValue lastConfirmed={50} state="unconfirmed" />);
  expect(container.querySelector("[data-slot='pending-value-number']")!.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector("[data-slot='pending-value-tag']")!.getAttribute("aria-hidden")).toBe("true");
});

test("the number is the last confirmed value, faded and dotted, with no sign before it", () => {
  const { container } = render(<PendingValue lastConfirmed={1240} state="checking" />);
  const number = container.querySelector("[data-slot='pending-value-number']")!;
  expect(number.textContent).toBe("1,240");
  const names = number.className.split(/\s+/);
  expect(names).toEqual(expect.arrayContaining(["text-subtle", "font-normal", "underline", "decoration-dotted", "num"]));
  expect(names).not.toContain("text-strong");
  expect(number.textContent).not.toMatch(/^[+\u2212\-~]/);
});

test("the tag spinner is 10px with the 1.5px stroke of the sheet", () => {
  const { container } = render(<PendingValue lastConfirmed={7} state="checking" />);
  const spinner = container.querySelector("[data-slot='spinner']")!;
  expect(spinner.className.split(/\s+/)).toEqual(expect.arrayContaining(["size-2.5", "spinner-stroke-thin"]));
  expect(spinner.className.split(/\s+/)).not.toContain("border-2");
});

test("checking has a spinner and the neutral 확인 중 tag", () => {
  const { container } = render(<PendingValue lastConfirmed={7} state="checking" />);
  const tag = container.querySelector("[data-slot='pending-value-tag']")!;
  expect(tag.textContent).toBe("확인 중");
  expect(tag.querySelector("[data-slot='spinner']")).not.toBeNull();
  expect(tag.className).toContain("bg-surface-2");
  expect(tag.className).not.toContain("warning");
});

test("unconfirmed has the warning triangle and the warning 미확정 tag, and no spinner", () => {
  const { container } = render(<PendingValue lastConfirmed={7} state="unconfirmed" />);
  const tag = container.querySelector("[data-slot='pending-value-tag']")!;
  expect(tag.textContent).toBe("미확정");
  expect(tag.querySelector("[data-slot='icon']")).not.toBeNull();
  expect(tag.querySelector("[data-slot='spinner']")).toBeNull();
  expect(tag.className).toEqual(expect.stringContaining("bg-warning-bg"));
  expect(tag.className).toEqual(expect.stringContaining("text-warning-text"));
});

test("in a table cell the tag goes to the left and the number stays at the right edge", () => {
  const { container, rerender } = render(<PendingValue lastConfirmed={7} state="checking" placement="cell" />);
  expect(root(container).className.split(/\s+/)).toContain("flex-row-reverse");
  rerender(<PendingValue lastConfirmed={7} state="checking" />);
  expect(root(container).className.split(/\s+/)).not.toContain("flex-row-reverse");
});

test("zero is a last confirmed value too", () => {
  render(<PendingValue lastConfirmed={0} state="checking" />);
  expect(screen.getByText("마지막 확인값 0, 확인 중")).toBeTruthy();
});
