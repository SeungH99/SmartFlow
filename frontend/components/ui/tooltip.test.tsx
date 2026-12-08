import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

test("포커스하면 항목 이름을 보여 주고 Esc로 닫힌다", async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger aria-label="재고">재</TooltipTrigger>
        <TooltipContent>재고</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "재고" }));
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip.textContent).toBe("재고");
  const content = document.querySelector<HTMLElement>("[data-slot='tooltip-content']")!;
  expect(content.className.split(/\s+/)).toEqual(expect.arrayContaining([
    "z-popover", "rounded-sm", "border", "border-panel", "bg-surface-2", "px-2", "py-1", "text-caption", "shadow-popover", "motion-popover",
  ]));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("tooltip")).toBeNull();
});
