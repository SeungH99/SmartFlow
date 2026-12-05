import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Input } from "./input";

test("입력은 DESIGN Field의 상태 클래스를 가진다", () => {
  render(<Input aria-label="계정" aria-invalid="true" readOnly />);
  const input = screen.getByRole("textbox", { name: "계정" });
  expect(input.className.split(/\s+/)).toEqual(expect.arrayContaining([
    "border-control", "hover:border-control-hover", "focus-visible:border-control-hover", "focus-visible:focus-ring",
    "aria-invalid:border-danger-border", "read-only:border-dashed", "disabled:bg-canvas", "disabled:text-disabled",
    "min-h-9", "pointer-coarse:min-h-11", "max-md:min-h-11", "rounded-md",
  ]));
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.hasAttribute("readonly")).toBe(true);
});
