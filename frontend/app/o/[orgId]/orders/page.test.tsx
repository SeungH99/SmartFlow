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
vi.mock("@/components/orders/orders-screen", () => ({ OrdersScreen: () => null }));

import OrdersPage from "./page";

const summary = {
  id: "o-1",
  order_no: "SO-2026-001281",
  status: "CONFIRMED",
  updated_at: "2026-12-03T02:02:00Z",
  line_count: 2,
  first_product_name: "무광 접시 26cm 화이트",
  total_quantity: 96,
};

async function open(role: string, search: Record<string, string | string[] | undefined>) {
  session.getWorkspaceMembership.mockResolvedValue({ organization: { id: "org-1", name: "조직", role } });
  const element = await OrdersPage({
    params: Promise.resolve({ orgId: "org-1" }),
    searchParams: Promise.resolve(search),
  } as never);
  expect(isValidElement(element)).toBe(true);
  return (element as { props: Record<string, any> }).props;
}

const readPath = () => read.serverRead.mock.calls[0][0] as string;

beforeEach(() => {
  next.redirect.mockClear();
  session.getWorkspaceMembership.mockReset();
  read.serverRead.mockReset();
  read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: 1, next_cursor: null, previous_cursor: null, results: [summary] } });
});

describe("주문 페이지의 창고 담당 필터", () => {
  test("상태가 없는 주소는 출고 대기(확정과 일부 출고) 필터로 보낸다", async () => {
    await expect(open("WAREHOUSE", {})).rejects.toThrow("redirect:/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED");
    expect(read.serverRead).not.toHaveBeenCalled();
  });

  test("상태가 없는 주소를 보내도 q와 cursor는 따라간다", async () => {
    await expect(open("WAREHOUSE", { q: "SO-2026", cursor: "Ab-_9Zz" })).rejects.toThrow("redirect:/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED&q=SO-2026&cursor=Ab-_9Zz");
    next.redirect.mockClear();
    await expect(open("WAREHOUSE", { q: ["a", "b"] })).rejects.toThrow("redirect:/o/org-1/orders?status=CONFIRMED,PARTIALLY_SHIPPED&q=a");
  });

  test.each(["ALL", "DRAFT", "SHIPPED", "CONFIRMED", "PARTIALLY_SHIPPED", "CLOSED", "CONFIRMED,PARTIALLY_SHIPPED"])("주소에 status=%s가 있으면 새로고침해도 그대로 둔다(G12)", async (status) => {
    await expect(open("WAREHOUSE", { status })).resolves.toBeTruthy();
    expect(next.redirect).not.toHaveBeenCalled();
  });

  test("status=ALL은 상태 없이 읽고, 다른 값은 그 상태로 읽는다", async () => {
    await open("WAREHOUSE", { status: "ALL" });
    expect(readPath()).not.toContain("status=");
    read.serverRead.mockClear();
    await open("WAREHOUSE", { status: "SHIPPED" });
    expect(readPath()).toContain("status=SHIPPED");
    // 2.0 I-4: 출고 대기 is the two statuses together; the API gets the pair as it is.
    read.serverRead.mockClear();
    await open("ADMIN", { status: "CONFIRMED,PARTIALLY_SHIPPED" });
    expect(readPath()).toContain("status=CONFIRMED%2CPARTIALLY_SHIPPED");
    read.serverRead.mockClear();
    await open("ADMIN", { status: "CLOSED" });
    expect(readPath()).toContain("status=CLOSED");
  });

  test("상태 이름이 아닌 값은 창고 담당의 처음 필터(출고 대기)로 읽는다", async () => {
    const props = await open("WAREHOUSE", { status: "SHIPPING" });
    expect(props.initialState.filters.status).toBe("CONFIRMED,PARTIALLY_SHIPPED");
    expect(readPath()).toContain("status=CONFIRMED%2CPARTIALLY_SHIPPED");
  });

  test("영업 담당과 관리자는 어떤 주소도 보내지 않고 처음 필터는 전체다", async () => {
    for (const role of ["SALES", "ADMIN"]) {
      const props = await open(role, {});
      expect(props.initialState.filters.status).toBe("ALL");
    }
    expect(next.redirect).not.toHaveBeenCalled();
    expect(readPath()).not.toContain("status=");
  });
});

describe("주문 페이지의 첫 읽기", () => {
  test("주소의 status, q, cursor로 서버가 읽고 결과를 초기값으로 넘긴다", async () => {
    const props = await open("ADMIN", { status: "DRAFT", q: "SO-2026", cursor: "Ab-_9Zz" });
    const path = readPath();
    expect(path).toContain("/api/v1/organizations/org-1/orders/?");
    expect(path).toContain("status=DRAFT");
    expect(path).toContain("q=SO-2026");
    expect(path).toContain("cursor=Ab-_9Zz");
    expect(path).not.toMatch(/[?&]page=/);
    expect(props.initialState).toMatchObject({ search: "SO-2026", cursor: "Ab-_9Zz", filters: { status: "DRAFT" } });
    expect(props.initial.failure).toBeNull();
    expect(props.initial.page.results[0]).toMatchObject({ orderNo: "SO-2026-001281", lineCount: 2, totalQuantity: 96 });
  });

  test("API가 주소의 cursor를 400 /cursor로 거절하면 오류 화면 대신 cursor를 뺀 주소로 보낸다", async () => {
    read.serverRead.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] },
    });
    await expect(open("ADMIN", { status: "DRAFT", q: "SO", cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/orders?status=DRAFT&q=SO");
    next.redirect.mockClear();
    await expect(open("ADMIN", { cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/orders");
    // 창고 담당의 주소는 status=CONFIRMED를 지닌 채 돌아간다.
    next.redirect.mockClear();
    await expect(open("WAREHOUSE", { status: "CONFIRMED", cursor: "Stale-_1" })).rejects.toThrow("redirect:/o/org-1/orders?status=CONFIRMED");
  });

  test("cursor가 없는 주소의 400이나 cursor와 상관없는 400은 보내지 않고 오류 상태로 시작한다", async () => {
    read.serverRead.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] },
    });
    expect((await open("ADMIN", { q: "SO" })).initial.failure).toMatchObject({ kind: "problem" });
    read.serverRead.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/page_size", message: "bad" }] },
    });
    expect((await open("ADMIN", { cursor: "Stale-_1" })).initial.failure).toMatchObject({ kind: "problem" });
    expect(next.redirect).not.toHaveBeenCalled();
  });

  test("읽기가 실패해도 화면을 그리고, 필터를 지킨 채 오류 상태로 시작한다", async () => {
    read.serverRead.mockResolvedValue({ kind: "unavailable" });
    const props = await open("ADMIN", { q: "SO" });
    expect(props.initial.page).toBeNull();
    expect(props.initial.failure).toEqual({ kind: "unavailable" });
    expect(props.initialState.search).toBe("SO");
  });

  test("문제 응답과 읽을 수 없는 본문은 서로 다른 실패로 넘긴다", async () => {
    const problem = { status: 503, code: "STORAGE_BUSY", requestId: "req-9" };
    read.serverRead.mockResolvedValue({ kind: "problem", problem });
    expect((await open("ADMIN", {})).initial.failure).toEqual({ kind: "problem", problem });
    read.serverRead.mockResolvedValue({ kind: "success", status: 200, data: { count: "x" } });
    expect((await open("ADMIN", {})).initial.failure).toEqual({ kind: "shape" });
  });

  test("소속이 없으면 아무것도 읽지 않는다", async () => {
    session.getWorkspaceMembership.mockResolvedValue(null);
    await expect(OrdersPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve({}) } as never)).resolves.toBeNull();
    expect(read.serverRead).not.toHaveBeenCalled();
  });
});
