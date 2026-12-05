import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

test("열리면 내용이 포털에 그려지고 Esc로 닫힌다", async () => {
  const user = userEvent.setup();
  render(
    <Popover>
      <PopoverTrigger>상품 찾기</PopoverTrigger>
      <PopoverContent aria-label="검색 결과">결과 3개</PopoverContent>
    </Popover>,
  );
  const trigger = screen.getByRole("button", { name: "상품 찾기" });
  await user.click(trigger);
  const content = screen.getByRole("dialog", { name: "검색 결과" });
  expect(content.textContent).toBe("결과 3개");
  expect(content.className.split(/\s+/)).toEqual(expect.arrayContaining([
    "z-popover", "rounded-md", "border-panel", "bg-surface-3", "shadow-popover", "motion-popover",
  ]));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
