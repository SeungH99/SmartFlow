import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Input } from "./input";

const classes = (name: string) => screen.getByRole("textbox", { name }).className.split(/\s+/);

test("입력은 DESIGN Field의 상태 클래스를 가진다", () => {
  render(<Input aria-label="계정" aria-invalid="true" readOnly />);
  const input = screen.getByRole("textbox", { name: "계정" });
  expect(classes("계정")).toEqual(expect.arrayContaining([
    "border", "border-control", "hover:border-control-hover", "focus-visible:border-control-hover", "focus-visible:focus-ring",
    "aria-invalid:border-invalid", "[&[readonly]]:border-dashed", "disabled:border-hairline", "disabled:bg-canvas", "disabled:text-disabled",
    "min-h-9", "pointer-coarse:min-h-11", "max-md:min-h-11", "rounded-sm", "px-3", "bg-surface-1", "text-default", "text-body",
    "placeholder:text-subtle",
  ]));
  // 입력은 알약도 12px 모서리도 아니다(radius-btn과 radius-md는 입력에 쓰지 않는다).
  expect(classes("계정")).not.toContain("rounded-md");
  expect(classes("계정")).not.toContain("rounded-btn");
  // :read-only는 disabled 입력에도 맞는다. 점선은 readonly 속성이 있을 때만 그린다.
  expect(classes("계정")).not.toContain("read-only:border-dashed");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.hasAttribute("readonly")).toBe(true);
});

test("터치와 768px 미만에서 입력값은 16px이고 굵기는 400이다", () => {
  render(<Input aria-label="계정" />);
  expect(classes("계정")).toEqual(expect.arrayContaining([
    "pointer-coarse:text-panel-title", "pointer-coarse:font-normal", "max-md:text-panel-title", "max-md:font-normal",
  ]));
});

// 컴포넌트 테스트는 tokens.css와 globals.css를 읽어 오류 테두리의 실제 색을 따라간다.
function resolve(css: string, name: string): string {
  const declaration = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!declaration) throw new Error(`${name}을 찾지 못했다`);
  const value = declaration[1].trim();
  const reference = value.match(/^var\((--[\w-]+)\)$/);
  return reference ? resolve(css, reference[1]) : value;
}
function luminance(hex: string) {
  const [red, green, blue] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
function contrast(first: string, second: string) {
  const [light, dark] = [luminance(first), luminance(second)].sort((left, right) => right - left);
  return (light + 0.05) / (dark + 0.05);
}

test("오류 테두리는 입력 면(surface-1) 위에서 3:1 이상이다", () => {
  const tokens = readFileSync(join(process.cwd(), "app/tokens.css"), "utf8");
  const globals = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
  // aria-invalid:border-invalid가 칠하는 변수를 globals.css에서 읽는다.
  const invalid = globals.match(/@utility border-invalid\s*\{\s*border-color:\s*var\((--[\w-]+)\);/);
  expect(invalid, "border-invalid 유틸리티").not.toBeNull();
  const border = resolve(tokens, invalid![1]);
  const surface = resolve(tokens, "--bg-surface-1");
  expect(border).toMatch(/^#[0-9a-f]{6}$/i);
  expect(contrast(border, surface)).toBeGreaterThanOrEqual(3);
  // 오류 테두리는 같은 면 위의 일반 테두리(border-control)보다 또렷해야 고칠 칸이 먼저 눈에 든다(D76).
  expect(contrast(border, surface)).toBeGreaterThan(contrast(resolve(tokens, "--border-control"), surface));
  // 알림의 테두리(danger-border)도 3:1 아래로 내려가지 않는다.
  expect(contrast(resolve(tokens, "--danger-border"), surface)).toBeGreaterThanOrEqual(3);
});
