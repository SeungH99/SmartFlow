import { render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

// 네트워크로 나가는 auth만 바꿔 끼운다. 폼의 동작은 실제 코드로 본다.
const auth = vi.hoisted(() => ({ login: vi.fn(), readSession: vi.fn(), entryPath: vi.fn(() => "/o/org-1/orders"), passwordPath: "/password" }));
vi.mock("@/lib/auth", () => auth);

import { watchShake } from "../tests/shake-watch";
import { LoginForm } from "./login-form";

beforeEach(() => {
  auth.login.mockReset();
  auth.readSession.mockReset();
});

test("임시 비밀번호로 로그인하면 조직 화면이 아니라 비밀번호 변경 화면으로 간다(1.0 기능 5)", async () => {
  const user = userEvent.setup();
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  auth.login.mockResolvedValue("ok");
  auth.readSession.mockResolvedValue({ status: "active", userId: "5", displayName: "윤민지", mustChangePassword: true, organizations: [], inactiveOrganizationIds: [] });
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/password"));
  vi.unstubAllGlobals();
});

test("평소 사용자는 소속에 맞는 첫 화면으로 간다", async () => {
  const user = userEvent.setup();
  const replace = vi.fn();
  vi.stubGlobal("location", { ...window.location, replace });
  auth.login.mockResolvedValue("ok");
  auth.readSession.mockResolvedValue({ status: "active", userId: "5", displayName: "윤민지", mustChangePassword: false, organizations: [], inactiveOrganizationIds: [] });
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/o/org-1/orders"));
  vi.unstubAllGlobals();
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

test("빈 필드 검증은 그 입력을 오류로 표시하되 포커스를 옮기지 않는다", async () => {
  const user = userEvent.setup();
  render(<LoginForm />);

  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(account().getAttribute("aria-invalid")).toBe("true");
  expect(account().getAttribute("aria-describedby")).toBe("login-error");
  // 포커스는 누른 버튼에 그대로 있다(DESIGN Decisions 145).
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "로그인" }));
  expect(auth.login).not.toHaveBeenCalled();

  await user.type(account(), "admin");
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(password().getAttribute("aria-invalid")).toBe("true");
  expect(account().hasAttribute("aria-invalid")).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "로그인" }));
});

test("빈 필드 오류는 assertive 영역이 한 번 읽고, 눈에 보이는 알림은 다시 읽지 않는다", async () => {
  const user = userEvent.setup();
  render(<LoginForm />);
  const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
  expect(region().textContent).toBe("");

  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(region().textContent).toBe("계정을 입력하세요.");
  // 보이는 알림은 같은 문구를 담지만 role="alert"가 아니라서 두 번 읽히지 않는다.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.querySelectorAll("[role=alert], [aria-live=assertive]")).toHaveLength(1);
  expect(document.getElementById("login-error")!.textContent).toContain("계정을 입력하세요.");

  // 같은 문구로 다시 실패해도 새 노드라서 다시 읽는다.
  const first = region().firstElementChild;
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(region().firstElementChild).not.toBe(first);
  expect(region().textContent).toBe("계정을 입력하세요.");

  await user.type(account(), "admin");
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(region().textContent).toBe("비밀번호를 입력하세요.");
});

test("빈 필드는 실패한 제출마다 한 번 흔들리고 다음 실패에서 처음부터 다시 흔들린다", async () => {
  const user = userEvent.setup();
  render(<LoginForm />);
  const shake = watchShake(account());
  // 비밀번호는 입력과 보기 토글이 함께 흔들린다(감싸는 요소가 흔들린다).
  const other = watchShake(password().closest<HTMLElement>("[data-shake]")!);
  expect(other.stop).toBeTypeOf("function");
  expect(password().closest("[data-slot=password-input]")).toBe(password().closest("[data-shake]"));
  expect(toggle().closest("[data-shake]")).toBe(password().closest("[data-shake]"));
  expect(shake.count()).toBe(0);

  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(shake.count()).toBe(1);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(shake.count()).toBe(2);
  // 비어 있지 않은 칸은 흔들리지 않는다.
  expect(other.count()).toBe(0);

  await user.type(account(), "admin");
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(shake.count()).toBe(2);
  expect(other.count()).toBe(1);
});

test("서버 쪽 실패는 그대로 알림이 포커스를 받는다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("invalid");
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  expect(document.activeElement).toBe(await screen.findByRole("alert"));
  expect(document.querySelector("[aria-live=assertive]")!.textContent).toBe("");
});

test("연결 실패도 알림이 포커스를 받는다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue("network");
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));

  expect(document.activeElement).toBe(await screen.findByRole("alert"));
});

test("요청 제한(429 RATE_LIMITED)은 서버의 설명과 안내를 보이고 인증 실패 문구와 도움말은 보이지 않는다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue({
    kind: "rate-limited",
    title: "요청이 너무 많습니다",
    detail: "짧은 시간에 요청이 너무 많아 잠시 제한했습니다.",
    recovery: "잠시 뒤 다시 시도하세요.",
  });
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  const alert = await screen.findByRole("alert");

  expect(alert.querySelector("p")!.textContent).toBe("요청이 너무 많습니다");
  expect(alert.textContent).toContain("짧은 시간에 요청이 너무 많아 잠시 제한했습니다. 잠시 뒤 다시 시도하세요.");
  expect(screen.queryByText("계정 또는 비밀번호가 맞지 않습니다")).toBeNull();
  expect(screen.queryByText("비밀번호를 다시 입력하세요.")).toBeNull();
  expect(screen.queryByText("연결 상태를 확인한 후 다시 시도하세요.")).toBeNull();
  expect(screen.queryByText("보안을 위해 비밀번호를 지웠습니다.")).toBeNull();
  expect(document.activeElement).toBe(alert);
});

test("요청 제한이어도 입력한 비밀번호는 남기고 가린 채로 두며 다시 시도할 수 있다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValueOnce({ kind: "rate-limited", detail: "d", recovery: "r" }).mockResolvedValueOnce("network");
  render(<LoginForm />);
  await fill(user);
  await user.click(toggle());

  await user.click(screen.getByRole("button", { name: "로그인" }));
  await screen.findByText("d r");

  expect(password().value).toBe("secret");
  expect(password().getAttribute("type")).toBe("password");
  expect(account().value).toBe("admin");
  expect(password().getAttribute("aria-describedby")).toBeNull();

  await user.click(screen.getByRole("button", { name: "로그인" }));
  await screen.findByText("연결 상태를 확인한 후 다시 시도하세요.");
  expect(auth.login).toHaveBeenCalledTimes(2);
});

test("요청 제한의 본문이 문구를 싣지 않으면 기본 문구를 보인다", async () => {
  const user = userEvent.setup();
  auth.login.mockResolvedValue({ kind: "rate-limited" });
  render(<LoginForm />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "로그인" }));
  const alert = await screen.findByRole("alert");

  expect(alert.querySelector("p")!.textContent).toBe("요청이 너무 많습니다");
  expect(alert.textContent).toContain("잠시 뒤 다시 시도하세요.");
});
