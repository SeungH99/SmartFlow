import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

const action = vi.hoisted(() => ({ setTheme: vi.fn() }));
vi.mock("@/lib/theme-actions", () => action);

import type { ThemeChoice } from "@/lib/theme";
import { ThemeButton, ThemeProvider } from "./theme-menu";

const root = document.documentElement;

// 서버가 쿠키를 쓴 뒤 레이아웃을 새로 그려 ThemeProvider의 값을 바꾸는 것을 흉내 낸다.
function Server({ initial = "system" }: { initial?: ThemeChoice }) {
  const [served, setServed] = useState<ThemeChoice>(initial);
  action.setTheme.mockImplementation(async (choice: ThemeChoice) => {
    setServed(choice);
  });
  return <ThemeProvider value={served}><ThemeButton /></ThemeProvider>;
}

beforeEach(() => {
  action.setTheme.mockReset();
  action.setTheme.mockResolvedValue(undefined);
  root.removeAttribute("data-theme");
});

describe("테마 아이콘 버튼", () => {
  test("ghost 아이콘 버튼이고 aria-label이 현재 값을 말하며 메뉴를 연다", async () => {
    const user = userEvent.setup();
    render(<ThemeProvider value="dark"><ThemeButton /></ThemeProvider>);
    const button = screen.getByRole("button", { name: "테마: 다크" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.querySelector("svg[data-slot='icon']")).not.toBeNull();
    expect(button.textContent).toBe("");

    await user.click(button);
    const menu = screen.getByRole("menu");
    expect([...menu.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent)).toEqual(["시스템", "다크", "라이트"]);
    expect(screen.getByRole("menuitemradio", { name: "다크" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("menuitem", { name: "로그아웃" })).toBeNull();
    expect(menu.getAttribute("data-side")).toBe("bottom");
    expect(menu.getAttribute("data-align")).toBe("end");
  });

  test("서버가 준 값이 없으면 시스템이다", () => {
    render(<ThemeButton />);
    expect(screen.getByRole("button", { name: "테마: 시스템" })).not.toBeNull();
  });

  test.each([["light", "라이트"], ["dark", "다크"], ["system", "시스템"]] as const)("%s를 고르면 서버 액션을 부르고 체크와 라벨이 따라온다", async (choice, label) => {
    const user = userEvent.setup();
    render(<Server initial={choice === "system" ? "light" : "system"} />);
    await user.click(screen.getByRole("button", { name: /^테마:/ }));
    await user.click(screen.getByRole("menuitemradio", { name: label }));
    expect(action.setTheme).toHaveBeenCalledExactlyOnceWith(choice);
    await waitFor(() => expect(screen.getByRole("button", { name: `테마: ${label}` })).not.toBeNull());

    await user.click(screen.getByRole("button", { name: `테마: ${label}` }));
    expect(screen.getByRole("menuitemradio", { name: label }).getAttribute("aria-checked")).toBe("true");
  });

  test("고르는 즉시 <html data-theme>이 바뀌고(새로고침 없음) 시스템은 속성을 뺀다", async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    action.setTheme.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<ThemeProvider value="system"><ThemeButton /></ThemeProvider>);

    await user.click(screen.getByRole("button", { name: "테마: 시스템" }));
    await user.click(screen.getByRole("menuitemradio", { name: "라이트" }));
    // 서버 응답 전이다.
    expect(root.getAttribute("data-theme")).toBe("light");
    expect(await screen.findByRole("button", { name: "테마: 라이트" })).not.toBeNull();
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "테마: 시스템" })).not.toBeNull());

    // 끝나지 않는 액션이 남으면 React가 뒤의 전환을 묶어 막으므로 이 뒤는 바로 끝나는 액션을 쓴다.
    action.setTheme.mockResolvedValue(undefined);
    root.setAttribute("data-theme", "dark");
    render(<ThemeProvider value="dark"><ThemeButton /></ThemeProvider>);
    await user.click(screen.getAllByRole("button", { name: "테마: 다크" })[0]);
    await user.click(screen.getByRole("menuitemradio", { name: "시스템" }));
    expect(root.hasAttribute("data-theme")).toBe(false);
  });

  test("액션이 실패하면 속성과 체크를 서버 값으로 되돌린다", async () => {
    const user = userEvent.setup();
    action.setTheme.mockRejectedValue(new Error("network"));
    root.setAttribute("data-theme", "dark");
    render(<ThemeProvider value="dark"><ThemeButton /></ThemeProvider>);
    await user.click(screen.getByRole("button", { name: "테마: 다크" }));
    await user.click(screen.getByRole("menuitemradio", { name: "라이트" }));
    await waitFor(() => expect(root.getAttribute("data-theme")).toBe("dark"));
    // 메뉴가 닫히는 동안 Radix가 나머지를 aria-hidden으로 가리므로 hidden: true로 찾는다.
    expect(await screen.findByRole("button", { name: "테마: 다크", hidden: true })).not.toBeNull();
  });

  test("이미 고른 값을 다시 고르면 서버 액션을 부르지 않는다", async () => {
    const user = userEvent.setup();
    render(<ThemeProvider value="light"><ThemeButton /></ThemeProvider>);
    await user.click(screen.getByRole("button", { name: "테마: 라이트" }));
    await user.click(screen.getByRole("menuitemradio", { name: "라이트" }));
    expect(action.setTheme).not.toHaveBeenCalled();
  });
});

describe("빠르게 두 번 고르기", () => {
  type Call = { choice: string; succeed: () => void; fail: () => void };
  let setServed: (choice: ThemeChoice) => void = () => {};
  let calls: Call[] = [];

  // 서버 액션을 직접 끝내거나 실패시킨다. 성공하면 서버가 새로 그린 값(Provider의 value)이 바뀐다.
  function Controlled() {
    const [served, set] = useState<ThemeChoice>("system");
    setServed = set;
    return <ThemeProvider value={served}><ThemeButton /></ThemeProvider>;
  }
  beforeEach(() => {
    calls = [];
    action.setTheme.mockImplementation((choice: string) => new Promise<void>((resolve, reject) => {
      calls.push({ choice, succeed: () => { setServed(choice as ThemeChoice); resolve(); }, fail: () => reject(new Error("network")) });
    }));
  });

  async function pickTwice(user: ReturnType<typeof userEvent.setup>) {
    render(<Controlled />);
    await user.click(screen.getByRole("button", { name: "테마: 시스템" }));
    await user.click(screen.getByRole("menuitemradio", { name: "라이트" }));
    await user.click(await screen.findByRole("button", { name: "테마: 라이트", hidden: true }));
    await user.click(screen.getByRole("menuitemradio", { name: "다크" }));
    expect(calls.map((call) => call.choice)).toEqual(["light", "dark"]);
    expect(root.getAttribute("data-theme")).toBe("dark");
  }

  test("라이트는 저장되고 뒤의 다크가 실패하면 <html>과 라벨이 서버에 저장된 라이트로 끝난다", async () => {
    const user = userEvent.setup();
    await pickTwice(user);
    await act(async () => calls[0].succeed());
    await act(async () => calls[1].fail());
    await waitFor(() => expect(root.getAttribute("data-theme")).toBe("light"));
    expect(await screen.findByRole("button", { name: "테마: 라이트", hidden: true })).not.toBeNull();
  });

  test("앞의 선택이 늦게 실패해도 뒤의 선택을 덮지 않는다", async () => {
    const user = userEvent.setup();
    await pickTwice(user);
    await act(async () => calls[1].succeed());
    await act(async () => calls[0].fail());
    expect(root.getAttribute("data-theme")).toBe("dark");
    expect(await screen.findByRole("button", { name: "테마: 다크", hidden: true })).not.toBeNull();
  });

  test("둘 다 실패하면 처음 서버 값(시스템)으로 돌아간다", async () => {
    const user = userEvent.setup();
    await pickTwice(user);
    await act(async () => calls[0].fail());
    await act(async () => calls[1].fail());
    await waitFor(() => expect(root.hasAttribute("data-theme")).toBe(false));
    expect(await screen.findByRole("button", { name: "테마: 시스템", hidden: true })).not.toBeNull();
  });
});
