import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { PurchaseOrderDetailPage, PurchaseOrderNewPage } from "./purchase-order-detail";

const orgId = "org-1";
const userId = "user-1";
const poPath = (id: string) => `/api/v1/organizations/${orgId}/purchase-orders/${id}/`;
const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-po-1", ...extra } } as ApiResult;
}

// ---- fixtures ---------------------------------------------------------------------------------------------------
const supplierA = { id: "s-1", name: "청명주방(가상)", is_active: true };
const supplierB = { id: "s-2", name: "다온패브릭(가상)", is_active: true };
const actor = { user_id: "u-1", display_name: "박도윤" };
const rawSupplier = (row: typeof supplierA) => ({ ...row, contact_name: "", contact_memo: "", created_at: "2026-12-09T01:00:00Z" });
const suppliersPage = { count: 2, next_cursor: null, previous_cursor: null, results: [rawSupplier(supplierA), rawSupplier(supplierB)] };

function rawLine(n: number, quantity: number, unitCost: number, received = 0) {
  return {
    id: `l-${n}`,
    product: { id: `p-${n}`, sku: n === 1 ? "MUG-350-CR" : "CNT-GLS-1L", name: n === 1 ? "머그컵 350 크림" : "유리 밀폐용기 1L 사각" },
    quantity,
    unit_cost: unitCost,
    line_amount: quantity * unitCost,
    received_quantity: received,
    remaining_quantity: quantity - received,
  };
}

function rawReceipt(n: number, receiptNo: string, at: string, quantity: number, unitCost: number, difference: number) {
  const line = rawLine(n, 0, 0);
  return { id: `r-${n}`, receipt_no: receiptNo, received_at: at, received_by: actor, product: line.product, quantity, unit_cost: unitCost, unit_cost_difference: difference };
}

function detail(over: Record<string, unknown> = {}) {
  return {
    id: "po-1",
    po_no: "PO-2026-000038",
    status: "DRAFT",
    version: 3,
    supplier: supplierA,
    note: null,
    lines: [rawLine(1, 1200, 3300), rawLine(2, 800, 3000)],
    total_amount: 6360000,
    created_at: "2026-12-12T00:10:00Z",
    created_by: actor,
    updated_at: "2026-12-12T00:12:00Z",
    ordered_at: null,
    ordered_by: null,
    cancelled_at: null,
    cancelled_by: null,
    cancel_note: null,
    closed_at: null,
    closed_by: null,
    close_note: null,
    history: [{ kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null }],
    ...over,
  };
}
const orderedBody = (over: Record<string, unknown> = {}) =>
  detail({
    status: "ORDERED",
    version: 4,
    ordered_at: "2026-12-12T01:00:00Z",
    ordered_by: actor,
    history: [
      { kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null },
      { kind: "ORDERED", at: "2026-12-12T01:00:00Z", by: actor, note: null },
    ],
    ...over,
  });

// ---- harness ----------------------------------------------------------------------------------------------------
const assign = vi.fn();
let current: ReturnType<typeof detail>;

function tree(node: ReactNode, role: "ADMIN" | "SALES" | "WAREHOUSE" = "WAREHOUSE") {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  return (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>{node}</ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: Record<string, unknown>; idempotencyKey: string; method?: string }) }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign.mockReset();
  vi.stubGlobal("location", { assign, href: `http://localhost/o/${orgId}/purchase-orders/po-1`, origin: "http://localhost", pathname: `/o/${orgId}/purchase-orders/po-1`, search: "", hash: "" });
  current = detail();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.includes("/suppliers/")) return ok(suppliersPage);
    if (path === poPath("po-1")) return ok(current);
    if (path.includes("/stock-balances/")) {
      const results = [
        { product: { id: "p-1", sku: "MUG-350-CR", name: "머그컵 350 크림" }, on_hand: 10, reserved: 0, available: 10, updated_at: "2026-12-12T00:00:00Z", is_active: true, default_price: 7500, default_cost: 4700 },
        { product: { id: "p-3", sku: "BSK-RTN-M", name: "라탄 수납 바구니 중형" }, on_hand: 0, reserved: 0, available: 0, updated_at: "2026-12-12T00:00:00Z", is_active: true, default_price: null, default_cost: null },
      ];
      const prefix = (new URL(path, "http://localhost").searchParams.get("q") ?? "").toLowerCase();
      const found = results.filter((row) => row.product.sku.toLowerCase().startsWith(prefix));
      return ok({ count: found.length, next_cursor: null, previous_cursor: null, as_of: "2026-12-12T00:00:00Z", results: found });
    }
    return problem(404, "NOT_FOUND");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const supplierSelect = () => screen.getByRole("combobox", { name: /^공급처/ }) as HTMLSelectElement;

describe("초안 상세(편집)", () => {
  test("머리에 번호와 배지, 저장됨 줄, 공급처 선택(사용 중인 공급처), 품목 편집기와 예상 합계가 보이고 주 동작은 [발주 확정] 하나다", async () => {
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    expect(await screen.findByRole("heading", { level: 1, name: /발주 PO-2026-000038/ })).toBeTruthy();
    expect(document.querySelector('[data-slot="status-badge"][data-status="DRAFT"]')!.textContent).toBe("초안");
    expect(screen.getByText(/저장됨 · 버전 3/)).toBeTruthy();
    await waitFor(() => expect(supplierSelect().value).toBe("s-1"));
    expect(within(supplierSelect()).getAllByRole("option").map((option) => option.textContent)).toEqual(["공급처를 고르세요", "청명주방(가상)", "다온패브릭(가상)"]);
    expect(screen.getByText("품목 2 / 20")).toBeTruthy();
    expect((screen.getByLabelText("MUG-350-CR 수량") as HTMLInputElement).value).toBe("1,200");
    expect((screen.getByLabelText("MUG-350-CR 단가") as HTMLInputElement).value).toBe("3,300");
    expect(document.querySelector('[data-slot="po-estimate"]')!.textContent).toContain("예상 합계6,360,000원");
    expect(screen.getByRole("button", { name: "발주 확정" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "초안 삭제" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "승인 요청" })).toBeNull();
    expect(screen.queryByRole("button", { name: "입고 등록" })).toBeNull();
  });

  test("[발주 확정]은 version을 보내고 성공하면 발주됨 상세로 바뀐다", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(orderedBody()));
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await user.click(await screen.findByRole("button", { name: "발주 확정" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/purchase-orders/po-1/submit/`, body: { version: 3 } });
    expect(sent()[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(document.querySelector('[data-status="ORDERED"]')).toBeTruthy());
    expect(screen.getByRole("button", { name: "발주 취소" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "발주 확정" })).toBeNull();
  });

  test("수량을 고치면 [초안 저장]과 [수정 취소]가 주 동작이 되고 저장은 PATCH로 version과 함께 간다", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(detail({ version: 4, lines: [rawLine(1, 1300, 3300), rawLine(2, 800, 3000)], total_amount: 6690000 })));
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    const quantity = await screen.findByLabelText("MUG-350-CR 수량");
    await user.clear(quantity);
    await user.type(quantity, "1300");
    expect(screen.queryByRole("button", { name: "발주 확정" })).toBeNull();
    expect(screen.getByText(/저장하지 않은 수정이 있습니다/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({
      method: "PATCH",
      path: `/api/v1/organizations/${orgId}/purchase-orders/po-1/`,
      body: {
        supplier_id: "s-1",
        version: 3,
        lines: [
          { product_id: "p-1", quantity: 1300, unit_cost: 3300 },
          { product_id: "p-2", quantity: 800, unit_cost: 3000 },
        ],
      },
    });
    await waitFor(() => expect(screen.getByText(/저장됨 · 버전 4/)).toBeTruthy());
  });

  test("단가를 비우고 저장하면 아무것도 보내지 않고 그 행 아래에 「단가를 입력하세요.」가 보이며 포커스는 버튼에 남는다", async () => {
    const user = userEvent.setup();
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    const cost = await screen.findByLabelText("CNT-GLS-1L 단가");
    await user.clear(cost);
    const save = screen.getByRole("button", { name: "초안 저장" });
    await user.click(save);
    expect(sent()).toHaveLength(0);
    expect(await screen.findByText("단가를 입력하세요.")).toBeTruthy();
    expect(document.activeElement).toBe(save);
    expect(cost.getAttribute("aria-invalid")).toBe("true");
    // 합계에서는 그 행이 빠진다.
    expect(document.querySelector('[data-slot="po-estimate"]')!.textContent).toContain("3,960,000원");
  });

  test("[초안 삭제]는 확인 대화상자를 거치고 DELETE로 version을 보낸 뒤 목록으로 간다", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok({ id: "po-1", po_no: "PO-2026-000038" }));
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await user.click(await screen.findByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/PO-2026-000038/)).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "돌아가기" }));
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ method: "DELETE", path: `/api/v1/organizations/${orgId}/purchase-orders/po-1/`, body: { version: 3 } });
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/purchase-orders`));
  });

  test("409 PO_STATE_CONFLICT는 발주를 다시 읽고 현재 상태를 말하는 경고를 보인다", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(409, "PO_STATE_CONFLICT", { expected_status: "DRAFT" }));
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    const submit = await screen.findByRole("button", { name: "발주 확정" });
    current = orderedBody();
    await user.click(submit);
    const alert = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="po-state-conflict-alert"]');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(alert.textContent).toContain("다른 사람이 이 발주를 먼저 바꿨습니다");
    expect(alert.textContent).toContain("이미 발주됐습니다.");
    expect(alert.textContent).toContain("발주 확정 요청은 적용되지 않았습니다.");
    expect(alert.textContent).toContain("req-po-1");
    // 화면은 서버가 돌려준 최신 값(발주됨)으로 다시 그려진다.
    await waitFor(() => expect(screen.getByRole("button", { name: "발주 취소" })).toBeTruthy());
  });
});

describe("확정 뒤의 상세", () => {
  test("발주됨(입고 0건): 대사 표(발주, 입고 누계, 잔량, 단가, 금액), 합계, 연결된 입고 빈 줄, 이력 최근 순, 주 동작 [입고 등록]과 보조 [발주 취소]다", async () => {
    current = orderedBody();
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await screen.findByRole("heading", { level: 1, name: /발주 PO-2026-000038/ });
    expect(screen.getByText(/버전 4 · 발주/)).toBeTruthy();
    expect(document.querySelector('[data-slot="po-supplier"]')!.textContent).toContain("청명주방(가상)");
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(expect.arrayContaining(["발주", "입고 누계", "잔량", "단가", "금액"]));
    expect(screen.getByText("6,360,000원")).toBeTruthy();
    expect(screen.getByText("아직 연결된 입고가 없습니다.")).toBeTruthy();
    const history = document.querySelector<HTMLElement>('[data-slot="po-history"]')!;
    const kinds = within(history).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(kinds).toEqual(["발주 확정", "작성"]);
    expect(history.textContent).toContain("합계 6,360,000원 (승인 불필요)");
    expect(screen.getByRole("button", { name: "발주 취소" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "입고 등록" })).toBeTruthy();
  });

  test("[입고 등록]은 발주 id를 쿼리로 담아 S04(발주에서 입고)를 연다(DR-3)", async () => {
    const user = userEvent.setup();
    current = orderedBody();
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await user.click(await screen.findByRole("button", { name: "입고 등록" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/receipts/new?purchase_order=po-1`));
  });

  test("일부 입고: 마지막 입고 시각이 상태 줄에 있고 연결된 입고 표(최근 순, 단가 차이)와 이력의 입고 행(번호 링크)이 보인다", async () => {
    current = orderedBody({
      status: "PARTIALLY_RECEIVED",
      version: 6,
      lines: [rawLine(1, 1200, 3300, 1200), rawLine(2, 800, 3000, 150)],
      receipts: [rawReceipt(2, "RC-2026-000418", "2026-12-12T07:22:00Z", 150, 3100, 100), rawReceipt(1, "RC-2026-000412", "2026-12-12T05:30:00Z", 1200, 3300, 0)],
      history: [
        { kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null },
        { kind: "ORDERED", at: "2026-12-12T01:00:00Z", by: actor, note: null },
        { kind: "RECEIVED", at: "2026-12-12T05:30:00Z", by: actor, note: null, receipt: { id: "r-1", receipt_no: "RC-2026-000412", sku: "MUG-350-CR", quantity: 1200 } },
        { kind: "RECEIVED", at: "2026-12-12T07:22:00Z", by: actor, note: null, receipt: { id: "r-2", receipt_no: "RC-2026-000418", sku: "CNT-GLS-1L", quantity: 150 } },
      ],
    });
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await screen.findByRole("heading", { level: 1, name: /발주 PO-2026-000038/ });
    expect(screen.getByText(/버전 6 · 마지막 입고/)).toBeTruthy();
    const receipts = document.querySelector<HTMLElement>('[data-slot="po-receipts"]')!;
    expect(within(receipts).getByText("2건")).toBeTruthy();
    const rows = within(receipts).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual(["RC-2026-000418", "RC-2026-000412"]);
    expect(within(rows[0]).getByText("(+100)")).toBeTruthy();
    expect(within(rows[1]).queryByText(/\(/)).toBeNull();
    expect(within(rows[0]).getByRole("link", { name: "RC-2026-000418" }).getAttribute("href")).toBe(`/o/${orgId}/inventory?sku=CNT-GLS-1L&product=p-2`);
    const history = document.querySelector<HTMLElement>('[data-slot="po-history"]')!;
    const kinds = within(history).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(kinds).toEqual(["입고", "입고", "발주 확정", "작성"]);
    expect(within(history).getByRole("link", { name: "RC-2026-000418" })).toBeTruthy();
    expect(history.textContent).toContain("CNT-GLS-1L 150개");
    // 일부 입고의 주 동작은 [입고 등록]이고 보조는 [잔량 종료]다.
    expect(screen.getByRole("button", { name: "입고 등록" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "잔량 종료" })).toBeTruthy();
  });

  test("입고 완료는 동작 버튼이 없고 마지막 입고 행 끝에 「잔량 0, 입고 완료」가 붙는다", async () => {
    current = orderedBody({
      status: "RECEIVED",
      version: 6,
      lines: [rawLine(1, 1200, 3300, 1200), rawLine(2, 800, 3000, 800)],
      receipts: [rawReceipt(2, "RC-2026-000418", "2026-12-12T07:22:00Z", 800, 3000, 0), rawReceipt(1, "RC-2026-000412", "2026-12-12T05:30:00Z", 1200, 3300, 0)],
      history: [
        { kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null },
        { kind: "ORDERED", at: "2026-12-12T01:00:00Z", by: actor, note: null },
        { kind: "RECEIVED", at: "2026-12-12T05:30:00Z", by: actor, note: null, receipt: { id: "r-1", receipt_no: "RC-2026-000412", sku: "MUG-350-CR", quantity: 1200 } },
        { kind: "RECEIVED", at: "2026-12-12T07:22:00Z", by: actor, note: null, receipt: { id: "r-2", receipt_no: "RC-2026-000418", sku: "CNT-GLS-1L", quantity: 800 } },
      ],
    });
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await screen.findByRole("heading", { level: 1, name: /발주 PO-2026-000038/ });
    expect(screen.getByText(/버전 6 · 입고 완료/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "입고 등록" })).toBeNull();
    expect(screen.queryByRole("button", { name: "잔량 종료" })).toBeNull();
    const history = document.querySelector<HTMLElement>('[data-slot="po-history"]')!;
    expect(history.textContent?.match(/잔량 0, 입고 완료/g)).toHaveLength(1);
    expect(within(history).getAllByRole("row")[1].textContent).toContain("CNT-GLS-1L 800개 → 잔량 0, 입고 완료");
  });

  test("S04에서 입고를 저장하고 돌아오면 서버 값으로 쓴 성공 알림이 한 번 보이고 쪽지는 지워진다", async () => {
    current = orderedBody({ status: "PARTIALLY_RECEIVED", lines: [rawLine(1, 1200, 3300, 400), rawLine(2, 800, 3000)] });
    sessionStorage.setItem(
      "smartflow:po-receipt-flash",
      JSON.stringify({ userId, orgId, purchaseOrderId: "po-1", receiptNo: "RC-2026-000418", sku: "MUG-350-CR", quantity: 400, remaining: 800, status: "PARTIALLY_RECEIVED", savedAt: Date.now() }),
    );
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    const alert = await screen.findByText("MUG-350-CR 400개를 입고했습니다");
    const box = alert.closest("[data-slot=po-receipt-saved]") as HTMLElement;
    expect(box.getAttribute("role")).toBe("status");
    expect(box.textContent).toContain("RC-2026-000418 · 이 품목의 잔량은 800개입니다. 발주는 일부 입고 상태입니다.");
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(sessionStorage.getItem("smartflow:po-receipt-flash")).toBeNull();
  });

  test("[발주 취소]는 확인을 거쳐 POST cancel로 version을 보내고 취소됨 상세(다시 작성)로 바뀐다", async () => {
    const user = userEvent.setup();
    current = orderedBody();
    api.apiWrite.mockResolvedValue(
      ok(
        orderedBody({
          status: "CANCELLED",
          version: 5,
          cancelled_at: "2026-12-12T02:00:00Z",
          cancelled_by: actor,
          history: [
            { kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null },
            { kind: "ORDERED", at: "2026-12-12T01:00:00Z", by: actor, note: null },
            { kind: "CANCELLED", at: "2026-12-12T02:00:00Z", by: actor, note: null },
          ],
        }),
      ),
    );
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    await user.click(await screen.findByRole("button", { name: "발주 취소" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "발주 취소" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ path: `/api/v1/organizations/${orgId}/purchase-orders/po-1/cancel/`, body: { version: 4 } });
    const again = await screen.findByRole("link", { name: "다시 작성" });
    expect(again.getAttribute("href")).toBe(`/o/${orgId}/purchase-orders/new?from=po-1`);
    expect(screen.getByText("취소된 발주입니다")).toBeTruthy();
    // 취소된 발주는 대사 대상이 아니라 입고 누계와 잔량 열이 없다.
    expect(screen.queryByRole("columnheader", { name: "입고 누계" })).toBeNull();
  });

  test("일부 입고된 발주는 배지가 발주됨이고 [잔량 종료]가 있다. 종결은 안내 줄과 잔량을 보이고 주 동작이 없다", async () => {
    const user = userEvent.setup();
    current = orderedBody({ status: "PARTIALLY_RECEIVED", lines: [rawLine(1, 1200, 3300, 1200), rawLine(2, 800, 3000, 730)] });
    api.apiWrite.mockResolvedValue(
      ok(
        orderedBody({
          status: "CLOSED",
          version: 5,
          closed_at: "2026-12-12T03:00:00Z",
          closed_by: actor,
          lines: [rawLine(1, 1200, 3300, 1200), rawLine(2, 800, 3000, 730)],
          history: [
            { kind: "CREATED", at: "2026-12-12T00:10:00Z", by: actor, note: null },
            { kind: "CLOSED", at: "2026-12-12T03:00:00Z", by: actor, note: null },
          ],
        }),
      ),
    );
    render(tree(<PurchaseOrderDetailPage poId="po-1" />));
    expect(await screen.findByText("발주됨")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "잔량 종료" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "잔량 종료" }));
    await waitFor(() => expect(sent()[0]?.path).toBe(`/api/v1/organizations/${orgId}/purchase-orders/po-1/close/`));
    const note = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="po-terminal-note"]');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(note.textContent).toContain("남은 수량 70개는 입고하지 않습니다");
    expect(screen.queryByRole("button", { name: "잔량 종료" })).toBeNull();
    expect(screen.queryByRole("link", { name: "다시 작성" })).toBeNull();
  });

  test("영업 담당은 읽기만 한다: 초안도 읽기 전용 표이고 어떤 쓰기 버튼도 없다", async () => {
    render(tree(<PurchaseOrderDetailPage poId="po-1" />, "SALES"));
    await screen.findByRole("heading", { level: 1, name: /발주 PO-2026-000038/ });
    expect(screen.queryByRole("button", { name: /발주 확정|초안 삭제|초안 저장|발주 취소/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("머그컵 350 크림")).toBeTruthy();
  });

  test("없는 발주는 404 접근 상태다", async () => {
    api.apiFetch.mockImplementation(async () => problem(404, "NOT_FOUND"));
    render(tree(<PurchaseOrderDetailPage poId="po-x" />));
    expect(await screen.findByRole("link", { name: "발주 목록으로 돌아가기" })).toBeTruthy();
  });
});

describe("새 발주", () => {
  test("비어 있는 작성 화면은 공급처 선택과 [초안 저장]을 두고, 공급처와 품목이 없으면 보내지 않고 문장으로 알린다", async () => {
    const user = userEvent.setup();
    render(tree(<PurchaseOrderNewPage fromId={null} />));
    expect(await screen.findByRole("heading", { level: 1, name: "발주 작성" })).toBeTruthy();
    expect(document.querySelector('[data-status]')).toBeNull();
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    expect(sent()).toHaveLength(0);
    expect(screen.getByText("공급처를 고르세요", { selector: "p" })).toBeTruthy();
    expect(screen.getByText("품목을 하나 이상 추가하세요.")).toBeTruthy();
  });

  test("공급처를 고르고 SKU를 골라 추가하면 기본 매입가가 단가에 들어가고, 저장하면 POST되어 상세로 이동한다", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(ok(detail({ id: "po-9", version: 1 }), 201));
    render(tree(<PurchaseOrderNewPage fromId={null} />));
    await screen.findByRole("heading", { level: 1, name: "발주 작성" });
    await waitFor(() => expect(within(supplierSelect()).getAllByRole("option")).toHaveLength(3));
    await user.selectOptions(supplierSelect(), "s-2");

    await user.click(screen.getByRole("button", { name: /SKU를 검색해 선택하세요/ }));
    const modal = await screen.findByRole("dialog");
    await user.type(within(modal).getByRole("combobox"), "MUG-350-CR");
    await waitFor(() => {
      expect(within(modal).queryAllByRole("option")).toHaveLength(1);
      expect(within(modal).getByRole("listbox").getAttribute("aria-busy")).toBeNull();
    });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "품목 추가" }));

    const quantity = await screen.findByLabelText("MUG-350-CR 수량");
    expect(document.activeElement).toBe(quantity);
    expect((screen.getByLabelText("MUG-350-CR 단가") as HTMLInputElement).value).toBe("4,700");
    await user.type(quantity, "1200");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({
      path: `/api/v1/organizations/${orgId}/purchase-orders/`,
      body: { supplier_id: "s-2", lines: [{ product_id: "p-1", quantity: 1200, unit_cost: 4700 }] },
    });
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/purchase-orders/po-9`));
  });

  test("영업 담당이 주소로 열면 403 접근 상태다", async () => {
    render(tree(<PurchaseOrderNewPage fromId={null} />, "SALES"));
    expect(await screen.findByText("발주 작성은 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "초안 저장" })).toBeNull();
  });

  test("?from=으로 취소된 발주의 공급처와 품목이 새 초안에 채워진다", async () => {
    current = orderedBody({ status: "CANCELLED", version: 5, cancelled_at: "2026-12-12T02:00:00Z", cancelled_by: actor });
    render(tree(<PurchaseOrderNewPage fromId="po-1" />));
    await screen.findByRole("heading", { level: 1, name: "발주 작성" });
    expect((await screen.findByLabelText("MUG-350-CR 수량") as HTMLInputElement).value).toBe("1,200");
    await waitFor(() => expect(supplierSelect().value).toBe("s-1"));
  });
});
