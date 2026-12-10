import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn(), getServerSession: vi.fn() }));
vi.mock("@/lib/server-session", () => session);

import WorkspaceLayout from "@/app/o/[orgId]/layout";
import WorkspaceTemplate from "@/app/o/[orgId]/template";
import { OrganizationRevoked } from "@/components/access-state";
import { SessionUnavailable } from "@/components/page-ui";
import { WorkspaceShell } from "./workspace-shell";

test("template.tsx는 본문 래퍼에만 page-enter를 건다", () => {
  render(<WorkspaceTemplate><p>본문</p></WorkspaceTemplate>);
  const wrapper = screen.getByText("본문").parentElement!;
  expect(wrapper.className.split(/\s+/)).toContain("page-enter");
});

test("page-enter는 셸에 걸려 있지 않다: 내비와 머리글은 움직이지 않는다", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const file of ["./workspace-shell.tsx", "./navigation.tsx", "./rail.tsx", "./drawer.tsx", "../../app/o/[orgId]/layout.tsx"]) {
    expect(read(file), file).not.toContain("page-enter");
  }
  expect(read("../../app/o/[orgId]/template.tsx")).toContain("page-enter");
});

test("레이아웃은 세션에서 읽은 소속을 셸에 넘긴다", async () => {
  session.getWorkspaceMembership.mockResolvedValue({
    organization: { id: "org-1", name: "한빛리빙(가상)", role: "SALES" },
    canSwitch: true,
    userId: "user-1",
    displayName: "김서연",
  });
  const element = await WorkspaceLayout({ children: <p>본문</p>, params: Promise.resolve({ orgId: "org-1" }) } as never);
  expect(session.getWorkspaceMembership).toHaveBeenCalledWith("org-1");
  expect(element.type).toBe(WorkspaceShell);
  expect(element.props).toMatchObject({ canSwitch: true, userId: "user-1", displayName: "김서연", organization: { role: "SALES" } });
});

test("이 조직의 소속이 비활성이면 셸 없이 「이 조직에 접근할 수 없습니다」다(D4)", async () => {
  session.getWorkspaceMembership.mockResolvedValue(null);
  session.getServerSession.mockResolvedValue({ status: "active", organizations: [], inactiveOrganizationIds: ["org-1"] });
  const element = await WorkspaceLayout({ children: <p>본문</p>, params: Promise.resolve({ orgId: "org-1" }) } as never);
  expect(element.type).toBe(OrganizationRevoked);
});

test("세션을 읽지 못하면 셸 없이 다시 불러오기 화면이다", async () => {
  session.getWorkspaceMembership.mockResolvedValue(null);
  session.getServerSession.mockResolvedValue({ status: "unavailable" });
  const element = await WorkspaceLayout({ children: <p>본문</p>, params: Promise.resolve({ orgId: "org-1" }) } as never);
  expect(element.type).toBe(SessionUnavailable);
});
