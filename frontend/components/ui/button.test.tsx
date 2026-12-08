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
  // secondary는 tonal 면이다. 테두리 색을 칠하지 않는다(border-transparent만).
  expect(classes("취소")).toEqual(expect.arrayContaining(["bg-surface-3", "text-strong", "hover:bg-surface-4", "active:bg-surface-2"]));
  expect(classes("취소").some((name) => name.startsWith("border-") && name !== "border-transparent")).toBe(false);
  // 글자가 있는 ghost는 면이 없고 밑줄(1px, 간격 4px)이 있다. hover는 글자가 진해지고 밑줄이 currentColor가 된다.
  expect(classes("닫기")).toEqual(expect.arrayContaining([
    "bg-transparent", "text-default", "underline", "decoration-1", "decoration-subtle", "underline-offset-4",
    "hover:text-strong", "hover:decoration-current",
  ]));
  expect(classes("닫기")).not.toContain("no-underline");
  expect(classes("닫기").some((name) => /^(?:hover|active):bg-/.test(name))).toBe(false);
  expect(classes("버리기")).toEqual(expect.arrayContaining(["bg-danger-solid", "hover:bg-danger-solid-hover", "active:bg-danger-solid-active"]));
});

test("변형을 주지 않으면 secondary다(primary는 화면당 하나)", () => {
  render(<Button>취소</Button>);
  expect(classes("취소")).toContain("bg-surface-3");
  expect(classes("취소")).not.toContain("bg-accent");
});

test("높이는 36px이고 터치와 768px 미만에서 44px다", () => {
  render(<Button>저장</Button>);
  expect(classes("저장")).toEqual(expect.arrayContaining(["min-h-9", "pointer-coarse:min-h-11", "max-md:min-h-11", "px-4", "rounded-btn", "border", "border-transparent", "gap-2", "text-button"]));
  expect(classes("저장")).not.toContain("rounded-md");
});

test("size는 default, sm, icon이다. sm은 좌우 12px(ghost는 8px)이고 icon은 폭 36px, 터치 44px다", () => {
  render(
    <>
      <Button size="sm">작게</Button>
      <Button variant="ghost" size="sm">작은 글자</Button>
      <Button variant="ghost">글자</Button>
      <Button variant="ghost" size="icon" aria-label="닫기">x</Button>
    </>,
  );
  expect(classes("작게")).toContain("px-3");
  expect(classes("작게")).not.toContain("px-4");
  expect(classes("작은 글자")).toContain("px-2");
  expect(classes("글자")).toContain("px-2");
  expect(classes("닫기")).toEqual(expect.arrayContaining(["w-9", "px-0", "pointer-coarse:w-11", "max-md:w-11"]));
});

test("아이콘만 있는 ghost는 밑줄 없이 hover와 active에 면이 생긴다", () => {
  render(<Button variant="ghost" size="icon" aria-label="닫기">x</Button>);
  const names = classes("닫기");
  expect(names).toEqual(expect.arrayContaining(["no-underline", "hover:bg-surface-2", "active:bg-surface-3", "rounded-btn"]));
  expect(names).not.toContain("underline");
});

test("움직임은 press-motion 하나다. 글자 있는 ghost에는 없고 rounded-full과 scale-*은 쓰지 않는다", () => {
  render(
    <>
      <Button variant="primary">확정</Button>
      <Button>취소</Button>
      <Button variant="danger">버리기</Button>
      <Button variant="ghost" size="icon" aria-label="아이콘">x</Button>
      <Button variant="ghost">글자</Button>
    </>,
  );
  for (const name of ["확정", "취소", "버리기", "아이콘"]) expect(classes(name)).toContain("press-motion");
  expect(classes("글자")).not.toContain("press-motion");
  // press-motion은 색 전환(터치 포함)과 transform 전환(정밀 포인터)을 함께 정한다. 뒤에 오는 transition-colors가 있으면 그것이 이겨 transform이 튄다.
  // 규칙 자체(조건 밖 색 전환, 조건 안 transform)는 tests/design-tokens.test.mjs가 컴파일 결과로 확인한다.
  for (const name of ["확정", "취소", "버리기", "아이콘"]) expect(classes(name)).not.toContain("transition-colors");
  expect(classes("글자")).toContain("transition-colors");
  // scale-*는 금지 클래스다. 누름의 0.985배는 press-motion 안에만 있다.
  for (const name of ["확정", "취소", "버리기", "아이콘", "글자"]) {
    expect(classes(name)).not.toContain("rounded-full");
    expect(classes(name).some((value) => value.startsWith("scale-"))).toBe(false);
  }
});

test("비활성은 면 없는 회색 글자이고 움직이지 않으며, ghost는 밑줄도 없다", () => {
  render(
    <>
      <Button variant="primary" disabled>저장</Button>
      <Button variant="ghost" disabled>닫기</Button>
    </>,
  );
  expect(classes("저장")).toEqual(expect.arrayContaining(["disabled:bg-surface-2", "disabled:text-disabled", "disabled:cursor-not-allowed"]));
  expect(classes("닫기")).toEqual(expect.arrayContaining(["disabled:bg-transparent", "disabled:text-disabled", "disabled:decoration-transparent"]));
  // 움직임은 :disabled를 제외한다(press-motion의 규칙은 globals.css에서 검사한다).
  expect((screen.getByRole("button", { name: "저장" }) as HTMLButtonElement).disabled).toBe(true);
});

test("제출 중은 비활성과 달리 읽을 수 있는 글자 색을 둔다", () => {
  render(
    <>
      <Button variant="primary" loading>저장 중</Button>
      <Button loading>취소 중</Button>
      <Button variant="danger" loading>버리는 중</Button>
    </>,
  );
  expect(classes("저장 중")).toEqual(expect.arrayContaining(["aria-busy:bg-accent-active", "aria-busy:text-on-accent", "aria-busy:cursor-progress"]));
  expect(classes("취소 중")).toEqual(expect.arrayContaining(["aria-busy:bg-surface-3", "aria-busy:text-muted"]));
  expect(classes("버리는 중")).toEqual(expect.arrayContaining(["aria-busy:bg-danger-solid-active", "aria-busy:text-on-accent"]));
  // 비활성의 text-disabled를 제출 중에 쓰지 않는다.
  for (const name of ["저장 중", "취소 중", "버리는 중"]) expect(classes(name)).not.toContain("aria-busy:text-disabled");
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
  expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(["bg-accent", "min-h-9", "rounded-btn", "press-motion", "text-button"]));
});

test("asChild 링크는 버튼과 같은 모양과 움직임 클래스를 받는다", () => {
  render(
    <>
      <Button>버튼</Button>
      <Button asChild><a href="/orders">링크</a></Button>
    </>,
  );
  const button = screen.getByRole("button", { name: "버튼" }).className;
  const link = screen.getByRole("link", { name: "링크" }).className;
  expect(link).toBe(button);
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
