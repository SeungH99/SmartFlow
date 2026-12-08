import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
const read = vi.hoisted(() => ({ serverRead: vi.fn() }));
vi.mock("@/lib/server-read", () => read);
vi.mock("@/components/inventory/inventory-screen", () => ({ InventoryScreen: () => null }));

import InventoryPage from "./page";

const balance = {
  product: { id: "p-1", sku: "TWL-4001", name: "수건" },
  on_hand: 10,
  reserved: 2,
  available: 8,
  updated_at: "2026-12-08T05:00:00Z",
};

async function open(search: Record<string, string | string[] | undefined> = {}) {
  session.getWorkspaceMembership.mockResolvedValue({ organization: { id: "org-1", name: "조직", role: "ADMIN" } });
  const element = await InventoryPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve(search) } as never);
  expect(isValidElement(element)).toBe(true);
  return (element as { props: Record<string, any> }).props;
}

beforeEach(() => {
  session.getWorkspaceMembership.mockReset();
  read.serverRead.mockReset();
});

describe("재고 페이지의 첫 읽기", () => {
  test("주소의 sku, stock_state, page로 서버가 읽고 결과를 초기값으로 넘긴다", async () => {
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 1, next: null, previous: null, results: [balance] } });
    const props = await open({ sku: "TWL", stock_state: "AVAILABLE", page: "2" });
    const path = read.serverRead.mock.calls[0][0] as string;
    expect(path).toContain("/api/v1/organizations/org-1/stock-balances/?");
    expect(path).toContain("sku=TWL");
    expect(path).toContain("stock_state=AVAILABLE");
    expect(path).toContain("page=2");
    expect(props.initialState).toMatchObject({ search: "TWL", page: 2, filters: { stock_state: "AVAILABLE" } });
    expect(props.initial.failure).toBeNull();
    expect(props.initial.page.results[0]).toMatchObject({ onHand: 10, reserved: 2, available: 8 });
  });

  test("?product= 는 행 선택으로 넘기고, 없으면 null이다", async () => {
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 0, next: null, previous: null, results: [] } });
    expect((await open({ product: "p-1" })).productId).toBe("p-1");
    expect((await open({})).productId).toBeNull();
  });

  test("읽기가 실패해도 화면을 그리고, 필터를 지킨 채 오류 상태로 시작한다", async () => {
    read.serverRead.mockResolvedValue({ kind: "unavailable" });
    const props = await open({ sku: "TWL" });
    expect(props.initial.page).toBeNull();
    expect(props.initial.failure).toEqual({ kind: "unavailable" });
    expect(props.initialState.search).toBe("TWL");
  });

  test("문제 응답과 읽을 수 없는 본문은 서로 다른 실패로 넘긴다", async () => {
    read.serverRead.mockResolvedValueOnce({ kind: "problem", problem: { status: 500, code: "INTERNAL_ERROR" } });
    expect((await open()).initial.failure).toMatchObject({ kind: "problem", problem: { status: 500 } });
    read.serverRead.mockResolvedValueOnce({ kind: "success", status: 200, data: { nope: true } });
    expect((await open()).initial.failure).toEqual({ kind: "shape" });
  });

  test("소속을 확인하지 못하면 아무것도 읽지 않는다", async () => {
    session.getWorkspaceMembership.mockResolvedValue(null);
    const element = await InventoryPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve({}) } as never);
    expect(element).toBeNull();
    expect(read.serverRead).not.toHaveBeenCalled();
  });
});
