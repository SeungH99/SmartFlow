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
  await screen.findByText("계정 또는 비밀번호가 맞지 않습니다");

  expect(password().value).toBe("");
  expect(password().getAttribute("type")).toBe("password");
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(account().value).toBe("admin");
});

test("인증에 실패하면 시안의 알림(제목과 본문)과 비밀번호 도움말을 보인다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("invalid");
  render(<LoginForm />);
  await fill(user);
  expect(screen.queryByText("보안을 위해 비밀번호를 지웠습니다.")).toBeNull();

  await user.click(screen.getByRole("button", { name: "로그인" }));
  const alert = await screen.findByRole("alert");

  // 폼 위에 놓이고 제목과 본문이 따로 있다.
  expect(alert.querySelector("p")!.textContent).toBe("계정 또는 비밀번호가 맞지 않습니다");
  expect(alert.textContent).toContain("비밀번호를 다시 입력하세요.");
  expect(alert.compareDocumentPosition(document.querySelector("form")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const help = screen.getByText("보안을 위해 비밀번호를 지웠습니다.");
  expect(help.className).toContain("text-subtle");
  expect(password().getAttribute("aria-describedby")).toBe("password-help");
  expect(help.id).toBe("password-help");
  // 인증 실패에서는 알림이 포커스를 받는다(DESIGN InlineAlert, 시안 7번). 비밀번호는 지워지고 입력 테두리는 중립이다.
  expect(alert.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(alert);
  expect(password().value).toBe("");
  expect(account().hasAttribute("aria-invalid")).toBe(false);
  expect(password().hasAttribute("aria-invalid")).toBe(false);
  expect(account().getAttribute("aria-describedby")).toBeNull();
});

test("연결 실패에는 본문과 도움말이 없다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("network");
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  const alert = await screen.findByRole("alert");

  expect(alert.textContent).toBe("연결 상태를 확인한 후 다시 시도하세요.");
  expect(screen.queryByText("보안을 위해 비밀번호를 지웠습니다.")).toBeNull();
  expect(password().getAttribute("aria-describedby")).toBeNull();
});

test("빈 폼에는 오류가 없고 필수 표시와 비밀번호 안내가 있다", () => {
  render(<LoginForm />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(account());

  // 보이는 "필수"는 이름에서 빠지고(입력의 required가 알린다) 라벨 뒤에 subtle 400으로 붙는다.
  const marker = document.querySelector("label[for='username'] span")!;
  expect(marker.textContent).toBe("필수");
  expect(marker.getAttribute("aria-hidden")).toBe("true");
  expect(marker.className).toContain("text-subtle");
  expect(marker.className).toContain("font-normal");
  expect(screen.getByRole("textbox", { name: "계정" })).toBe(account());
  expect(account().required).toBe(true);
  expect(password().required).toBe(true);
  expect(account().getAttribute("autocomplete")).toBe("username");
  expect(password().getAttribute("autocomplete")).toBe("current-password");

  const note = screen.getByText("비밀번호를 잊었으면 관리자에게 초기화를 요청하세요.");
  expect(note.className).toContain("text-muted");
  expect(note.className).toContain("text-caption");
  expect(note.closest("form")).not.toBeNull();
  expect(screen.getByRole("button", { name: "로그인" }).className.split(/\s+/)).toEqual(expect.arrayContaining(["w-full", "min-h-11", "bg-accent"]));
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
  await screen.findByText("계정 또는 비밀번호가 맞지 않습니다");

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

test("빈 필드 검증은 그 입력을 오류로 표시하고 포커스를 준다", async () => {
  const user = userEvent.setup();
  render(<LoginForm />);

  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(account().getAttribute("aria-invalid")).toBe("true");
  expect(account().getAttribute("aria-describedby")).toBe("login-error");
  expect(document.activeElement).toBe(account());
  expect(auth.login).not.toHaveBeenCalled();

  await user.type(account(), "admin");
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(password().getAttribute("aria-invalid")).toBe("true");
  expect(account().hasAttribute("aria-invalid")).toBe(false);
  expect(document.activeElement).toBe(password());
});

test("연결 실패도 알림이 포커스를 받는다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("network");
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));

  expect(document.activeElement).toBe(await screen.findByRole("alert"));
});
