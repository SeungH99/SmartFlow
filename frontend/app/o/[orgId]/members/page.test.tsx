import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const next = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("next/navigation", () => ({ redirect: next.redirect }));
const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
const read = vi.hoisted(() => ({ serverRead: vi.fn() }));
vi.mock("@/lib/server-read", () => read);
vi.mock("@/components/members/members-screen", () => ({ MembersScreen: () => null }));

import { AccessState } from "@/components/access-state";
import MembersPage from "./page";

const row = { user_id: "12", username: "seoyeon.kim", name: "김서연", role: "SALES", department: "영업팀", is_active: true, is_self: false, is_protected: false };

async function open(role: string, search: Record<string, string | string[] | undefined> = {}) {
  session.getWorkspaceMembership.mockResolvedValue({ organization: { id: "org-1", name: "조직", role } });
  return (await MembersPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve(search) } as never)) as {
    type: unknown;
    props: Record<string, any>;
  } | null;
}

beforeEach(() => {
  next.redirect.mockClear();
  session.getWorkspaceMembership.mockReset();
  read.serverRead.mockReset();
});

describe("구성원 페이지(ERP-S12)", () => {
  test("관리자가 아니면 서버에 아무것도 읽지 않고 403 접근 상태가 본문을 대신한다", async () => {
    for (const role of ["SALES", "WAREHOUSE"]) {
      const element = await open(role);
      expect(isValidElement(element)).toBe(true);
      expect(element!.type).toBe(AccessState);
      expect(element!.props).toMatchObject({
        kind: "forbidden",
        href: role === "WAREHOUSE" ? "/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED" : "/o/org-1/orders",
        message: "구성원 관리는 관리자만 할 수 있습니다.",
      });
    }
    expect(read.serverRead).not.toHaveBeenCalled();
  });

  test("관리자는 서버가 첫 쪽을 읽어 초기값으로 넘긴다(50행, 쿠키는 서버 읽기가 넘긴다)", async () => {
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 1, next_cursor: null, previous_cursor: null, results: [row] } });
    const element = await open("ADMIN");
    expect(read.serverRead).toHaveBeenCalledWith("/api/v1/organizations/org-1/members/?page_size=50");
    expect(element!.props.initial.failure).toBeNull();
    expect(element!.props.initial.page.results[0]).toMatchObject({ userId: "12", role: "SALES", department: "영업팀", isSelf: false });
  });

  test("읽기 실패는 오류 상태로 시작한다(화면이 [다시 시도]를 낸다)", async () => {
    read.serverRead.mockResolvedValue({ kind: "unavailable" });
    expect((await open("ADMIN"))!.props.initial).toMatchObject({ page: null, failure: { kind: "unavailable" } });
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: "x" } });
    expect((await open("ADMIN"))!.props.initial).toMatchObject({ page: null, failure: { kind: "shape" } });
  });

  test("API가 주소의 cursor를 400으로 거절하면 cursor를 뺀 주소로 보낸다", async () => {
    read.serverRead.mockResolvedValue({ kind: "problem", problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] } });
    await expect(open("ADMIN", { cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/members");
  });

  test("조직 소속이 아니면(null) 아무것도 그리지 않는다: 레이아웃이 접근 불가 화면을 그린다", async () => {
    session.getWorkspaceMembership.mockResolvedValue(null);
    expect(await MembersPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve({}) } as never)).toBeNull();
    expect(read.serverRead).not.toHaveBeenCalled();
  });
});
