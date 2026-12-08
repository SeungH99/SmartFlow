import { beforeEach, describe, expect, test, vi } from "vitest";

const next = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));
vi.mock("next/navigation", () => ({ redirect: next.redirect }));
const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
vi.mock("@/components/app-shell/page-head", () => ({ PageHead: () => null }));

import OrdersPage from "./page";

function open(role: string, search: Record<string, string | string[] | undefined>) {
  session.getWorkspaceMembership.mockResolvedValue({ organization: { id: "org-1", name: "조직", role } });
  return OrdersPage({
    params: Promise.resolve({ orgId: "org-1" }),
    searchParams: Promise.resolve(search),
  } as never);
}

beforeEach(() => {
  next.redirect.mockClear();
  session.getWorkspaceMembership.mockReset();
});

describe("주문 페이지의 창고 담당 필터", () => {
  test("상태가 없는 주소는 확정 필터로 보낸다", async () => {
    await expect(open("WAREHOUSE", {})).rejects.toThrow("redirect:/o/org-1/orders?status=CONFIRMED");
  });

  test.each(["ALL", "DRAFT", "SHIPPED", "CONFIRMED"])("주소에 status=%s가 있으면 새로고침해도 그대로 둔다(G12)", async (status) => {
    await expect(open("WAREHOUSE", { status })).resolves.toBeTruthy();
    expect(next.redirect).not.toHaveBeenCalled();
  });

  test("영업 담당과 관리자는 어떤 주소도 보내지 않는다", async () => {
    for (const role of ["SALES", "ADMIN"]) {
      await expect(open(role, {})).resolves.toBeTruthy();
    }
    expect(next.redirect).not.toHaveBeenCalled();
  });
});
