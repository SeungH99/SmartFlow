import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Button } from "./button";

const classes = (name: string) => screen.getByRole("button", { name }).className.split(/\s+/);

test("변형 네 가지가 각각 DESIGN의 면 색을 쓴다", () => {
  render(
    <>
      <Button variant="primary">확정</Button>
      <Button variant="secondary">취소</Button>
      <Button variant="ghost">닫기</Button>
      <Button variant="danger">버리기</Button>
    </>,
  );
  expect(classes("확정")).toEqual(expect.arrayContaining(["bg-accent", "text-on-accent", "hover:bg-accent-hover", "active:bg-accent-active"]));
  expect(classes("취소")).toEqual(expect.arrayContaining(["bg-surface-2", "border-control", "hover:bg-surface-3", "active:bg-surface-1"]));
  expect(classes("닫기")).toEqual(expect.arrayContaining(["bg-transparent", "hover:bg-surface-2", "active:bg-surface-3"]));
  expect(classes("버리기")).toEqual(expect.arrayContaining(["bg-danger-solid", "hover:bg-danger-solid-hover", "active:bg-danger-solid-active"]));
});

test("변형을 주지 않으면 secondary다(primary는 화면당 하나)", () => {
  render(<Button>취소</Button>);
  expect(classes("취소")).toContain("bg-surface-2");
  expect(classes("취소")).not.toContain("bg-accent");
});

test("높이는 36px이고 터치와 768px 미만에서 44px다", () => {
  render(<Button>저장</Button>);
  expect(classes("저장")).toEqual(expect.arrayContaining(["min-h-9", "pointer-coarse:min-h-11", "max-md:min-h-11", "px-3.5", "rounded-md", "text-button"]));
});

test("포커스는 focus-ring 유틸리티 하나로 보인다", () => {
  render(<Button>저장</Button>);
  expect(classes("저장")).toContain("focus-visible:focus-ring");
  expect(classes("저장").some((name) => name.includes("ring-"))).toBe(false);
});

test("제출 중에는 aria-busy와 aria-disabled를 붙이고 같은 동작을 막는다", async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  const onSubmit = vi.fn((event: Event) => event.preventDefault());
  render(
    <form onSubmit={onSubmit as never}>
      <Button type="submit" variant="primary" loading onClick={onClick}>저장 중</Button>
    </form>,
  );
  const button = screen.getByRole("button", { name: "저장 중" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  // disabled가 아니라서 포커스가 남는다.
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(button.querySelector("[data-slot='spinner']")).not.toBeNull();

  await user.click(button);
  expect(onClick).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

test("제출 중이 아니면 누른 동작이 실행된다", async () => {
  const user = userEvent.setup();
  const onClick = vi.fn();
  render(<Button onClick={onClick}>저장</Button>);
  const button = screen.getByRole("button", { name: "저장" });
  expect(button.hasAttribute("aria-busy")).toBe(false);
  expect(button.querySelector("[data-slot='spinner']")).toBeNull();
  await user.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("asChild는 링크를 버튼 모양으로 그린다", () => {
  render(<Button asChild variant="primary"><a href="/organizations">조직 선택으로 이동</a></Button>);
  const link = screen.getByRole("link", { name: "조직 선택으로 이동" });
  expect(link.getAttribute("href")).toBe("/organizations");
  expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(["bg-accent", "min-h-9"]));
});

test("누를 수 있으면 pointer, disabled는 not-allowed, 제출 중은 progress 커서다", () => {
  render(<Button>저장</Button>);
  expect(classes("저장")).toEqual(expect.arrayContaining(["cursor-pointer", "disabled:cursor-not-allowed", "aria-busy:cursor-progress"]));
});

test("진행 라벨을 주면 두 라벨을 같은 칸에 겹쳐 버튼 폭이 흔들리지 않는다", () => {
  const { rerender } = render(<Button loadingLabel="조직을 여는 중">조직 열기</Button>);
  const idle = screen.getByRole("button", { name: "조직 열기" });
  // 두 라벨이 모두 남아 넓은 쪽이 폭을 정한다. 보이지 않는 쪽은 이름에서 빠진다.
  const cells = [...idle.querySelectorAll("[data-slot='button-label']")];
  expect(cells.map((cell) => cell.textContent)).toEqual(["조직 열기", "조직을 여는 중"]);
  for (const cell of cells) expect(cell.className.split(/\s+/)).toEqual(expect.arrayContaining(["col-start-1", "row-start-1"]));
  expect(cells.map((cell) => cell.getAttribute("aria-hidden"))).toEqual([null, "true"]);
  expect(cells.map((cell) => cell.className.split(/\s+/).includes("invisible"))).toEqual([false, true]);

  rerender(<Button loading loadingLabel="조직을 여는 중">조직 열기</Button>);
  const busy = screen.getByRole("button", { name: "조직을 여는 중" });
  expect(busy).toBe(idle);
  expect(cells.map((cell) => cell.getAttribute("aria-hidden"))).toEqual(["true", null]);
  expect(cells.map((cell) => cell.className.split(/\s+/).includes("invisible"))).toEqual([true, false]);
  expect(cells[1].querySelector("[data-slot='spinner']")).not.toBeNull();
});

test("type을 주지 않으면 button이라 폼 안에서도 제출하지 않는다", async () => {
  const user = userEvent.setup();
  const onSubmit = vi.fn((event: Event) => event.preventDefault());
  render(
    <form onSubmit={onSubmit as never}>
      <Button>행 추가</Button>
      <Button type="submit" variant="primary">저장</Button>
      <Button asChild><a href="/orders">목록</a></Button>
    </form>,
  );
  expect(screen.getByRole("button", { name: "행 추가" }).getAttribute("type")).toBe("button");
  expect(screen.getByRole("link", { name: "목록" }).hasAttribute("type")).toBe(false);
  await user.click(screen.getByRole("button", { name: "행 추가" }));
  expect(onSubmit).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "저장" }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
});
