import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { Button } from "./button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";

function ShipDialog({ dismissOnOutside }: { dismissOnOutside?: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="primary">전체 출고 기록</Button></DialogTrigger>
      <DialogContent dismissOnOutside={dismissOnOutside}>
        <DialogHeader>
          <DialogTitle>출고 확인</DialogTitle>
          <DialogDescription>부분 출고는 할 수 없습니다.</DialogDescription>
        </DialogHeader>
        <DialogBody>품목 2개</DialogBody>
        <DialogFooter>
          <DialogClose asChild><Button>취소</Button></DialogClose>
          <Button variant="primary">기록</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const trigger = () => screen.getByRole("button", { name: "전체 출고 기록" });

test("열리면 제목으로 포커스가 가고 대화상자에 이름과 설명이 붙는다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  const dialog = screen.getByRole("dialog", { name: "출고 확인" });
  expect(dialog.getAttribute("aria-describedby")).toBe(screen.getByText("부분 출고는 할 수 없습니다.").id);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "출고 확인" }));
});

test("포커스는 대화상자 안에서 돈다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  const dialog = screen.getByRole("dialog");
  for (let step = 0; step < 5; step += 1) {
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
  }
  await user.tab({ shift: true });
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test("Esc로 닫으면 여는 버튼으로 포커스가 돌아간다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test("취소로 닫으면 여는 버튼으로 포커스가 돌아간다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

test("dismissOnOutside를 켜면 바깥을 눌러 닫힌다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog dismissOnOutside />);
  await user.click(trigger());
  await user.click(document.querySelector<HTMLElement>("[data-slot='dialog-overlay']")!);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("기본은 바깥을 눌러도 닫히지 않고 Esc로는 닫힌다(출고 확인)", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  await user.click(document.querySelector<HTMLElement>("[data-slot='dialog-overlay']")!);
  expect(screen.getByRole("dialog")).not.toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("면과 층, 모션은 토큰 유틸리티를 쓴다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  const classes = screen.getByRole("dialog").className.split(/\s+/);
  expect(classes).toEqual(expect.arrayContaining([
    "z-dialog", "max-w-dialog", "rounded-lg", "border", "border-panel", "bg-surface-1", "shadow-overlay", "motion-dialog",
  ]));
  // 겹쳐 뜨는 면은 bg-surface-1이다. bg-surface-3은 보조 버튼의 면이라 안의 [취소]가 보이지 않는다(Decisions 84).
  expect(classes).not.toContain("bg-surface-3");
  // 폭은 min(dialog-width, 100vw - 32px)다.
  expect(classes).toEqual(expect.arrayContaining(["w-[calc(100%-2rem)]", "max-w-dialog"]));
  expect(document.querySelector("[data-slot='dialog-overlay']")!.className.split(/\s+/)).toEqual(expect.arrayContaining(["z-dialog", "bg-scrim", "motion-scrim"]));
});

test("머리 p-6 pb-2, 본문 px-6 pb-4 gap-3, 바닥 px-6 pt-2 pb-6 gap-2 오른쪽 정렬, 제목은 panel-title이다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  const classesOf = (slot: string) => document.querySelector(`[data-slot='${slot}']`)!.className.split(/\s+/);
  expect(classesOf("dialog-header")).toEqual(expect.arrayContaining(["px-6", "pt-6", "pb-2"]));
  expect(classesOf("dialog-body")).toEqual(expect.arrayContaining(["px-6", "pb-4", "gap-3"]));
  expect(classesOf("dialog-footer")).toEqual(expect.arrayContaining(["px-6", "pt-2", "pb-6", "gap-2", "justify-end"]));
  expect(classesOf("dialog-title")).toEqual(expect.arrayContaining(["text-panel-title", "text-strong"]));
  expect(classesOf("dialog-description")).toEqual(expect.arrayContaining(["text-body", "text-muted"]));
});

test("보조 버튼(bg-surface-3)이 대화상자 면(bg-surface-1)과 다른 면이다", async () => {
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  const cancel = screen.getByRole("button", { name: "취소" });
  expect(cancel.className.split(/\s+/)).toContain("bg-surface-3");
  expect(screen.getByRole("dialog").className.split(/\s+/)).not.toContain("bg-surface-3");
});

test("열자마자 Shift+Tab을 누르면 마지막 요소로 간다", async () => {
  // 열리면 포커스는 제목(tabindex=-1)에 있다. 여기서 뒤로 가면 Radix의 순환 조건에 걸리지 않는다.
  const user = userEvent.setup();
  render(<ShipDialog />);
  await user.click(trigger());
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "출고 확인" }));
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "기록" }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "취소" }));
});
