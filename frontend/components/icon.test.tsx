import { render } from "@testing-library/react";
import { Search } from "lucide-react";
import { expect, test } from "vitest";
import { Icon } from "./icon";

test("아이콘은 16px, 선 굵기 1.5, currentColor로 그려진다", () => {
  const { container } = render(<Icon icon={Search} />);
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("width")).toBe("16");
  expect(svg.getAttribute("height")).toBe("16");
  expect(svg.getAttribute("stroke-width")).toBe("1.5");
  expect(svg.getAttribute("stroke")).toBe("currentColor");
});

test("아이콘은 장식이라 보조 기술에 숨긴다", () => {
  const { container } = render(<Icon icon={Search} className="text-muted" />);
  const svg = container.querySelector("svg")!;
  expect(svg.getAttribute("aria-hidden")).toBe("true");
  expect(svg.classList.contains("text-muted")).toBe(true);
});
