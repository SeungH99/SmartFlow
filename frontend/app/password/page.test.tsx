import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const next = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("next/navigation", () => ({ redirect: next.redirect }));
const session = vi.hoisted(() => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
vi.mock("@/components/password-form", () => ({ PasswordForm: () => null }));
vi.mock("@/components/logout-button", () => ({ LogoutButton: () => null }));

import { SessionUnavailable } from "@/components/page-ui";
import PasswordPage from "./page";

const organizations = [{ id: "org-1", name: "조직", role: "SALES" }];
const active = { status: "active", userId: "5", displayName: "윤민지", organizations, inactiveOrganizationIds: [] };

beforeEach(() => {
  next.redirect.mockClear();
  session.getServerSession.mockReset();
});

describe("비밀번호 변경 페이지(ERP-S13)", () => {
  test("임시 비밀번호 사용자는 셸 없이 [로그아웃]만 있는 화면을 본다", async () => {
    session.getServerSession.mockResolvedValue({ ...active, mustChangePassword: true });
    const element = (await PasswordPage()) as { props: Record<string, any> };
    expect(isValidElement(element)).toBe(true);
    expect(element.props.title).toBe("비밀번호 변경");
    expect(isValidElement(element.props.actions)).toBe(true);
  });

  test("평소 사용자는 첫 화면으로 보낸다", async () => {
    session.getServerSession.mockResolvedValue({ ...active, mustChangePassword: false });
    await expect(PasswordPage()).rejects.toThrow("redirect:/o/org-1/dashboard");
  });

  test("세션이 없으면 로그인으로, 읽지 못하면 다시 불러오기 화면이다", async () => {
    session.getServerSession.mockResolvedValue({ status: "signed-out" });
    await expect(PasswordPage()).rejects.toThrow("redirect:/login");
    session.getServerSession.mockResolvedValue({ status: "unavailable" });
    expect(((await PasswordPage()) as { type: unknown }).type).toBe(SessionUnavailable);
  });
});
