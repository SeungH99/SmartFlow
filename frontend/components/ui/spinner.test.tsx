import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Spinner } from "./spinner";

const names = () => document.querySelector("[data-slot='spinner']")!.className.split(/\s+/);

test("스피너는 14px, 2px 테두리, 오른쪽만 투명한 원이고 보조 기술에는 숨긴다", () => {
  render(<Spinner />);
  const spinner = document.querySelector("[data-slot='spinner']")!;
  expect(spinner.getAttribute("aria-hidden")).toBe("true");
  expect(names()).toEqual(expect.arrayContaining(["size-3.5", "border-2", "border-current", "border-r-transparent", "rounded-full"]));
});

test("회전은 motion-safe에서만 켜고 reduced-motion에서는 돌지 않는 점선 원이 된다", () => {
  render(<Spinner />);
  // 반복 애니메이션은 변형 없이 붙지 않는다.
  expect(names().filter((name) => name.includes("animate-"))).toEqual(["motion-safe:animate-spin"]);
  // 돌지 않을 때 오른쪽이 비면 호로 보이므로 오른쪽 색도 채우고 점선으로 바꾼다. 진행 라벨은 쓰는 쪽에 남는다.
  expect(names()).toEqual(expect.arrayContaining(["motion-reduce:border-dashed", "motion-reduce:border-r-current"]));
});

test("thin: the 1.5px stroke of the small spinner replaces the 2px one", () => {
  render(<Spinner thin />);
  expect(names()).toContain("spinner-stroke-thin");
  expect(names()).not.toContain("border-2");
});

test("className으로 크기를 바꿀 수 있다", () => {
  render(<Spinner className="size-2.5" />);
  expect(names()).toContain("size-2.5");
  expect(names()).not.toContain("size-3.5");
});
