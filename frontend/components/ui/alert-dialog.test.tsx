import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, AlertDialogTrigger } from "./alert-dialog";
import { Button } from "./button";
import { DialogFooter, DialogHeader } from "./dialog";

function DiscardDialog({ onDiscard }: { onDiscard: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button>조직 전환</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>입력한 품목 3개가 사라집니다</AlertDialogTitle>
          <AlertDialogDescription>조직을 바꾸면 저장하지 않은 주문 초안을 버립니다.</AlertDialogDescription>
        </DialogHeader>
        <DialogFooter>
          <AlertDialogCancel>계속 편집</AlertDialogCancel>
          <AlertDialogAction variant="danger" onClick={onDiscard}>입력 버리고 전환</AlertDialogAction>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const trigger = () => screen.getByRole("button", { name: "조직 전환" });

test("alertdialog로 열리고 제목으로 포커스가 간다", async () => {
  const user = userEvent.setup();
  render(<DiscardDialog onDiscard={() => {}} />);
  await user.click(trigger());
  expect(screen.getByRole("alertdialog", { name: "입력한 품목 3개가 사라집니다" })).not.toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "입력한 품목 3개가 사라집니다" }));
});

test("면과 층, 모션은 dialog와 같다", async () => {
  const user = userEvent.setup();
  render(<DiscardDialog onDiscard={() => {}} />);
  await user.click(trigger());
  const classes = screen.getByRole("alertdialog").className.split(/\s+/);
  expect(classes).toEqual(expect.arrayContaining([
    "z-dialog", "max-w-dialog", "rounded-lg", "border-panel", "bg-surface-1", "shadow-overlay", "motion-dialog",
  ]));
  expect(classes).not.toContain("bg-surface-3");
  expect(document.querySelector("[data-slot='alert-dialog-overlay']")!.className.split(/\s+/)).toEqual(expect.arrayContaining(["z-dialog", "bg-scrim", "motion-scrim"]));
  expect(document.querySelector("[data-slot='alert-dialog-title']")!.className.split(/\s+/)).toContain("text-panel-title");
});

test("바깥을 눌러도 닫히지 않는다", async () => {
  const user = userEvent.setup();
  render(<DiscardDialog onDiscard={() => {}} />);
  await user.click(trigger());
  await user.click(document.querySelector<HTMLElement>("[data-slot='alert-dialog-overlay']")!);
  expect(screen.getByRole("alertdialog")).not.toBeNull();
});

test("계속 편집을 누르면 닫히고 여는 버튼으로 포커스가 돌아간다", async () => {
  const user = userEvent.setup();
  const onDiscard = vi.fn();
  render(<DiscardDialog onDiscard={onDiscard} />);
  await user.click(trigger());
  await user.click(screen.getByRole("button", { name: "계속 편집" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(onDiscard).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger());
});

test("입력 버리기는 danger 버튼이고 누르면 동작을 실행한 뒤 닫힌다", async () => {
  const user = userEvent.setup();
  const onDiscard = vi.fn();
  render(<DiscardDialog onDiscard={onDiscard} />);
  await user.click(trigger());
  const action = screen.getByRole("button", { name: "입력 버리고 전환" });
  expect(action.className.split(/\s+/)).toContain("bg-danger-solid");
  expect(screen.getByRole("button", { name: "계속 편집" }).className.split(/\s+/)).toContain("bg-surface-3");
  await user.click(action);
  expect(onDiscard).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("열자마자 Shift+Tab을 누르면 마지막 버튼으로 간다", async () => {
  const user = userEvent.setup();
  render(<DiscardDialog onDiscard={() => {}} />);
  await user.click(trigger());
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "입력 버리고 전환" }));
});
