import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { poReceiptFlashKey } from "@/lib/purchasing";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { PoReceiptForm } from "./po-receipt-form";

// 2.0 I-7 ERP-S04 발주에서 입고 (SB-ERP-S04-1440-from-po, -from-po-states, -390-from-po).
const orgId = "org-1";
const userId = "user-1";
const poPath = `/api/v1/organizations/${orgId}/purchase-orders/po-1/`;
const receiptPath = `/api/v1/organizations/${orgId}/receipts/`;
const actor = { user_id: "u-1", display_name: "박도윤" };

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-7b44e05a", ...extra } } as ApiResult;
}

function rawLine(n: number, sku: string, quantity: number, unitCost: number, received: number) {
  return {
    id: `l-${n}`,
    product: { id: `p-${n}`, sku, name: `상품 ${n}` },
    quantity,
    unit_cost: unitCost,
    line_amount: quantity * unitCost,
    received_quantity: received,
    remaining_quantity: quantity - received,
  };
}

function po(over: Record<string, unknown> = {}) {
  return {
    id: "po-1",
    po_no: "PO-2026-000035",
    status: "PARTIALLY_RECEIVED",
    version: 5,
    supplier: { id: "s-1", name: "한결도매(가상)", is_active: true },
    note: null,
    lines: [rawLine(1, "CNT-GLS-1L", 300, 3500, 150), rawLine(2, "BOX-STR-500", 200, 2900, 0), rawLine(3, "TWL-4080-GY", 400, 6200, 400)],
    total_amount: 3_000_000,
    created_at: "2026-12-12T00:10:00Z",
    created_by: actor,
    updated_at: "2026-12-12T00:12:00Z",
    ordered_at: "2026-12-12T01:00:00Z",
    ordered_by: actor,
    cancelled_at: null,
    cancelled_by: null,
    cancel_note: null,
    closed_at: null,
    closed_by: null,
    close_note: null,
    requires_approval: false,
    approval_threshold: null,
    submitted_at: "2026-12-12T00:30:00Z",
    submitted_by: actor,
    approved_at: null,
    approved_by: null,
    self_approved: false,
    rejected_at: null,
    rejected_by: null,
    reject_note: null,
    receipts: [],
    history: [{ kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null }],
    ...over,
  };
}

const receiptBody = (over: Record<string, unknown> = {}) => ({
  id: "r-1",
  receipt_no: "RC-2026-000418",
  product: { id: "p-1", sku: "CNT-GLS-1L", name: "상품 1" },
  quantity: 150,
  unit_cost: 3500,
  amount: 525000,
  balance: { on_hand: 150, reserved: 0, available: 150 },
  movement_id: "m-1",
  created_at: "2026-12-12T07:22:00Z",
  purchase_order: { id: "po-1", po_no: "PO-2026-000035", status: "PARTIALLY_RECEIVED", version: 6, line: { id: "l-1", quantity: 300, received_quantity: 300, remaining_quantity: 0 } },
  ...over,
});

let current: ReturnType<typeof po>;
const assign = vi.fn();

function tree() {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "WAREHOUSE" as const }, canSwitch: false, userId, displayName: "박도윤" };
  return (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <PoReceiptForm purchaseOrderId="po-1" />
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: Record<string, unknown>; idempotencyKey: string }) }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign.mockReset();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  current = po();
  vi.stubGlobal("location", { assign, href: `http://localhost/o/${orgId}/receipts/new?purchase_order=po-1`, origin: "http://localhost", pathname: `/o/${orgId}/receipts/new`, search: "?purchase_order=po-1", hash: "" });
  api.apiFetch.mockImplementation(async (path: string) => (path === poPath ? ok(current) : problem(404, "NOT_FOUND")));
  api.apiWrite.mockResolvedValue(ok(receiptBody(), 201));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const lineSelect = () => screen.getByRole("combobox", { name: /^발주 품목/ }) as HTMLSelectElement;
const qtyBox = () => screen.getByRole("textbox", { name: /수량/ }) as HTMLInputElement;
const costBox = () => screen.getByRole("textbox", { name: /매입 단가/ }) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: /입고 저장/ });

describe("발주에서 입고(S04)", () => {
  test("한 줄 「발주 PO-… 에서 입고 · 공급처」와 잔량이 남은 품목만 담은 선택 상자가 보이고 첫 품목의 잔량과 발주 단가가 채워진다", async () => {
    render(tree());
    await screen.findByRole("heading", { level: 1, name: "입고 등록" });
    const origin = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="po-receipt-origin"]')!;
      expect(node.textContent).toContain("PO-2026-000035");
      return node;
    });
    expect(origin.textContent).toBe("발주 PO-2026-000035에서 입고 · 한결도매(가상)");
    expect(within(origin).getByRole("link", { name: "PO-2026-000035" }).getAttribute("href")).toBe(`/o/${orgId}/purchase-orders/po-1`);
    // 잔량 0인 TWL-4080-GY는 빠진다.
    expect(within(lineSelect()).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "CNT-GLS-1L · 상품 1 · 잔량 150",
      "BOX-STR-500 · 상품 2 · 잔량 200",
    ]);
    expect(lineSelect().value).toBe("l-1");
    expect(qtyBox().value).toBe("150");
    expect(costBox().value).toBe("3,500");
    expect(screen.getByText("이 품목의 발주 잔량은 150개입니다(발주 300 · 입고 누계 150).")).toBeTruthy();
    expect(screen.getByText("이 발주의 단가 3,500원이 채워졌습니다. 값을 바꿀 수 있고, 비우면 발주 단가를 씁니다.")).toBeTruthy();
    expect(screen.getByText("잔량이 남은 품목만 보입니다.")).toBeTruthy();
    expect(document.querySelector('[data-slot="receipt-estimate"]')!.textContent).toContain("525,000원");
    expect(screen.getByRole("link", { name: "발주로 돌아가기" }).getAttribute("href")).toBe(`/o/${orgId}/purchase-orders/po-1`);
  });

  test("품목을 바꾸면 수량과 단가의 기본값이 그 품목 것으로 바뀐다", async () => {
    const user = userEvent.setup();
    render(tree());
    await waitFor(() => expect(lineSelect().value).toBe("l-1"));
    await user.selectOptions(lineSelect(), "l-2");
    expect(qtyBox().value).toBe("200");
    expect(costBox().value).toBe("2,900");
  });

  test("잔량보다 큰 수량은 보내지 않고 칸 아래에 「발주 잔량 n개를 넘을 수 없습니다」를 보인다", async () => {
    const user = userEvent.setup();
    render(tree());
    await waitFor(() => expect(qtyBox().value).toBe("150"));
    await user.clear(qtyBox());
    await user.type(qtyBox(), "151");
    await user.click(saveButton());
    expect(await screen.findByText("발주 잔량 150개를 넘을 수 없습니다")).toBeTruthy();
    expect(sent()).toHaveLength(0);
  });

  test("저장은 purchase_order_line_id와 상품을 보내고, 단가를 비우면 unit_cost 없이 보낸다. 성공하면 발주 상세로 돌아가 서버 값 쪽지를 남긴다", async () => {
    const user = userEvent.setup();
    render(tree());
    await waitFor(() => expect(qtyBox().value).toBe("150"));
    await user.clear(costBox());
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ path: receiptPath, body: { product_id: "p-1", quantity: 150, purchase_order_line_id: "l-1" } });
    expect(sent()[0].body).not.toHaveProperty("unit_cost");
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/purchase-orders/po-1`));
    const note = JSON.parse(sessionStorage.getItem(poReceiptFlashKey)!);
    expect(note).toMatchObject({ purchaseOrderId: "po-1", receiptNo: "RC-2026-000418", sku: "CNT-GLS-1L", quantity: 150, remaining: 0, status: "PARTIALLY_RECEIVED" });
  });

  test("바꾼 단가는 unit_cost로 간다", async () => {
    const user = userEvent.setup();
    render(tree());
    await waitFor(() => expect(costBox().value).toBe("3,500"));
    await user.clear(costBox());
    await user.type(costBox(), "3600");
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toMatchObject({ unit_cost: 3600 });
  });

  test("409 PO_RECEIPT_EXCEEDS_REMAINING: 칸 오류와 경고 알림에 서버의 잔량을 보이고 발주를 다시 읽으며 입력은 그대로 남는다", async () => {
    const user = userEvent.setup();
    render(tree());
    await waitFor(() => expect(qtyBox().value).toBe("150"));
    api.apiWrite.mockResolvedValue(problem(409, "PO_RECEIPT_EXCEEDS_REMAINING", { remaining: 90 }));
    // 다른 사람이 먼저 입고했다: 다시 읽으면 잔량이 90이다.
    current = po({ lines: [rawLine(1, "CNT-GLS-1L", 300, 3500, 210), rawLine(2, "BOX-STR-500", 200, 2900, 0)] });
    await user.click(saveButton());
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="po-receipt-conflict"]');
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("남은 수량이 줄었습니다");
    await waitFor(() => expect(alert.textContent).toContain("발주 잔량은 90개입니다. 수량을 확인하고 다시 저장하세요."));
    expect(alert.textContent).toContain("req-7b44e05a");
    expect(alert.textContent).toContain("PO_RECEIPT_EXCEEDS_REMAINING");
    expect(screen.getByText("발주 잔량 90개를 넘을 수 없습니다")).toBeTruthy();
    expect(await screen.findByText("이 품목의 발주 잔량은 90개입니다(발주 300 · 입고 누계 210).")).toBeTruthy();
    expect(qtyBox().value).toBe("150");
    expect(assign).not.toHaveBeenCalled();
  });

  test("잔량이 남은 품목이 없으면 「입고할 품목이 남지 않았습니다」와 [발주로 돌아가기]뿐이고 입력 칸과 [입고 저장]은 없다", async () => {
    current = po({ status: "RECEIVED", lines: [rawLine(1, "CNT-GLS-1L", 300, 3500, 300)] });
    render(tree());
    expect(await screen.findByText("입고할 품목이 남지 않았습니다")).toBeTruthy();
    expect(screen.getByText("이 발주의 모든 품목이 입고됐습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "발주로 돌아가기" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /입고 저장/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /수량/ })).toBeNull();
  });

  test("취소된 발주는 입고할 수 없다고 말한다", async () => {
    current = po({ status: "CANCELLED", lines: [rawLine(1, "CNT-GLS-1L", 300, 3500, 0)] });
    render(tree());
    expect(await screen.findByText("입고할 품목이 남지 않았습니다")).toBeTruthy();
    expect(screen.getByText("이 발주는 취소돼 더 입고할 수 없습니다.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /입고 저장/ })).toBeNull();
  });

  test("없는 발주는 404 접근 상태다", async () => {
    api.apiFetch.mockImplementation(async () => problem(404, "NOT_FOUND"));
    render(tree());
    expect(await screen.findByRole("link", { name: "발주 목록으로 돌아가기" })).toBeTruthy();
  });
});
