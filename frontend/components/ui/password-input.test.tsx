import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { PasswordInput } from "./password-input";

test("토글을 누르면 비밀번호가 보이고 다시 누르면 가려진다", async () => {
  const user = userEvent.setup();
  render(<PasswordInput aria-label="비밀번호" />);
  const input = screen.getByLabelText("비밀번호");
  const toggle = screen.getByRole("button", { name: "비밀번호 보기" });
  expect(input.getAttribute("type")).toBe("password");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");

  await user.click(toggle);
  expect(input.getAttribute("type")).toBe("text");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");

  await user.click(toggle);
  expect(input.getAttribute("type")).toBe("password");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
});

test("토글의 라벨은 상태가 바뀌어도 그대로이고 포커스는 토글에 남는다", async () => {
  const user = userEvent.setup();
  render(<PasswordInput aria-label="비밀번호" />);
  const toggle = screen.getByRole("button", { name: "비밀번호 보기" });

  await user.click(toggle);
  // 라벨까지 바꾸면 스크린리더가 "숨기기, 눌림"처럼 상태를 두 번 읽는다. 상태는 aria-pressed만 전한다.
  expect(toggle.getAttribute("aria-label")).toBe("비밀번호 보기");
  expect(document.activeElement).toBe(toggle);
});

test("토글의 아이콘은 가려진 동안 눈, 보이는 동안 가린 눈이다", async () => {
  const user = userEvent.setup();
  render(<PasswordInput aria-label="비밀번호" />);
  const toggle = screen.getByRole("button", { name: "비밀번호 보기" });
  const glyph = () => [...toggle.querySelector("[data-slot='icon']")!.classList];
  expect(glyph()).toContain("lucide-eye");

  await user.click(toggle);
  expect(glyph()).toContain("lucide-eye-off");
});

test("토글은 입력 오른쪽에 붙은 ghost 아이콘 버튼이고 폼을 제출하지 않는다", async () => {
  const user = userEvent.setup();
  const submit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  render(
    <form onSubmit={submit}>
      <PasswordInput aria-label="비밀번호" />
    </form>,
  );
  const input = screen.getByLabelText("비밀번호");
  const toggle = screen.getByRole("button", { name: "비밀번호 보기" });

  expect(input.nextElementSibling).toBe(toggle);
  expect(input.parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "items-center", "gap-1"]));
  expect(input.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-w-0", "flex-1"]));
  // 입력과 같은 높이·폭 규칙: 36px, 터치와 좁은 화면에서 44px.
  expect(toggle.className.split(/\s+/)).toEqual(expect.arrayContaining([
    "bg-transparent", "border-transparent", "w-9", "min-h-9", "pointer-coarse:w-11", "max-md:w-11",
    "rounded-btn", "no-underline", "hover:bg-surface-2", "active:bg-surface-3",
  ]));
  // 입력은 Input과 같은 모양(8px 모서리, 12px 안쪽 여백)이다.
  expect(input.className.split(/\s+/)).toEqual(expect.arrayContaining(["rounded-sm", "px-3", "border-control", "aria-invalid:border-invalid"]));
  expect(toggle.getAttribute("type")).toBe("button");

  await user.click(toggle);
  expect(submit).not.toHaveBeenCalled();
});

test("입력 속성과 ref는 입력으로 가고 type은 바꾸지 못한다", () => {
  let node: HTMLInputElement | null = null;
  render(
    <PasswordInput
      id="password" name="password" autoComplete="current-password" required aria-invalid="true"
      ref={(element) => { node = element; }}
    />,
  );
  const input = document.getElementById("password") as HTMLInputElement;
  expect(node).toBe(input);
  expect(input.getAttribute("type")).toBe("password");
  expect(input.getAttribute("name")).toBe("password");
  expect(input.getAttribute("autocomplete")).toBe("current-password");
  expect(input.required).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
});

test("visible을 주면 바깥 상태를 따른다", async () => {
  const user = userEvent.setup();
  function Host() {
    const [visible, setVisible] = useState(true);
    return (
      <>
        <PasswordInput aria-label="비밀번호" visible={visible} onVisibleChange={setVisible} />
        <button type="button" onClick={() => setVisible(false)}>지우기</button>
      </>
    );
  }
  render(<Host />);
  const input = screen.getByLabelText("비밀번호");
  expect(input.getAttribute("type")).toBe("text");

  await user.click(screen.getByRole("button", { name: "지우기" }));
  expect(input.getAttribute("type")).toBe("password");
  expect(screen.getByRole("button", { name: "비밀번호 보기" }).getAttribute("aria-pressed")).toBe("false");
});

test("visible을 준 동안에는 스스로 바꾸지 않고 바뀔 값만 알린다", async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<PasswordInput aria-label="비밀번호" visible={false} onVisibleChange={change} />);

  await user.click(screen.getByRole("button", { name: "비밀번호 보기" }));
  expect(change).toHaveBeenCalledWith(true);
  expect(screen.getByLabelText("비밀번호").getAttribute("type")).toBe("password");
});

test("보이는 동안에도 맞춤법 검사, 자동 대문자, 자동 교정을 끈다", async () => {
  const user = userEvent.setup();
  render(<PasswordInput aria-label="비밀번호" />);
  const input = screen.getByLabelText("비밀번호");

  await user.click(screen.getByRole("button", { name: "비밀번호 보기" }));
  // type="text"가 되면 브라우저와 확장이 일반 글처럼 다룬다. 첫 글자를 대문자로 바꾸거나 맞춤법 서버로 보내지 않게 한다.
  expect(input.getAttribute("type")).toBe("text");
  expect(input.getAttribute("spellcheck")).toBe("false");
  expect(input.getAttribute("autocapitalize")).toBe("none");
  expect(input.getAttribute("autocorrect")).toBe("off");
});

test("입력이 disabled면 토글도 눌리지 않는다", async () => {
  const user = userEvent.setup();
  render(<PasswordInput aria-label="비밀번호" disabled defaultValue="secret" />);
  const toggle = screen.getByRole("button", { name: "비밀번호 보기" }) as HTMLButtonElement;
  expect(toggle.disabled).toBe(true);

  await user.click(toggle);
  expect(screen.getByLabelText("비밀번호").getAttribute("type")).toBe("password");
});
