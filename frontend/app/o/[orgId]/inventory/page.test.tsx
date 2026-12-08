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
  next.redirect.mockClear();
  session.getWorkspaceMembership.mockReset();
  read.serverRead.mockReset();
});

describe("재고 페이지의 첫 읽기", () => {
  test("주소의 sku, stock_state, cursor로 서버가 읽고 결과를 초기값으로 넘긴다", async () => {
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 1, next_cursor: null, previous_cursor: null, results: [balance] } });
    const props = await open({ sku: "TWL", stock_state: "AVAILABLE", cursor: "Ab-_9Zz" });
    const path = read.serverRead.mock.calls[0][0] as string;
    expect(path).toContain("/api/v1/organizations/org-1/stock-balances/?");
    expect(path).toContain("sku=TWL");
    expect(path).toContain("stock_state=AVAILABLE");
    expect(path).toContain("cursor=Ab-_9Zz");
    expect(path).not.toMatch(/[?&]page=/);
    expect(props.initialState).toMatchObject({ search: "TWL", cursor: "Ab-_9Zz", filters: { stock_state: "AVAILABLE" } });
    expect(props.initial.failure).toBeNull();
    expect(props.initial.page.results[0]).toMatchObject({ onHand: 10, reserved: 2, available: 8 });
  });

  test("API가 주소의 cursor를 400 /cursor로 거절하면 오류 화면 대신 cursor를 뺀 주소로 보낸다", async () => {
    const rejected = {
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] },
    };
    read.serverRead.mockResolvedValue(rejected);
    await expect(open({ sku: "TWL", product: "p-1", cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/inventory?sku=TWL&product=p-1");
    next.redirect.mockClear();
    await expect(open({ cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/inventory");
    expect(next.redirect).toHaveBeenCalledWith("/o/org-1/inventory");
  });

  test("cursor가 없거나 읽을 수 없는 모양이면 400이어도 보내지 않고 오류 상태로 시작한다(되돌이 방지)", async () => {
    read.serverRead.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] },
    });
    expect((await open({ sku: "TWL" })).initial.failure).toMatchObject({ kind: "problem" });
    // 모양이 틀린 값은 주소 해석에서 이미 첫 쪽이므로 cursor 없이 읽는다.
    await open({ cursor: "a b" });
    expect(read.serverRead.mock.calls.at(-1)![0]).not.toContain("cursor");
    expect(next.redirect).not.toHaveBeenCalled();
  });

  test("cursor와 상관없는 400은 그대로 오류 상태다", async () => {
    read.serverRead.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/stock_state", message: "bad" }] },
    });
    expect((await open({ cursor: "Stale-_1" })).initial.failure).toMatchObject({ kind: "problem" });
    expect(next.redirect).not.toHaveBeenCalled();
  });

  test("?product= 는 행 선택으로 넘기고, 없으면 null이다", async () => {
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 0, next_cursor: null, previous_cursor: null, results: [] } });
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
