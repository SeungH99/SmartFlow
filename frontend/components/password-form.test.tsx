import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const auth = vi.hoisted(() => ({ changePassword: vi.fn(), readSession: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), ...auth }));

import { watchShake } from "../tests/shake-watch";
import { PasswordForm } from "./password-form";

const organizations = [{ id: "org-1", name: "한빛리빙(가상)", role: "SALES" as const }];
const replace = vi.fn();

beforeEach(() => {
  auth.changePassword.mockReset();
  auth.readSession.mockReset().mockResolvedValue({
    status: "active", userId: "5", displayName: "윤민지", mustChangePassword: false, organizations, inactiveOrganizationIds: [],
  });
  replace.mockReset();
  vi.stubGlobal("location", { ...window.location, replace });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const current = () => screen.getByLabelText(/^현재 비밀번호\(임시\)/) as HTMLInputElement;
const next = () => screen.getByLabelText(/^새 비밀번호 \S*필수/) as HTMLInputElement;
const confirm = () => screen.getByLabelText(/^새 비밀번호 확인/) as HTMLInputElement;
const submit = () => screen.getByRole("button", { name: /비밀번호 변경|변경 중/ });

async function fill(user: ReturnType<typeof userEvent.setup>, values: { current?: string; next?: string; confirm?: string }) {
  if (values.current) await user.type(current(), values.current);
  if (values.next) await user.type(next(), values.next);
  if (values.confirm) await user.type(confirm(), values.confirm);
}

describe("ERP-S13 비밀번호 변경", () => {
  test("explains why only this screen works, puts the focus on the current password and has one full-width accent button", () => {
    render(<PasswordForm />);
    expect(screen.getByText("임시 비밀번호로 로그인했습니다")).toBeTruthy();
    expect(screen.getByText("새 비밀번호를 정하면 업무 화면으로 이동합니다. 그전에는 이 화면만 쓸 수 있습니다.")).toBeTruthy();
    expect(document.activeElement).toBe(current());
    expect([current(), next(), confirm()].map((input) => input.getAttribute("autocomplete"))).toEqual(["current-password", "new-password", "new-password"]);
    expect([current(), next(), confirm()].map((input) => input.type)).toEqual(["password", "password", "password"]);
    expect(submit().className).toContain("bg-accent");
    expect(submit().className).toContain("w-full");
    expect(screen.getAllByRole("button", { name: "비밀번호 보기" })).toHaveLength(3);
  });

  test("empty fields send nothing, keep the focus on the button, mark the fields and shake the empty ones", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);
    const shake = watchShake(next().closest("[data-shake]")!);
    submit().focus();
    await user.click(submit());

    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(submit());
    expect(screen.getByText("현재 비밀번호를 입력하세요")).toBeTruthy();
    expect(screen.getByText("새 비밀번호를 입력하세요")).toBeTruthy();
    expect(screen.getByText("새 비밀번호를 한 번 더 입력하세요")).toBeTruthy();
    expect(current().getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("[data-slot=validation-live]")!.textContent).toContain("현재 비밀번호를 입력하세요");
    expect(shake.count()).toBe(1);
    shake.stop();
  });

  test("a different confirmation is a field error and is never sent", async () => {
    const user = userEvent.setup();
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5922" });
    await user.click(submit());
    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(screen.getAllByText("새 비밀번호가 서로 다릅니다").length).toBeGreaterThan(0);
    expect(document.getElementById(confirm().getAttribute("aria-describedby")!)!.textContent).toBe("새 비밀번호가 서로 다릅니다");
    expect(confirm().getAttribute("aria-invalid")).toBe("true");
    expect(current().value).toBe("k7Qd-3mXv-9Rtc");
  });

  test("a good change sends the current and the new password, locks while sending, then goes to the first screen without a toast", async () => {
    const user = userEvent.setup();
    let release: (value: unknown) => void = () => {};
    auth.changePassword.mockReturnValue(new Promise((resolve) => (release = resolve)));
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());

    expect(auth.changePassword).toHaveBeenCalledWith("k7Qd-3mXv-9Rtc", "Fresh-Pass-5921");
    await waitFor(() => expect(current().readOnly).toBe(true));
    expect(screen.getByRole("button", { name: /변경 중/ }).getAttribute("aria-busy")).toBe("true");
    release({ kind: "ok" });
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/o/org-1/dashboard"));
    // 알림은 화면 위의 안내 하나뿐이다(성공 토스트나 알림을 따로 띄우지 않는다).
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  test("a session that still needs a change stays on the password screen", async () => {
    const user = userEvent.setup();
    auth.changePassword.mockResolvedValue({ kind: "ok" });
    auth.readSession.mockResolvedValue({ status: "signed-out" });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
  });

  test("a wrong current password after a lost answer: the session no longer needs a change, so it says the password is already changed and goes to the first screen", async () => {
    const user = userEvent.setup();
    auth.changePassword.mockResolvedValueOnce({ kind: "unavailable" });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());
    await screen.findByText("변경 결과를 확인하지 못했습니다");

    // 서버에서는 바뀌었다: 같은 입력을 다시 보내면 옛 임시 비밀번호가 틀렸다는 답이 오고, 세션은 변경 대기가 아니다.
    auth.changePassword.mockResolvedValueOnce({ kind: "wrong-current" });
    await user.click(submit());

    expect(await screen.findByText("비밀번호는 이미 바뀌었습니다")).toBeTruthy();
    expect(screen.queryByText("현재 비밀번호가 맞지 않습니다")).toBeNull();
    expect(screen.getByText("앞서 보낸 요청이 처리됐습니다. 업무 화면으로 이동합니다.")).toBeTruthy();
    expect(current().readOnly).toBe(true);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/o/org-1/dashboard"), { timeout: 3000 });
  });

  test("a wrong current password is a danger alert with the server's request id and a field error, the focus goes to the alert and the input is kept", async () => {
    const user = userEvent.setup();
    // 세션은 아직 변경 대기이므로 정말 틀린 것이다.
    auth.readSession.mockResolvedValue({
      status: "active", userId: "5", displayName: "윤민지", mustChangePassword: true, organizations, inactiveOrganizationIds: [],
    });
    auth.changePassword.mockResolvedValue({ kind: "wrong-current", requestId: "req-7" });
    render(<PasswordForm />);
    await fill(user, { current: "wrong", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());

    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot=wrong-current-alert]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("현재 비밀번호가 맞지 않습니다");
    expect(alert.textContent).toContain("임시 비밀번호를 다시 확인해 입력하세요. 잃어버렸다면 관리자에게 재설정을 요청하세요.");
    expect(alert.textContent).toContain("req-7");
    expect(alert.textContent).toContain("INVALID_CURRENT_PASSWORD");
    expect(screen.getByText("현재 비밀번호를 다시 입력하세요")).toBeTruthy();
    expect(document.activeElement).toBe(alert);
    expect([current().value, next().value, confirm().value]).toEqual(["wrong", "Fresh-Pass-5921", "Fresh-Pass-5921"]);
    // 다시 고치면 칸 오류는 사라지고 다시 보낼 수 있다.
    await user.type(current(), "x");
    expect(screen.queryByText("현재 비밀번호를 다시 입력하세요")).toBeNull();
    expect(submit().hasAttribute("disabled")).toBe(false);
  });

  test("a public demo account is told it cannot change its password, with the server's words", async () => {
    const user = userEvent.setup();
    auth.changePassword.mockResolvedValue({ kind: "protected", message: "모두가 함께 쓰는 공개 데모 계정이라 바꿀 수 없습니다." });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot=demo-account-alert]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("공개 데모 계정은 바꿀 수 없습니다");
    expect(alert.textContent).toContain("모두가 함께 쓰는 공개 데모 계정이라 바꿀 수 없습니다.");
    expect(alert.textContent).toContain("DEMO_ACCOUNT_PROTECTED");
  });

  test("a new password the server refuses shows the server's sentence on the new password field", async () => {
    const user = userEvent.setup();
    auth.changePassword.mockResolvedValue({ kind: "invalid", message: "비밀번호는 10자 이상이어야 합니다." });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "short1!", confirm: "short1!" });
    await user.click(submit());
    expect(await screen.findByText("비밀번호는 10자 이상이어야 합니다.")).toBeTruthy();
    expect(next().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(next());
    expect(next().value).toBe("short1!");
  });

  test("no answer: it says the result is unknown and lets the same input be sent again", async () => {
    const user = userEvent.setup();
    auth.changePassword.mockResolvedValueOnce({ kind: "unavailable" });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());
    expect(await screen.findByText("변경 결과를 확인하지 못했습니다")).toBeTruthy();
    expect(screen.getByText(/이미 바뀌었다면 새 비밀번호로 다시 로그인하세요/)).toBeTruthy();
    expect(current().readOnly).toBe(false);
    auth.changePassword.mockResolvedValueOnce({ kind: "ok" });
    await user.click(submit());
    await waitFor(() => expect(replace).toHaveBeenCalled());
  });

  test("passwords are never kept in the browser storage", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    auth.changePassword.mockResolvedValue({ kind: "unavailable" });
    render(<PasswordForm />);
    await fill(user, { current: "k7Qd-3mXv-9Rtc", next: "Fresh-Pass-5921", confirm: "Fresh-Pass-5921" });
    await user.click(submit());
    await screen.findByText("변경 결과를 확인하지 못했습니다");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toMatch(/k7Qd|Fresh-Pass/);
  });
});
