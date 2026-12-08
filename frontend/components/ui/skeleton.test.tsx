import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Skeleton, SkeletonGroup } from "./skeleton";

test("스켈레톤은 숨김 문구로 진행 상태를 알리고 막대는 보조 기술에 숨긴다", () => {
  render(
    <SkeletonGroup>
      <Skeleton className="w-24" />
      <Skeleton className="w-40" />
    </SkeletonGroup>,
  );
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("목록을 불러오는 중입니다");
  // aria-busy가 걸린 live region은 보조 기술이 읽기를 미룬다. 진행 문구는 바로 읽혀야 한다.
  expect(status.hasAttribute("aria-busy")).toBe(false);
  const bars = status.querySelectorAll("[data-slot='skeleton']");
  expect(bars).toHaveLength(2);
  for (const bar of bars) expect(bar.getAttribute("aria-hidden")).toBe("true");
});

test("깜빡임은 motion-safe에서만 켠다", () => {
  const { container } = render(<Skeleton />);
  const names = container.firstElementChild!.className.split(/\s+/);
  // 맥박은 motion-safe 변형으로만 붙는다.
  expect(names.filter((name) => name.includes("pulse"))).toEqual(["motion-safe:animate-pulse"]);
  expect(names).toEqual(expect.arrayContaining(["bg-surface-3", "rounded-xs", "h-3"]));
});
