import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Button } from "./button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "./sheet";

function HistoryDrawer({ side, focusTitleOnOpen }: { side?: "left" | "right" | "bottom"; focusTitleOnOpen?: boolean }) {
  return (
    <>
      <Sheet>
        <SheetTrigger asChild><Button>이력</Button></SheetTrigger>
        <SheetContent side={side} focusTitleOnOpen={focusTitleOnOpen}>
          <SheetTitle>재고 변경 이력</SheetTitle>
          <SheetDescription>SF-0001</SheetDescription>
          <SheetClose asChild><Button variant="ghost">닫기</Button></SheetClose>
          <Button>더 보기</Button>
        </SheetContent>
      </Sheet>
      <button type="button">바깥 버튼</button>
    </>
  );
}

const trigger = () => screen.getByRole("button", { name: "이력" });

test("열리면 제목으로 포커스가 간다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer />);
  await user.click(trigger());
  expect(screen.getByRole("dialog", { name: "재고 변경 이력" })).not.toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "재고 변경 이력" }));
});

test("포커스를 서랍 안에 가둔다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer />);
  await user.click(trigger());
  const drawer = screen.getByRole("dialog");
  const outside = screen.getByText("바깥 버튼");
  for (let step = 0; step < 6; step += 1) {
    await user.tab();
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(outside);
  }
  for (let step = 0; step < 3; step += 1) {
    await user.tab({ shift: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
  }
});

test("Esc로 닫히고 여는 버튼으로 포커스가 돌아간다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer />);
  await user.click(trigger());
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test("닫기 버튼으로 닫힌다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer />);
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "닫기" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test("focusTitleOnOpen이 false면 첫 포커스 가능 요소로 간다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer side="left" focusTitleOnOpen={false} />);
  await user.click(trigger());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "닫기" }));
});

test.each([
  ["left", ["z-nav", "left-0", "border-r", "motion-drawer-left"]],
  ["right", ["z-panel", "right-0", "border-l", "max-w-panel", "motion-drawer-right"]],
  ["bottom", ["z-dialog", "inset-0", "motion-sheet"]],
] as const)("%s 서랍은 방향에 맞는 층과 모션을 쓴다", async (side, names) => {
  const user = userEvent.setup();
  render(<HistoryDrawer side={side} />);
  await user.click(trigger());
  const drawer = screen.getByRole("dialog");
  expect(drawer.className.split(/\s+/)).toEqual(expect.arrayContaining([...names, "bg-surface-1", "border-panel", "shadow-overlay"]));
  const layer = names[0];
  expect(document.querySelector("[data-slot='sheet-overlay']")!.className.split(/\s+/)).toEqual(expect.arrayContaining([layer, "bg-scrim", "motion-scrim"]));
});

function NavDrawer() {
  return (
    <Sheet>
      <SheetTrigger asChild><Button>업무 메뉴</Button></SheetTrigger>
      <SheetContent side="left" focusTitleOnOpen={false} aria-describedby={undefined}>
        <SheetTitle className="sr-only">업무 메뉴</SheetTitle>
        <a href="/orders">주문</a>
        <a href="/inventory">재고</a>
        <Button>로그아웃</Button>
      </SheetContent>
    </Sheet>
  );
}

test("내비게이션 서랍은 열리면 첫 링크로 포커스가 간다(로그아웃 버튼이 아니다)", async () => {
  // Radix의 기본 자동 포커스는 링크를 건너뛴다. 그대로 두면 첫 버튼인 로그아웃에 포커스가 놓인다.
  const user = userEvent.setup();
  render(<NavDrawer />);
  await user.click(screen.getByRole("button", { name: "업무 메뉴" }));
  expect(document.activeElement).toBe(screen.getByRole("link", { name: "주문" }));
});

test("열자마자 Shift+Tab을 누르면 서랍의 마지막 요소로 간다", async () => {
  const user = userEvent.setup();
  render(<HistoryDrawer />);
  await user.click(trigger());
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "더 보기" }));
});
