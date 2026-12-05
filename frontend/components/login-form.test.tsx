import { render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

// 네트워크로 나가는 auth만 바꿔 끼운다. 폼의 동작은 실제 코드로 본다.
const auth = vi.hoisted(() => ({ login: vi.fn(), readSession: vi.fn(), entryPath: vi.fn(() => "/") }));
vi.mock("@/lib/auth", () => auth);

import { LoginForm } from "./login-form";

beforeEach(() => {
  auth.login.mockReset();
  auth.readSession.mockReset();
});

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const account = () => screen.getByLabelText(/^계정/, { selector: "input" }) as HTMLInputElement;
const password = () => screen.getByLabelText(/^비밀번호/, { selector: "input" }) as HTMLInputElement;
const toggle = () => screen.getByRole("button", { name: "비밀번호 보기" });

async function fill(user: UserEvent) {
  await user.type(account(), "admin");
  await user.type(password(), "secret");
}

test("로그인 요청 중에도 입력은 잠기지 않는다", async () => {
  const user = userEvent.setup();
  const request = pending<string>();
  auth.login.mockReturnValue(request.promise);
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));

  expect(account().hasAttribute("readonly")).toBe(false);
  expect(password().hasAttribute("readonly")).toBe(false);
  await user.type(account(), "2");
  expect(account().value).toBe("admin2");

  request.resolve("network");
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");
});

test("로그인 요청 중에는 버튼만 막고 진행을 상태 영역으로 알린다", async () => {
  const user = userEvent.setup();
  const request = pending<string>();
  auth.login.mockReturnValue(request.promise);
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));

  const button = screen.getByRole("button", { name: "로그인 중" });
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.closest("form")!.hasAttribute("aria-busy")).toBe(false);
  expect(screen.getByRole("status").textContent).toBe("로그인하는 중입니다");

  request.resolve("network");
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");
});

test("요청 중에 Enter를 다시 눌러도 로그인은 한 번만 보낸다", async () => {
  const user = userEvent.setup();
  const request = pending<string>();
  auth.login.mockReturnValue(request.promise);
  render(<LoginForm />);
  await fill(user);

  await user.type(password(), "{Enter}");
  await user.type(password(), "{Enter}");
  await user.click(screen.getByRole("button", { name: "로그인 중" }));
  expect(auth.login).toHaveBeenCalledTimes(1);

  request.resolve("network");
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");
});

test("인증에 실패하면 비밀번호를 지우고 다시 가린다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("invalid");
  render(<LoginForm />);
  await fill(user);
  await user.click(toggle());
  expect(password().getAttribute("type")).toBe("text");

  await user.click(screen.getByRole("button", { name: "로그인" }));
  await screen.findByText("계정과 비밀번호를 확인하세요.");

  expect(password().value).toBe("");
  expect(password().getAttribute("type")).toBe("password");
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(account().value).toBe("admin");
});

test("제출하면 보이던 비밀번호를 다시 가린다", async () => {
  const user = userEvent.setup();
  const request = pending<string>();
  auth.login.mockReturnValue(request.promise);
  render(<LoginForm />);
  await fill(user);
  await user.click(toggle());
  expect(password().getAttribute("type")).toBe("text");

  await user.click(screen.getByRole("button", { name: "로그인" }));
  // 응답을 기다리는 동안과 그 뒤에 비밀번호가 평문으로 남지 않게 한다.
  expect(password().getAttribute("type")).toBe("password");
  expect(toggle().getAttribute("aria-pressed")).toBe("false");

  request.resolve("network");
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");
});

test("연결에 실패하면 입력한 비밀번호는 남기고 가린 채로 둔다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("network");
  render(<LoginForm />);
  await fill(user);
  await user.click(toggle());

  await user.click(screen.getByRole("button", { name: "로그인" }));
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");

  expect(password().value).toBe("secret");
  expect(password().getAttribute("type")).toBe("password");
});

test("로그인 뒤 세션이 없어 폼으로 돌아오면 비밀번호는 가려져 있다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("ok");
  auth.readSession.mockResolvedValue({ status: "signed-out" });
  render(<LoginForm />);
  await fill(user);
  await user.click(toggle());

  await user.click(screen.getByRole("button", { name: "로그인" }));
  await screen.findByText("계정과 비밀번호를 확인하세요.");

  expect(password().getAttribute("type")).toBe("password");
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
});

test("탭은 계정, 비밀번호, 보기 토글, 로그인 순서로 간다", async () => {
  const user = userEvent.setup();
  render(<LoginForm />);
  expect(document.activeElement).toBe(account());

  await user.tab();
  expect(document.activeElement).toBe(password());
  await user.tab();
  expect(document.activeElement).toBe(toggle());
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "로그인" }));
});
