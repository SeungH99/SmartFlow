import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./dialog";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";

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
    "z-popover", "rounded-md", "border", "border-panel", "bg-surface-2", "shadow-popover", "motion-popover",
  ]));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

// 층 이름(z-popover)이 만드는 z-index 숫자를 globals.css와 tokens.css에서 읽는다. 포털로 그려지는 순서가 아니라 값으로 비교한다.
function layerOf(element: Element) {
  const name = [...element.classList].find((token) => /^z-[a-z]+$/.test(token));
  expect(name, "z-* 층 클래스").toBeDefined();
  // Windows 체크아웃(core.autocrlf)은 CRLF로 내려받으므로 줄 끝을 맞춘 뒤 비교한다.
  const globals = readFileSync(join(process.cwd(), "app/globals.css"), "utf8").replace(/\r\n/g, "\n");
  expect(globals).toContain(`@utility ${name} {\n  z-index: var(--${name});\n}`);
  const tokens = readFileSync(join(process.cwd(), "app/tokens.css"), "utf8").replace(/\r\n/g, "\n");
  const declaration = tokens.split("\n").find((line) => line.trim().startsWith(`--${name}:`));
  expect(declaration, `--${name} 토큰`).toBeDefined();
  return Number.parseInt(declaration!.split(":")[1]!, 10);
}

test("대화상자 안에서 연 popover와 tooltip은 대화상자 위의 층이다(z-index 값 비교)", async () => {
  const user = userEvent.setup();
  render(
    <Dialog>
      <DialogTrigger>대화상자 열기</DialogTrigger>
      <DialogContent>
        <DialogTitle>출고 확인</DialogTitle>
        <DialogDescription>품목을 고르세요.</DialogDescription>
        <TooltipProvider>
          <Popover>
            <PopoverTrigger>상품 찾기</PopoverTrigger>
            <PopoverContent aria-label="검색 결과">결과 3개</PopoverContent>
          </Popover>
          <Tooltip open>
            <TooltipTrigger aria-label="도움말">?</TooltipTrigger>
            <TooltipContent>도움말</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </DialogContent>
    </Dialog>,
  );
  await user.click(screen.getByRole("button", { name: "대화상자 열기" }));
  await user.click(screen.getByRole("button", { name: "상품 찾기" }));
  const dialog = screen.getByRole("dialog", { name: "출고 확인" });
  const popover = screen.getByRole("dialog", { name: "검색 결과" });
  const tooltip = document.querySelector("[data-slot='tooltip-content']")!;
  const overlay = document.querySelector("[data-slot='dialog-overlay']")!;

  expect(layerOf(dialog)).toBe(60);
  expect(layerOf(popover)).toBe(65);
  expect(layerOf(tooltip)).toBe(65);
  expect(layerOf(popover)).toBeGreaterThan(layerOf(dialog));
  expect(layerOf(popover)).toBeGreaterThan(layerOf(overlay));
  expect(layerOf(tooltip)).toBeGreaterThan(layerOf(dialog));
  // 토스트(70)는 popover 위다.
  expect(layerOf(popover)).toBeLessThan(70);
});
