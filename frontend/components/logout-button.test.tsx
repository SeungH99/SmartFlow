import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

const auth = vi.hoisted(() => ({ logout: vi.fn(), readSession: vi.fn() }));
vi.mock("@/lib/auth", () => auth);

import { LogoutButton } from "./logout-button";

beforeEach(() => {
  auth.logout.mockReset();
  auth.readSession.mockReset();
});

test("로그아웃 버튼은 진행 라벨을 겹쳐 두어 폭이 바뀌지 않는다", () => {
  render(<LogoutButton />);
  const button = screen.getByRole("button", { name: "로그아웃" });
  expect(button.getAttribute("type")).toBe("button");
  expect(button.className).toContain("bg-surface-3");
  expect([...button.querySelectorAll("[data-slot='button-label']")].map((cell) => cell.textContent)).toEqual(["로그아웃", "로그아웃 중"]);
  // 감싼 요소는 토큰 유틸리티다(사이드바와 모바일 메뉴 안에서는 오류 알림이 버튼 아래로 흐른다).
  expect(button.parentElement!.className).toContain("grid");
  expect(button.parentElement!.className).toContain("gap-2");
});

test("로그아웃에 실패하면 알림을 알리고 버튼을 다시 쓸 수 있다", async () => {
  const user = userEvent.setup();
  auth.logout.mockResolvedValue("csrf");
  auth.readSession.mockResolvedValue({ status: "active", userId: "user-1", organizations: [] });
  render(<LogoutButton />);
  await user.click(screen.getByRole("button", { name: "로그아웃" }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("로그아웃 요청을 확인하지 못했습니다. 다시 시도하면 보안 정보를 새로 받아옵니다.");
  // 흐름 안에 놓인다. 떠 있지 않다.
  expect(alert.className).not.toContain("absolute");
  expect(screen.getByRole("button", { name: "로그아웃" }).getAttribute("aria-busy")).toBeNull();
});

test("머리글에서는 오류 알림이 버튼 아래 오른쪽 끝에 떠서 레이아웃을 밀지 않는다", async () => {
  const user = userEvent.setup();
  auth.logout.mockResolvedValue("unavailable");
  auth.readSession.mockResolvedValue({ status: "active", userId: "user-1", organizations: [] });
  render(<LogoutButton floatingAlert />);
  const button = screen.getByRole("button", { name: "로그아웃" });
  expect(button.parentElement!.className).toContain("relative");
  await user.click(button);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("로그아웃 상태를 확인하지 못했습니다. 연결을 확인한 후 다시 시도하세요.");
  for (const name of ["absolute", "top-full", "right-0", "mt-2", "w-75", "max-w-[80vw]", "z-popover"]) {
    expect(alert.className.split(/\s+/)).toContain(name);
  }
});
