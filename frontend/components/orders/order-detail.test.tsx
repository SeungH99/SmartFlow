import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { draftFlashKey, orderReturnKey, saveDraftFlash } from "@/lib/orders";
import { ToastProvider } from "@/components/ui/toast";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { browserWriteStore } from "@/lib/write-store";
import { watchShake } from "../../tests/shake-watch";
import { OrderDetail } from "./order-detail";

const orgId = "org-1";
const userId = "user-1";
const orderUrl = `/api/v1/organizations/${orgId}/orders/o-1/`;
const confirmUrl = `${orderUrl}confirm/`;

// ---- fixtures ---------------------------------------------------------------------------------------------------
const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-4b81e0d2", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

// Two lines in the order the server has them: TWL-4001 (120) then TWL-4003 (5).
const line = (n: number, quantity: number) => ({
  id: `ol-${n}`,
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  quantity,
});
const orderBody = (over: Record<string, unknown> = {}) => ({
  id: "o-1",
  order_no: "SO-2026-001286",
  status: "DRAFT",
  version: 3,
  lines: [line(1, 120), line(3, 5)],
  created_at: "2026-12-03T05:00:00Z",
  updated_at: "2026-12-03T05:31:00Z",
  confirmed_at: null,
  shipped_at: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-1`,
  ...over,
});
const balance = (n: number, available: number) => ({
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand: available,
  reserved: 0,
  available,
  updated_at: "2026-12-08T05:00:00Z",
});
const page = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, results });
const reserve = (n: number, quantity: number) => ({
  id: `m-${n}`,
  type: "RESERVE",
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand_delta: 0,
  reserved_delta: quantity,
  source: { type: "SALES_ORDER", order_id: "o-1", order_line_id: `ol-${n}`, order_no: "SO-2026-001286" },
  actor: { user_id: "user-2", display_name: "김서연" },
  occurred_at: "2026-12-03T07:40:00Z",
});

// What the fake server holds: the order and its ledger rows.
let current: Record<string, unknown>;
let movements: unknown[];
let movementsResult: ApiResult | null;
let orderResult: ApiResult | null;
// SKUs the fake server reports as switched off (the reference read asks for include_inactive=1 and gets is_active false).
let inactiveSkus: Set<string>;

// The customers the picker modal can read (1.0 기능 4).
const rawCustomer = (n: number, name: string, isActive = true) => ({
  id: `c-${n}`, name, contact_name: `담당 ${n}`, contact_memo: "", is_active: isActive, created_at: "2026-12-09T01:00:00Z",
});
const pickable = [rawCustomer(1, "해든유통(가상)"), rawCustomer(2, "모아마트 본점(가상)")];
const refOf = (n: number, name: string, isActive = true) => ({ id: `c-${n}`, name, is_active: isActive });

// ---- harness ----------------------------------------------------------------------------------------------------
const assign = vi.fn();

function tree(role: "ADMIN" | "SALES" | "WAREHOUSE" = "SALES"): ReactNode {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: true, userId, displayName: "김서연" };
  return (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <OrderDetail orderId="o-1" />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

function sent() {
  return api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
}
const orderReads = () => api.apiFetch.mock.calls.filter(([path]) => String(path) === orderUrl).length;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign.mockReset();
  current = orderBody();
  movements = [];
  movementsResult = null;
  orderResult = null;
  inactiveSkus = new Set();
  vi.stubGlobal("location", {
    assign,
    href: `http://localhost/o/${orgId}/orders/o-1`,
    origin: "http://localhost",
    pathname: `/o/${orgId}/orders/o-1`,
    search: "",
    hash: "",
  });
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path === orderUrl) return orderResult ?? ok(current);
    if (path.includes("/stock-movements/")) return movementsResult ?? ok(page(movements));
    if (path.includes("/customers/")) {
      const q = new URL(path, "http://localhost").searchParams.get("q") ?? "";
      return ok(page(pickable.filter((row) => row.name.includes(q))));
    }
    if (path.includes("/stock-balances/")) {
      const prefix = (new URL(path, "http://localhost").searchParams.get("sku") ?? "").toLowerCase();
      const rows = [balance(1, 1240), balance(3, 36)].filter((row) => row.product.sku.toLowerCase().startsWith(prefix));
      return ok(page(rows.map((row) => (inactiveSkus.has(row.product.sku) ? { ...row, is_active: false } : row))));
    }
    throw new Error(`unexpected read ${path}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const qty = (n: number, row: number) => screen.getByRole("textbox", { name: `${row}행 TWL-${4000 + n} 수량` }) as HTMLInputElement;
const confirmButton = () => screen.getByRole("button", { name: /주문 확정|확정 중/ }) as HTMLButtonElement;
const saveButton = () => screen.getByRole("button", { name: /초안 저장|저장 중/ }) as HTMLButtonElement;
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot=${name}]`);

async function loaded() {
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(screen.queryAllByRole("textbox").length + screen.queryAllByRole("region", { name: "품목 목록" }).length).toBeGreaterThan(0));
}
async function shown(name: string) {
  return waitFor(() => {
    const node = slot(name);
    expect(node).not.toBeNull();
    return node!;
  });
}
async function editFirstQuantity(user: ReturnType<typeof userEvent.setup>, text = "400") {
  await waitFor(() => expect(qty(1, 1)).toBeTruthy());
  await user.clear(qty(1, 1));
  await user.type(qty(1, 1), text);
}

// ---- reads --------------------------------------------------------------------------------------------------------
describe("the order and its buttons by role", () => {
  test("a DRAFT for SALES: the number in the title with the badge, the version line, the editor on the saved lines, [주문 확정] as the one accent, no [초안 저장] yet", async () => {
    render(tree("SALES"));
    await loaded();
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.textContent).toBe("주문 SO-2026-001286 초안");
    expect(title.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("DRAFT");
    expect(screen.getByText("한빛리빙(가상)")).toBeTruthy();
    expect(slot("order-state-line")!.textContent).toBe("버전 3 · 마지막 저장 2026-12-03 14:31");
    expect(slot("order-state-line")!.getAttribute("role")).toBe("status");
    expect(qty(1, 1).value).toBe("120");
    expect(qty(3, 2).value).toBe("5");
    expect(confirmButton().className).toContain("bg-accent");
    expect(screen.queryByRole("button", { name: /초안 저장/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "수정 취소" })).toBeNull();
    // The reference numbers come from a read of the stock, per saved line.
    await waitFor(() => expect(screen.getAllByText("1,240").length).toBeGreaterThan(0));
    // The title takes the focus when the page opens.
    expect(document.activeElement).toBe(title);
  });

  test("a DRAFT for WAREHOUSE: the lines as text and no action at all", async () => {
    render(tree("WAREHOUSE"));
    await loaded();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /확정|저장|출고/ })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "품목 2개" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "품목 목록" })).getByText("TWL-4001")).toBeTruthy();
  });

  // 이슈 #82: 다른 열 폭의 합이 900px 본문보다 크면 상품 열이 46px로 줄었다. jsdom은 배치를 계산하지 않아 클래스로 확인하고, 실제 폭은 E2E(a19-table-column-width)가 잰다.
  test("the product cell of the lines table keeps a width floor (min-w-40) and the whole name in its title", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z" });
    render(tree("WAREHOUSE"));
    await loaded();
    const table = screen.getByRole("region", { name: "품목 목록" });
    const cell = table.querySelector<HTMLElement>("tbody td[title]")!;
    expect(cell.className).toContain("min-w-40");
    expect(cell.getAttribute("title")).toBe(cell.textContent);
  });

  test("a CONFIRMED order: [출고] for ADMIN and WAREHOUSE (it opens the ship dialog, ship-dialog.test.tsx), only [확정 취소] for SALES", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z" });
    movements = [reserve(1, 120), reserve(3, 5)];
    const user = userEvent.setup();
    const view = render(tree("WAREHOUSE"));
    await loaded();
    expect(slot("order-state-line")!.textContent).toBe("버전 5 · 확정 2026-12-01 16:40");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 확정");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "출고" }));
    expect(await screen.findByRole("dialog", { name: "주문 출고" })).toBeTruthy();
    view.unmount();

    const admin = render(tree("ADMIN"));
    await loaded();
    expect(screen.getByRole("button", { name: "출고" })).toBeTruthy();
    admin.unmount();

    render(tree("SALES"));
    await loaded();
    // SALES does not ship: the one action is [확정 취소] (order-lifecycle.test.tsx).
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["확정 취소"]);
  });

  test("a SHIPPED order: state and history only", async () => {
    current = orderBody({ status: "SHIPPED", version: 6, shipped_at: "2026-12-03T05:20:00Z" });
    render(tree("ADMIN"));
    await loaded();
    expect(slot("order-state-line")!.textContent).toBe("버전 6 · 출고 완료 2026-12-03 14:20");
    // 2.0 I-5: the only action of a shipped order is [반품 등록] (ADMIN, WAREHOUSE).
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["반품 등록"]);
  });

  test("an order that does not exist (404): the access state with nothing of an order on it", async () => {
    orderResult = problem(404, "NOT_FOUND");
    render(tree("SALES"));
    const title = await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
    expect(document.activeElement).toBe(title);
    expect(document.body.textContent).not.toContain("SO-2026-001286");
    expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/orders");
  });

  test("a failed read of the order: the sentence and [다시 시도], which reads again", async () => {
    orderResult = { kind: "unavailable" };
    const user = userEvent.setup();
    render(tree("SALES"));
    const alert = await shown("inline-alert");
    expect(alert.textContent).toContain("주문 상세를 불러오지 못했습니다");
    orderResult = null;
    await user.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    await screen.findByRole("heading", { level: 1, name: "주문 SO-2026-001286 초안" });
  });
});

describe("the history", () => {
  test("a DRAFT with no ledger row says so", async () => {
    render(tree("SALES"));
    await loaded();
    const empty = await shown("order-history-empty");
    expect(empty.textContent).toBe("아직 재고 변경 이력이 없습니다. 확정하면 예약 이력이 여기에 기록됩니다.");
  });

  test("the rows: type and SKU, the change of on-hand and reserved, who and when, newest first as the server sends them", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z" });
    movements = [reserve(1, 120), reserve(3, 5)];
    render(tree("ADMIN"));
    await loaded();
    const rows = await waitFor(() => {
      const found = document.querySelectorAll("[data-movement-id]");
      expect(found).toHaveLength(2);
      return found;
    });
    expect(rows[0].textContent).toContain("TWL-4001");
    expect(rows[0].textContent).toContain("김서연");
    expect(rows[0].textContent).toContain("2026-12-03 16:40");
    expect(rows[0].textContent).toContain("+120");
  });

  test("only the history fails: the status and the lines stay, the history area has its retry, and a good retry puts the focus on its title", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z" });
    movementsResult = { kind: "unavailable" };
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    const history = document.querySelector<HTMLElement>("[data-slot=order-history]")!;
    await waitFor(() => expect(within(history).getByText("이력을 불러오지 못했습니다")).toBeTruthy());
    // The order itself is whole.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 확정");
    expect(screen.getByRole("button", { name: "출고" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "품목 2개" })).toBeTruthy();

    movementsResult = null;
    movements = [reserve(1, 120)];
    await user.click(within(history).getByRole("button", { name: /이력 다시 읽기/ }));
    await waitFor(() => expect(document.querySelectorAll("[data-movement-id]")).toHaveLength(1));
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "주문 이력" }));
  });
});

// ---- the draft: edit, save, confirm ----------------------------------------------------------------------------------
describe("editing and saving", () => {
  test("an edit shows 「수정됨 · 저장값 n」, makes [초안 저장] the accent, blocks [주문 확정] with the hint, and the info alert says why", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user);
    expect(screen.getByText("수정됨 · 저장값 120")).toBeTruthy();
    expect(saveButton().className).toContain("bg-accent");
    expect(confirmButton().disabled).toBe(true);
    expect(confirmButton().className).not.toContain("bg-accent");
    const hint = screen.getByText("저장 후 확정할 수 있습니다");
    expect(confirmButton().getAttribute("aria-describedby")).toBe(hint.id);
    expect(screen.getByRole("button", { name: "수정 취소" })).toBeTruthy();
    expect(slot("unsaved-alert")!.textContent).toContain("저장하지 않은 수정이 있습니다");
    expect(slot("unsaved-alert")!.textContent).toContain("먼저 초안을 저장하세요.");
    await user.click(confirmButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("[초안 저장] sends the version that was read and the lines in the order of the saved lines; the page then reads the order again and the title takes the focus", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "400");
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ version: 4, lines: [line(1, 400), line(3, 5)], updated_at: "2026-12-03T05:50:00Z" });
      return ok(current);
    });
    await user.click(saveButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    const [request] = sent();
    expect(request.path).toBe(orderUrl);
    expect(request.method).toBe("PATCH");
    expect(request.body).toEqual({
      version: 3,
      // 1.0 기능 7: a line with no price sends an explicit null (a missing key keeps the saved price).
      lines: [{ product_id: "p-1", quantity: 400, unit_price: null }, { product_id: "p-3", quantity: 5, unit_price: null }],
      // 1.0 기능 4: the save always carries the customer the screen shows (null: none), so the server's copy matches the screen.
      customer_id: null,
    });
    expect(request.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(slot("order-state-line")!.textContent).toBe("버전 4 · 마지막 저장 2026-12-03 14:50"));
    expect(qty(1, 1).value).toBe("400");
    expect(screen.queryByText(/수정됨/)).toBeNull();
    expect(screen.queryByRole("button", { name: /초안 저장/ })).toBeNull();
    expect(confirmButton().disabled).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(browserWriteStore().load({ userId, orgId, action: "draft-update", target: "o-1" })).toBeNull();
  });

  test("a deleted saved line stays struck through with [되살리기] (the focus goes there), is not sent, and a restore puts the saved quantity back", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "2행 TWL-4003 삭제" }));
    const restore = screen.getByRole("button", { name: "TWL-4003 되살리기" });
    expect(document.activeElement).toBe(restore);
    expect(screen.getByText("삭제됨 · 저장값 5")).toBeTruthy();
    expect(screen.getByText("· 삭제 1")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "품목 1 / 20" })).toBeTruthy();

    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4, lines: [line(1, 120)] })));
    await user.click(saveButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ version: 3, lines: [{ product_id: "p-1", quantity: 120, unit_price: null }], customer_id: null });
  });

  test("[되살리기] brings the saved quantity back and the focus goes to the quantity", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(qty(3, 2), "0");
    await user.click(screen.getByRole("button", { name: "2행 TWL-4003 삭제" }));
    await user.click(screen.getByRole("button", { name: "TWL-4003 되살리기" }));
    expect(qty(3, 2).value).toBe("5");
    expect(document.activeElement).toBe(qty(3, 2));
    expect(screen.queryByText(/삭제됨/)).toBeNull();
    expect(screen.queryByRole("button", { name: "수정 취소" })).toBeNull();
  });

  test("[수정 취소] asks first; 계속 편집 keeps the edits and the focus returns to it; 수정 버리기 goes back to the saved lines", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user);
    await user.click(screen.getByRole("button", { name: "수정 취소" }));
    const dialog = await screen.findByRole("alertdialog", { name: "저장하지 않은 수정을 버릴까요?" });
    expect(dialog.textContent).toContain("마지막으로 저장한 초안(버전 3)으로 되돌립니다. 고친 수량과 추가·삭제한 품목이 사라집니다.");
    await user.click(within(dialog).getByRole("button", { name: "계속 편집" }));
    expect(qty(1, 1).value).toBe("400");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "수정 취소" }));

    await user.click(screen.getByRole("button", { name: "수정 취소" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "수정 버리기" }));
    expect(qty(1, 1).value).toBe("120");
    expect(screen.queryByText(/수정됨/)).toBeNull();
    expect(confirmButton().className).toContain("bg-accent");
  });

  test("after a failed press the line follows the edits, and [수정 취소] empties it", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "0");
    await user.clear(qty(3, 2));
    await user.click(saveButton());
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    expect(region().textContent).toBe("1행 수량: 1개 이상으로 입력하세요. 2행 수량: 수량을 입력하세요.");
    // An edit changes the problems: the line reads what is left, once, with no press.
    await user.type(qty(3, 2), "5");
    expect(region().textContent).toBe("1행 수량: 1개 이상으로 입력하세요.");
    await user.clear(qty(3, 2));
    expect(region().textContent).toBe("1행 수량: 1개 이상으로 입력하세요. 2행 수량: 수량을 입력하세요.");
    // The edits are thrown away: the words about them go too.
    await user.click(screen.getByRole("button", { name: "수정 취소" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "수정 버리기" }));
    expect(qty(1, 1).value).toBe("120");
    expect(region().textContent).toBe("");
  });

  test("a 400 puts each message on its line by the index in the request, and the focus on the first", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "400");
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/lines/1/quantity", message: "수량이 너무 큽니다." }] }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(screen.getByText("수량이 너무 큽니다.")).toBeTruthy());
    expect(document.activeElement).toBe(qty(3, 2));
    expect(qty(1, 1).value).toBe("400");
  });

  test("a failed check of the screen moves no focus: it stays on [초안 저장], one assertive line reads the problems, the empty quantity shakes again on each press", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "0");
    await user.clear(qty(3, 2));
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    expect(document.querySelectorAll("[aria-live=assertive]")).toHaveLength(1);
    const zero = watchShake(qty(1, 1).closest<HTMLElement>("[data-shake]")!);
    const empty = watchShake(qty(3, 2).closest<HTMLElement>("[data-shake]")!);
    await user.click(saveButton());
    expect(document.activeElement).toBe(saveButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(screen.getByText("1개 이상으로 입력하세요.")).toBeTruthy();
    expect(region().textContent).toBe("1행 수량: 1개 이상으로 입력하세요. 2행 수량: 수량을 입력하세요.");
    // The summary is a group: the assertive line is the only reader.
    expect(slot("invalid-input-alert")!.getAttribute("role")).toBe("group");
    expect(screen.queryByRole("alert")).toBeNull();
    // Only the EMPTY quantity shakes (Decisions 146); the 0 has its border, its sentence and the announcement and stays still.
    expect([zero.count(), empty.count()]).toEqual([0, 1]);
    await user.click(saveButton());
    expect([zero.count(), empty.count()]).toEqual([0, 2]);
    expect(document.activeElement).toBe(saveButton());
  });
});

describe("leaving with unsaved edits", () => {
  test("a link out asks first (the guard is on only while something is edited)", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await editFirstQuantity(user);
    await user.click(screen.getByRole("link", { name: "주문 목록" }));
    const dialog = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(dialog.textContent).toContain("이 화면을 떠나면 이 주문 초안의 수정 내용(품목 2개)이 사라집니다.");
  });

  test("the way back keeps the filter of the list the order was opened from", async () => {
    sessionStorage.setItem(
      orderReturnKey,
      JSON.stringify({ userId, orgId, orderNo: "SO-2026-001286", savedAt: Date.now(), search: "?status=DRAFT&q=0012&cursor=Ab-_9Zz" }),
    );
    render(tree("SALES"));
    await loaded();
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "주문 목록" }).getAttribute("href")).toBe("/o/org-1/orders?status=DRAFT&q=0012&cursor=Ab-_9Zz"),
    );
  });
});

describe("the note of a draft saved on the draft screen", () => {
  test("the success alert shows once, for this order only, and the title keeps the focus", async () => {
    saveDraftFlash(sessionStorage, { userId, orgId, orderId: "o-1", orderNo: "SO-2026-001286", savedAt: Date.now() });
    const view = render(tree("SALES"));
    await loaded();
    const alert = await shown("draft-saved-alert");
    expect(alert.getAttribute("role")).toBe("status");
    expect(alert.textContent).toBe("초안 주문 SO-2026-001286을 저장했습니다");
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    expect(sessionStorage.getItem(draftFlashKey)).toBeNull();
    view.unmount();
    render(tree("SALES"));
    await loaded();
    expect(slot("draft-saved-alert")).toBeNull();
  });

  test("a note for another order is left alone and shows nothing", async () => {
    saveDraftFlash(sessionStorage, { userId, orgId, orderId: "o-9", orderNo: "SO-2026-001999", savedAt: Date.now() });
    render(tree("SALES"));
    await loaded();
    expect(slot("draft-saved-alert")).toBeNull();
    expect(sessionStorage.getItem(draftFlashKey)).not.toBeNull();
  });
});

describe("confirming", () => {
  test("[주문 확정] sends the version of the saved order; on success the page reads the order and the history again and says 「주문을 확정했습니다」", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    const readsBefore = orderReads();
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ status: "CONFIRMED", version: 4, confirmed_at: "2026-12-03T06:00:00Z" });
      movements = [reserve(1, 120), reserve(3, 5)];
      return ok(current);
    });
    await user.click(confirmButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0]).toMatchObject({ path: confirmUrl, method: "POST", body: { version: 3 } });
    const note = await shown("confirm-success-alert");
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toBe("주문을 확정했습니다");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 확정"));
    expect(orderReads()).toBeGreaterThan(readsBefore);
    expect(slot("order-state-line")!.textContent).toBe("버전 4 · 확정 2026-12-03 15:00");
    await waitFor(() => expect(document.querySelectorAll("[data-movement-id]")).toHaveLength(2));
    // The draft's buttons are gone; SALES gets none on a confirmed order.
    expect(screen.queryByRole("button", { name: /주문 확정|초안 저장/ })).toBeNull();
    expect(document.activeElement).toBe(note);
  });

  test("409 INSUFFICIENT_STOCK: the shortage table with the server's numbers, the draft and the input kept, rows tinted, nothing changed by itself", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(
      problem(409, "INSUFFICIENT_STOCK", {
        shortages: [
          { sku: "TWL-4001", requestedQuantity: 120, available: 100 },
          { sku: "TWL-4003", requestedQuantity: 5, available: 0 },
        ],
      }),
    );
    await user.click(confirmButton());
    const alert = await shown("shortage-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(document.activeElement).toBe(alert);
    expect(alert.textContent).toContain("재고가 부족해 확정하지 못했습니다 (2개 품목)");
    const table = within(alert).getByRole("region", { name: "부족한 품목" });
    const rows = within(table).getAllByRole("row");
    expect(rows[1].textContent).toContain("TWL-4001");
    expect(rows[1].textContent).toContain("120");
    expect(rows[1].textContent).toContain("100");
    expect(rows[1].textContent).toContain("−20");
    expect(rows[2].textContent).toContain("−5");
    expect(alert.textContent).toContain("요청 ID req-4b81e0d2");
    // The draft stays and so does the input; the row carries the sentence, with the tint.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 초안");
    expect(qty(1, 1).value).toBe("120");
    expect(screen.getByText("판매 가능 100개 · 20개 부족")).toBeTruthy();
    expect(screen.getByText("판매 가능 0개 · 5개 부족")).toBeTruthy();
    expect(qty(1, 1).closest("tr")!.className).toContain("bg-danger-bg");
    expect(qty(1, 1).getAttribute("aria-invalid")).toBe("true");
    expect(api.apiWrite).toHaveBeenCalledTimes(1);

    // A SKU is a link to the quantity of its row.
    await user.click(within(table).getByRole("link", { name: "TWL-4003" }));
    expect(document.activeElement).toBe(qty(3, 2));
    await user.click(within(alert).getByRole("button", { name: "첫 부족 행으로 이동" }));
    expect(document.activeElement).toBe(qty(1, 1));
  });

  test("a line whose product is switched off shows it before any confirm, from the reference read that asks for inactive products", async () => {
    inactiveSkus = new Set(["TWL-4003"]);
    render(tree("SALES"));
    await loaded();
    await waitFor(() => expect(screen.getByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeTruthy());
    expect(qty(3, 2).closest("tr")!.className).toContain("bg-danger-bg");
    expect(qty(1, 1).closest("tr")!.className).not.toContain("bg-danger-bg");
    // The sellable reference of that line is still the server's number (it is not dropped with the product).
    const reads = api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/stock-balances/"));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((path) => path.includes("include_inactive=1"))).toBe(true);
    // Nothing was sent: the draft is as it was.
    expect(api.apiWrite).not.toHaveBeenCalled();
    // Editing the quantity does not take the message off: the product is still switched off.
    await userEvent.setup().type(qty(3, 2), "1");
    expect(screen.getByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeTruthy();
  });

  test("409 PRODUCT_INACTIVE: a danger alert with the line count, the named row tinted with its sentence, the draft and the input kept", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(problem(409, "PRODUCT_INACTIVE", { products: [{ id: "p-3", sku: "TWL-4003" }] }));
    await user.click(confirmButton());
    const alert = await shown("inactive-product-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(document.activeElement).toBe(alert);
    expect(alert.textContent).toContain("사용 안 함 상품이 있어 확정하지 못했습니다 (1개 품목)");
    expect(alert.textContent).toContain("주문은 초안으로 남아 있고 입력한 품목과 수량은 그대로입니다.");
    expect(alert.textContent).toContain("요청 ID req-4b81e0d2");
    // The generic refusal alert is not drawn next to it.
    expect(slot("rejected-alert")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 초안");
    expect(qty(3, 2).value).toBe("5");
    expect(screen.getByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeTruthy();
    expect(qty(3, 2).closest("tr")!.className).toContain("bg-danger-bg");
    expect(qty(1, 1).closest("tr")!.className).not.toContain("bg-danger-bg");
    await user.click(within(alert).getByRole("button", { name: "해당 행으로 이동" }));
    expect(document.activeElement).toBe(qty(3, 2));
    // Editing the quantity of that row takes the message off.
    await user.type(qty(3, 2), "1");
    expect(screen.queryByText("사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.")).toBeNull();
  });

  test("[재고 다시 읽기] reads the reference numbers again and changes no quantity", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await waitFor(() => expect(screen.getAllByText("36").length).toBeGreaterThan(0));
    api.apiWrite.mockResolvedValue(
      problem(409, "INSUFFICIENT_STOCK", { shortages: [{ sku: "TWL-4003", requestedQuantity: 5, available: 0 }] }),
    );
    await user.click(confirmButton());
    const alert = await shown("shortage-alert");
    const readsBefore = api.apiFetch.mock.calls.filter(([path]) => String(path).includes("/stock-balances/")).length;
    await user.click(within(alert).getByRole("button", { name: /재고 다시 읽기/ }));
    await waitFor(() =>
      expect(api.apiFetch.mock.calls.filter(([path]) => String(path).includes("/stock-balances/")).length).toBeGreaterThan(readsBefore),
    );
    expect(qty(1, 1).value).toBe("120");
    expect(qty(3, 2).value).toBe("5");
  });

  test("409 ORDER_STATE_CONFLICT: the page reads the order again, names its state and version, and the focus is on the summary", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ status: "CONFIRMED", version: 4, confirmed_at: "2026-12-03T06:00:00Z" });
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "DRAFT", currentStatus: "CONFIRMED", providedVersion: 3, currentVersion: 4 },
      });
    });
    await user.click(confirmButton());
    const alert = await shown("state-conflict-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("주문 상태가 바뀌었습니다");
    expect(alert.textContent).toContain("현재 상태");
    expect(alert.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("CONFIRMED");
    expect(alert.textContent).toContain("버전 4");
    expect(alert.textContent).toContain("이미 확정된 주문입니다.");
    expect(alert.textContent).not.toContain("저장하지 않은 수정은 반영되지 않았습니다");
    expect(document.activeElement).toBe(alert);
    // The latest order is on the page, and the button that was pressed is gone.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 확정"));
    expect(screen.queryByRole("button", { name: "주문 확정" })).toBeNull();
  });

  test("409 ORDER_STATE_CONFLICT on a save when the draft moved on: the form shows the server lines, the edits are dropped and no stale edit is sent", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "400");
    api.apiWrite.mockImplementationOnce(async () => {
      current = orderBody({ version: 5, lines: [line(1, 120), line(3, 7)] });
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "DRAFT", currentStatus: "DRAFT", providedVersion: 3, currentVersion: 5 },
      });
    });
    await user.click(saveButton());
    const alert = await shown("state-conflict-alert");
    expect(alert.textContent).toContain("버전 5");
    expect(alert.textContent).toContain("다른 곳에서 고쳐 버전이 달라졌습니다.");
    expect(alert.textContent).not.toContain("그대로 있습니다");
    expect(alert.textContent).toContain("다른 곳에서 먼저 저장해 최신 내용으로 바꿨습니다. 저장하지 않은 수정은 반영되지 않았습니다.");
    expect(document.activeElement).toBe(alert);
    await waitFor(() => expect(qty(1, 1).value).toBe("120"));
    expect(qty(3, 2).value).toBe("7");
    // Not dirty: no unsaved-edit notice, [수정 취소] is gone and [주문 확정] is the way on.
    expect(screen.queryByText("저장하지 않은 수정이 있습니다")).toBeNull();
    expect(screen.queryByRole("button", { name: "수정 취소" })).toBeNull();
    expect((screen.getByRole("button", { name: "주문 확정" }) as HTMLButtonElement).disabled).toBe(false);

    // The next confirm is for the latest saved version and carries no old edit; nothing was sent on top of version 5.
    api.apiWrite.mockResolvedValue(ok(orderBody({ status: "CONFIRMED", version: 6, lines: [line(1, 120), line(3, 7)] })));
    await user.click(confirmButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].body).toEqual({ version: 5 });
    expect(JSON.stringify(sent()[1].body)).not.toContain("400");
    expect((sent()[1].body as { version: number }).version).toBe(5);
  });

  test("409 ORDER_STATE_CONFLICT on a save when the follow-up read fails: the edits stay, the alert uses the server's problem and [다시 시도] reads again", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "400");
    api.apiWrite.mockImplementationOnce(async () => {
      orderResult = lost;
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "DRAFT", currentStatus: "DRAFT", providedVersion: 3, currentVersion: 5 },
      });
    });
    await user.click(saveButton());
    const alert = await shown("state-conflict-alert");
    expect(alert.textContent).toContain("버전 5");
    expect(alert.textContent).not.toContain("최신 버전을 불러왔습니다");
    expect(alert.textContent).not.toContain("저장하지 않은 수정은 반영되지 않았습니다");
    // The cache is older than the conflict: nothing is seeded from it, the edits stay.
    expect(qty(1, 1).value).toBe("400");
    expect(slot("order-state-line")!.textContent).toContain("버전 3");

    orderResult = null;
    current = orderBody({ version: 5, lines: [line(1, 120), line(3, 7)] });
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(qty(1, 1).value).toBe("120"));
    expect(qty(3, 2).value).toBe("7");
    const next = await shown("state-conflict-alert");
    expect(next.textContent).toContain("최신 버전을 불러왔습니다");
    expect(next.textContent).toContain("저장하지 않은 수정은 반영되지 않았습니다");
    expect(within(next).queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  test("409 IDEMPOTENCY_KEY_CONFLICT: the alert and [원래 요청 결과 보기], which leads to this order's detail", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await user.click(confirmButton());
    const alert = await shown("key-conflict-alert");
    expect(alert.textContent).toContain("먼저 보낸 주문 확정 요청과 내용이 다릅니다");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/orders/o-1");
    expect(document.activeElement).toBe(alert);
  });

  test("503 STORAGE_BUSY on a confirm says the order is unchanged; a request that never left says the same", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValueOnce(problem(503, "STORAGE_BUSY"));
    await user.click(confirmButton());
    const busy = await shown("storage-busy-alert");
    expect(busy.textContent).toContain("주문 확정 요청이 처리되지 않았습니다");
    expect(busy.textContent).toContain("주문은 바뀌지 않았습니다.");
    api.apiWrite.mockResolvedValueOnce({ kind: "not-sent" });
    await user.click(confirmButton());
    const notSent = await shown("not-sent-alert");
    expect(notSent.textContent).toContain("주문 확정 요청을 보내지 못했습니다");
    expect(notSent.textContent).toContain("주문은 바뀌지 않았습니다.");
  });

  test("a 403 ROLE_REQUIRED on the write replaces the page with the access state", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    await user.click(confirmButton());
    await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(screen.getByText("이 주문은 관리자와 영업 담당만 고칠 수 있습니다.")).toBeTruthy();
  });

  test("a 404 on the write shows the not-found default, not the role sentence", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await user.click(confirmButton());
    await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
    expect(screen.queryByText("이 주문은 관리자와 영업 담당만 고칠 수 있습니다.")).toBeNull();
  });

  test("the reference numbers are read again each time the page opens (a cached answer is not trusted)", async () => {
    const user = userEvent.setup();
    const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "SALES" as const }, canSwitch: true, userId, displayName: "김서연" };
    function Toggle() {
      const [on, setOn] = useState(true);
      return (
        <>
          <button onClick={() => setOn((value) => !value)}>토글</button>
          {on && <OrderDetail orderId="o-1" />}
        </>
      );
    }
    render(
      <AuthRequiredContext.Provider value={() => {}}>
        <ShellContext.Provider value={shell}>
          <QueryProvider userId={userId} orgId={orgId}>
            <ToastProvider>
              <Toggle />
            </ToastProvider>
          </QueryProvider>
        </ShellContext.Provider>
      </AuthRequiredContext.Provider>,
    );
    await loaded();
    const stockReads = () => api.apiFetch.mock.calls.filter(([path]) => String(path).includes("/stock-balances/")).length;
    await waitFor(() => expect(stockReads()).toBe(2));
    await user.click(screen.getByRole("button", { name: "토글" }));
    await user.click(screen.getByRole("button", { name: "토글" }));
    await loaded();
    await waitFor(() => expect(stockReads()).toBe(4));
  });
});

describe("a result that is not known", () => {
  test("an unconfirmed confirm locks the editor: quantities and delete are read-only, so no new edit or save can start", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue({ kind: "problem", problem: { status: 500, code: "INTERNAL_ERROR", requestId: "req-lost-9" } });
    await user.click(confirmButton());
    await shown("pending-order-alert");
    expect(qty(1, 1).readOnly).toBe(true);
    expect(qty(3, 2).readOnly).toBe(true);
    expect((screen.getByRole("button", { name: "2행 TWL-4003 삭제" }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(qty(1, 1), "9");
    expect(qty(1, 1).value).toBe("120");
    expect(screen.queryByRole("button", { name: /초안 저장/ })).toBeNull();
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("confirm: it blocks the same action with the request ID and [결과 확인]; the check reads the order first and counts CONFIRMED as done, sending nothing again", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue({ kind: "problem", problem: { status: 500, code: "INTERNAL_ERROR", requestId: "req-lost-1" } });
    await user.click(confirmButton());
    const pending = await shown("pending-order-alert");
    expect(pending.getAttribute("role")).toBe("alert");
    expect(pending.textContent).toContain("주문 확정 결과를 아직 확인하지 못했습니다");
    expect(pending.textContent).toContain("요청 ID req-lost-1");
    expect(pending.textContent).toContain("결과를 확인할 때까지 이 주문은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.");
    expect(confirmButton().disabled).toBe(true);
    // No number or state is guessed: the page still says what the server said before.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 초안");

    current = orderBody({ status: "CONFIRMED", version: 4, confirmed_at: "2026-12-03T06:00:00Z" });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(slot("confirm-success-alert")).not.toBeNull());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 확정"));
    expect(slot("pending-order-alert")).toBeNull();
  });

  test("confirm: a lost confirm and then someone cancelled the order: the check reads CANCELLED, sends nothing again and does not say 「주문을 확정했습니다」", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(lost);
    await user.click(confirmButton());
    const pending = await shown("pending-order-alert");

    current = orderBody({
      status: "CANCELLED",
      version: 5,
      confirmed_at: "2026-12-03T06:00:00Z",
      cancelled_at: "2026-12-03T06:10:00Z",
      cancelled_by: { user_id: "user-2", display_name: "이하준" },
    });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 취소됨"));
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    expect(slot("pending-order-alert")).toBeNull();
    expect(slot("confirm-success-alert")).toBeNull();
  });

  test("confirm: when the order still shows a DRAFT the check sends the confirm once more with the same key", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValueOnce(lost);
    await user.click(confirmButton());
    const pending = await shown("pending-order-alert");
    api.apiWrite.mockImplementationOnce(async () => {
      current = orderBody({ status: "CONFIRMED", version: 4, confirmed_at: "2026-12-03T06:00:00Z" });
      return ok(current);
    });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    await waitFor(() => expect(slot("confirm-success-alert")).not.toBeNull());
  });

  test("save: the check does not read the order, it sends the same key and body once more; success is the saved order", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await editFirstQuantity(user, "400");
    api.apiWrite.mockResolvedValueOnce(lost);
    await user.click(saveButton());
    const pending = await shown("pending-order-alert");
    expect(pending.textContent).toContain("초안 저장 결과를 아직 확인하지 못했습니다");
    // The same action is blocked on this order; the edits are readonly.
    expect(saveButton().disabled).toBe(true);
    expect(confirmButton().disabled).toBe(true);
    expect(qty(1, 1).readOnly).toBe(true);

    const readsBefore = orderReads();
    api.apiWrite.mockImplementationOnce(async () => {
      current = orderBody({ version: 4, lines: [line(1, 400), line(3, 5)] });
      return ok(current);
    });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(second.method).toBe("PATCH");
    // The only reads after the check are the page's own reread of the saved order.
    await waitFor(() => expect(slot("order-state-line")!.textContent).toContain("버전 4"));
    expect(orderReads()).toBeGreaterThanOrEqual(readsBefore);
    expect(slot("pending-order-alert")).toBeNull();
  });
});

// ---- 거래처 (1.0 기능 4) -----------------------------------------------------------------------------------------------
describe("the customer of the order", () => {
  const trigger = () => screen.getByRole("button", { name: /^거래처 선택/ }) as HTMLButtonElement;
  const clear = () => screen.getByRole("button", { name: /^거래처 지우기/ });
  const unsaved = () => screen.queryByText("저장하지 않은 수정이 있습니다");

  async function pickCustomer(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(trigger());
    const modal = await screen.findByRole("dialog", { name: "거래처 선택" });
    await user.type(within(modal).getByRole("combobox"), name);
    await waitFor(() => expect(within(modal).queryAllByRole("option")).toHaveLength(1));
    await waitFor(() => expect(within(modal).getByRole("listbox").getAttribute("aria-busy")).toBeNull());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "거래처 선택" })).toBeNull());
  }

  test("a draft shows its customer in the field and is not edited by showing it", async () => {
    current = orderBody({ customer: refOf(1, "해든유통(가상)") });
    render(tree("SALES"));
    await loaded();
    expect(trigger().textContent).toContain("해든유통(가상)");
    expect(slot("order-customer-field")!.textContent).toContain("선택");
    expect(unsaved()).toBeNull();
    expect(screen.queryByRole("button", { name: /초안 저장/ })).toBeNull();
  });

  test("a draft with no customer shows the hint; picking one makes the draft unsaved and the save sends customer_id with the lines and the version", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    expect(trigger().textContent).toContain("거래처를 검색해 선택하세요 (선택)");
    expect(screen.queryByRole("button", { name: /^거래처 지우기/ })).toBeNull();
    await pickCustomer(user, "모아마트");
    expect(trigger().textContent).toContain("모아마트 본점(가상)");
    expect(await screen.findByText("저장하지 않은 수정이 있습니다")).toBeTruthy();
    expect(confirmButton().disabled || confirmButton().getAttribute("aria-disabled") === "true").toBe(true);

    const saved = orderBody({ version: 4, customer: refOf(2, "모아마트 본점(가상)") });
    api.apiWrite.mockImplementation(async () => {
      current = saved;
      return ok(saved);
    });
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({
      version: 3,
      lines: [{ product_id: "p-1", quantity: 120, unit_price: null }, { product_id: "p-3", quantity: 5, unit_price: null }],
      customer_id: "c-2",
    });
    await waitFor(() => expect(unsaved()).toBeNull());
    expect(trigger().textContent).toContain("모아마트 본점(가상)");
  });

  test("[지우기] takes the customer off: unsaved until saved, the body has customer_id null", async () => {
    current = orderBody({ customer: refOf(1, "해든유통(가상)") });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.click(clear());
    expect(trigger().textContent).toContain("거래처를 검색해 선택하세요");
    expect(await screen.findByText("저장하지 않은 수정이 있습니다")).toBeTruthy();
    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4 })));
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect((sent()[0].body as { customer_id: unknown }).customer_id).toBeNull();
  });

  test("[수정 취소] puts the saved customer back", async () => {
    current = orderBody({ customer: refOf(1, "해든유통(가상)") });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await pickCustomer(user, "모아마트");
    expect(trigger().textContent).toContain("모아마트 본점(가상)");
    await user.click(screen.getByRole("button", { name: "수정 취소" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "수정 버리기" }));
    expect(trigger().textContent).toContain("해든유통(가상)");
    expect(unsaved()).toBeNull();
  });

  test("a customer that was switched off later keeps its name with 「사용 안 함」 and goes on being sent as it is", async () => {
    current = orderBody({ customer: refOf(3, "우리집 인테리어(가상)", false) });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    expect(trigger().textContent).toContain("우리집 인테리어(가상)");
    expect(trigger().textContent).toContain("사용 안 함");
    expect(slot("order-customer-field")!.textContent).toContain("다른 주문에는 고를 수 없습니다");
    await editFirstQuantity(user);
    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4, customer: refOf(3, "우리집 인테리어(가상)", false) })));
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect((sent()[0].body as { customer_id: unknown }).customer_id).toBe("c-3");
  });

  test("the 400 about the customer lands on the customer field and the leave sentence names a customer edit", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await pickCustomer(user, "모아마트");
    api.apiWrite.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/customer_id", message: "사용 안 함 거래처는 고를 수 없습니다." }] },
    } as ApiResult);
    await user.click(saveButton());
    const field = slot("order-customer-field")!;
    expect(await within(field).findByText("사용 안 함 거래처는 고를 수 없습니다.")).toBeTruthy();
    expect(trigger().className).toContain("border-invalid");
    expect(document.activeElement).toBe(trigger());
    expect(slot("invalid-input-alert")!.textContent).toContain("거래처: 사용 안 함 거래처는 고를 수 없습니다.");
    // Clearing the customer drops the sentence.
    await user.click(clear());
    expect(within(field).queryByRole("alert")).toBeNull();
  });

  test("a confirmed order and a warehouse view show the customer as a line, 「-」 with the hidden words when there is none", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z", customer: refOf(1, "해든유통(가상)") });
    const first = render(tree("SALES"));
    await loaded();
    const line = slot("order-customer-line")!;
    expect(line.textContent).toBe("거래처해든유통(가상)");
    expect(screen.queryByRole("button", { name: /^거래처 선택/ })).toBeNull();
    first.unmount();

    current = orderBody({ customer: null });
    render(tree("WAREHOUSE"));
    await loaded();
    const none = slot("order-customer-line")!;
    expect(none.textContent).toBe("거래처-거래처 없음");
    const dash = within(none).getByText("거래처 없음");
    expect(dash.className).toContain("sr-only");
    expect(dash.parentElement!.className).toContain("text-muted");
  });

  test("an inactive customer on a shipped order still shows its name with the tag", async () => {
    current = orderBody({ status: "SHIPPED", version: 6, confirmed_at: "2026-12-01T07:40:00Z", shipped_at: "2026-12-02T07:40:00Z", customer: refOf(3, "우리집 인테리어(가상)", false) });
    render(tree("ADMIN"));
    await loaded();
    expect(slot("order-customer-line")!.textContent).toBe("거래처우리집 인테리어(가상)사용 안 함");
  });
});

// ---- 1.0 기능 7: 단가와 금액 (SB-ERP-S07-1440-price-draft, -price-error, -price-confirmed, -390-price) ------------------------------
const pricedLine = (n: number, quantity: number, unitPrice: number | null) => ({
  ...line(n, quantity),
  unit_price: unitPrice,
  line_amount: unitPrice === null ? null : quantity * unitPrice,
});
const priceBox = (n: number, row: number) => screen.getByRole("textbox", { name: `${row}행 TWL-${4000 + n} 단가(원)` }) as HTMLInputElement;
const totalOf = () => slot("order-total")!;

describe("unit price and amount", () => {
  test("a saved draft shows the server's amounts and total (text-strong, no 「예상」); a changed price turns that amount and the total into estimates", async () => {
    current = orderBody({ lines: [pricedLine(1, 120, 8900), pricedLine(3, 5, 32000)], order_total: 1_228_000 });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    expect(priceBox(1, 1).value).toBe("8,900");
    expect(priceBox(3, 2).value).toBe("32,000");
    expect(screen.getByText("1,068,000원").className).toContain("text-strong");
    expect(screen.getByText("160,000원").className).toContain("text-strong");
    expect(totalOf().textContent).toContain("주문 합계");
    expect(within(totalOf()).getByText("1,228,000원").className).toContain("text-strong");
    expect(screen.queryByText(/^예상 /)).toBeNull();

    await user.clear(priceBox(3, 2));
    await user.type(priceBox(3, 2), "40000");
    expect(screen.getByText("예상 200,000원").className).toContain("text-muted");
    expect(screen.getByText("1,068,000원").className).toContain("text-strong");
    expect(totalOf().textContent).toContain("예상 합계");
    expect(totalOf().textContent).toContain("1,268,000원");
    expect(totalOf().textContent).toContain("고친 값이 저장되기 전입니다 · 부가세 별도 계산 안 함");
    // A changed price is an unsaved edit: [초안 저장] is the accent and [주문 확정] waits for the save.
    expect(saveButton().className).toContain("bg-accent");
    expect(confirmButton().disabled).toBe(true);
  });

  test("[초안 저장] sends each line's unit price as a number, the line without one sends none, and the server's amounts replace the estimates", async () => {
    current = orderBody({ lines: [pricedLine(1, 120, 8900), pricedLine(3, 5, null)], order_total: 1_068_000 });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(priceBox(3, 2), "32000");
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ version: 4, lines: [pricedLine(1, 120, 8900), pricedLine(3, 5, 32000)], order_total: 1_228_000 });
      return ok(current);
    });
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({
      version: 3,
      lines: [
        { product_id: "p-1", quantity: 120, unit_price: 8900 },
        { product_id: "p-3", quantity: 5, unit_price: 32000 },
      ],
      customer_id: null,
    });
    await waitFor(() => expect(within(totalOf()).getByText("1,228,000원").className).toContain("text-strong"));
    expect(totalOf().textContent).toContain("주문 합계");
    expect(screen.queryByText(/^예상 /)).toBeNull();
  });

  test("a 400 on a line's unit price goes under that price field and into the summary", async () => {
    current = orderBody({ lines: [pricedLine(1, 120, 8900), pricedLine(3, 5, 32000)], order_total: 1_228_000 });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(priceBox(1, 1), "0");
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/lines/0/unit_price", message: "단가는 0 이상 100,000,000 이하로 입력하세요." }] }),
    );
    await user.click(saveButton());
    expect((await screen.findAllByText("단가는 0 이상 100,000,000 이하로 입력하세요.")).length).toBeGreaterThan(0);
    expect(priceBox(1, 1).getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(priceBox(1, 1)));
    expect(slot("invalid-input-alert")!.textContent).toContain("1행 단가");
    // Editing the price takes the message off that row.
    await user.type(priceBox(1, 1), "0");
    await waitFor(() => expect(priceBox(1, 1).getAttribute("aria-invalid")).toBeNull());
  });

  test("409 UNIT_PRICE_REQUIRED: a danger alert with the count, the named row tinted with 「단가를 입력하세요.」, the focus on its unit price, the draft kept", async () => {
    current = orderBody({ lines: [pricedLine(1, 120, 8900), pricedLine(3, 5, null)], order_total: 1_068_000 });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockResolvedValue(
      problem(409, "UNIT_PRICE_REQUIRED", { missingPrices: [{ lineId: "ol-3", sku: "TWL-4003", position: 2 }] }),
    );
    await user.click(confirmButton());
    const alert = await shown("missing-price-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("주문을 확정하지 못했습니다");
    expect(alert.textContent).toContain("단가를 입력하지 않은 품목이 1개 있습니다. 표시된 행에 단가를 입력한 뒤 다시 확정하세요. 초안은 그대로 남아 있습니다.");
    expect(alert.textContent).toContain("요청 ID req-4b81e0d2");
    // The generic refusal alert is not drawn next to it, and the draft stays a draft.
    expect(slot("rejected-alert")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001286 초안");
    expect(priceBox(3, 2).closest("tr")!.className).toContain("bg-danger-bg");
    expect(priceBox(1, 1).closest("tr")!.className).not.toContain("bg-danger-bg");
    const message = screen.getByText("단가를 입력하세요.");
    expect(message.className).toContain("text-danger-text");
    expect(priceBox(3, 2).getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(priceBox(3, 2)));
    // The saved total stays the server's and leaves the unpriced line out.
    expect(totalOf().textContent).toContain("주문 합계");
    expect(totalOf().textContent).toContain("단가가 없는 1행은 합계에 넣지 않았습니다");
    // [해당 행으로 이동] leads to the unit price again; typing a price takes the sentence off.
    await user.click(within(alert).getByRole("button", { name: "해당 행으로 이동" }));
    expect(document.activeElement).toBe(priceBox(3, 2));
    await user.type(priceBox(3, 2), "7");
    expect(screen.queryByText("단가를 입력하세요.")).toBeNull();
    expect(priceBox(3, 2).closest("tr")!.className).not.toContain("bg-danger-bg");
    expect(sent()).toHaveLength(1);
    expect(sent()[0].path).toBe(confirmUrl);
  });

  test("a CONFIRMED order shows the locked unit prices, amounts and the total as text for every role, with the sentences of the sheet", async () => {
    current = orderBody({
      status: "CONFIRMED",
      version: 5,
      confirmed_at: "2026-12-01T07:40:00Z",
      lines: [pricedLine(1, 120, 8900), pricedLine(3, 30, 32000)],
      order_total: 2_028_000,
    });
    render(tree("WAREHOUSE"));
    await loaded();
    expect(screen.queryByRole("textbox")).toBeNull();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["#", "SKU", "상품", "수량", "출고", "반품", "단가", "금액"]);
    expect(within(table).getByText("8,900원").className).toContain("num");
    expect(within(table).getByText("1,068,000원").className).toContain("text-strong");
    expect(within(totalOf()).getByText("2,028,000원").className).toContain("text-strong");
    expect(totalOf().textContent).toContain("주문 합계");
    expect(totalOf().textContent).toContain("확정 뒤에는 단가를 바꿀 수 없습니다 · 부가세 별도 계산 안 함");
    expect(screen.queryByText(/^예상 /)).toBeNull();
  });

  test("an order stored before prices existed shows 「-」 for its prices and amounts and a total of 「-」 with the caption", async () => {
    current = orderBody({ status: "SHIPPED", version: 6, confirmed_at: "2026-12-01T07:40:00Z", shipped_at: "2026-12-02T07:40:00Z" });
    render(tree("ADMIN"));
    await loaded();
    const table = screen.getByRole("table");
    expect(within(table).getAllByText("-").length).toBeGreaterThanOrEqual(4);
    expect(within(totalOf()).getByText("-")).toBeTruthy();
    expect(totalOf().textContent).toContain("단가가 없는 2행은 합계에 넣지 않았습니다");
  });

  test("below 768px a confirmed order's cards carry the unit price and the amount lines and the total sits under them", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 767"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    current = orderBody({
      status: "CONFIRMED",
      version: 5,
      confirmed_at: "2026-12-01T07:40:00Z",
      lines: [pricedLine(1, 120, 8900)],
      order_total: 1_068_000,
    });
    render(tree("SALES"));
    const cards = await screen.findByRole("list", { name: "품목 목록" });
    const card = within(cards).getAllByRole("listitem")[0];
    // 2.0 I-4 (SB-ERP-S07-390-partial 2번): a confirmed order's card has two lines, 「수량 n · 출고 n · 단가」 and the amount at the right.
    expect(card.textContent).toContain("수량 120 · 출고 - · 반품 - · 8,900원");
    expect(within(card).getByText("1,068,000원").className).toContain("text-strong");
    expect(within(totalOf()).getByText("1,068,000원")).toBeTruthy();
  });
});

// 2.0 I-1: 원본 주문번호 (SB-ERP-S06-1440-external 3·4번, SB-ERP-S07-1440-confirmed 4번).
describe("the original order number of the order", () => {
  const field = () => screen.getByRole("textbox", { name: /^원본 주문번호/ }) as HTMLInputElement;
  const unsaved = () => screen.queryByText("저장하지 않은 수정이 있습니다");
  const existingLink = () => screen.queryByRole("link", { name: /기존 주문/ });

  test("a draft shows the saved number in the field and is not edited by showing it", async () => {
    current = orderBody({ external_order_no: "ORD-20261201-0457" });
    render(tree("SALES"));
    await loaded();
    expect(field().value).toBe("ORD-20261201-0457");
    expect(field().getAttribute("placeholder")).toBe("예: ORD-20261203-0112");
    expect(field().className).toContain("font-mono");
    expect(field().getAttribute("maxlength")).toBeNull();
    expect(slot("order-external-no-field")!.textContent).toContain("선택");
    expect(unsaved()).toBeNull();
    // The field sits beside the customer field in one header row.
    const row = slot("order-header-fields")!;
    expect(row.contains(slot("order-customer-field"))).toBe(true);
    expect(row.contains(slot("order-external-no-field"))).toBe(true);
  });

  test("an order without a number has an empty field; typing makes the draft unsaved and the save sends the number trimmed, then the draft is saved again", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    expect(field().value).toBe("");
    await user.type(field(), "  ord-1  ");
    expect(await screen.findByText("저장하지 않은 수정이 있습니다")).toBeTruthy();
    const saved = orderBody({ version: 4, external_order_no: "ord-1" });
    api.apiWrite.mockImplementation(async () => {
      current = saved;
      return ok(saved);
    });
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({
      version: 3,
      lines: [{ product_id: "p-1", quantity: 120, unit_price: null }, { product_id: "p-3", quantity: 5, unit_price: null }],
      customer_id: null,
      external_order_no: "ord-1",
    });
    await waitFor(() => expect(unsaved()).toBeNull());
    expect(field().value).toBe("ord-1");
  });

  test("a save that did not touch the number does not send it (the server keeps it)", async () => {
    current = orderBody({ external_order_no: "ORD-1" });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.clear(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }));
    await user.type(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }), "7");
    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4, external_order_no: "ORD-1" })));
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).not.toHaveProperty("external_order_no");
  });

  test("clearing the field is an edit that sends null, and spaces alone count as empty", async () => {
    current = orderBody({ external_order_no: "ORD-1" });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.clear(field());
    await user.type(field(), "   ");
    expect(await screen.findByText("저장하지 않은 수정이 있습니다")).toBeTruthy();
    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4 })));
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect((sent()[0].body as { external_order_no: unknown }).external_order_no).toBeNull();
  });

  test("typing the same number again with other spaces is no edit", async () => {
    current = orderBody({ external_order_no: "ORD-1" });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(field(), "  ");
    expect(unsaved()).toBeNull();
  });

  test("409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: the field says it and links to the order that has the number, the input stays and takes the focus, no alert is added", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(field(), "ORD-20261130-0388");
    api.apiWrite.mockResolvedValue(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    const alert = await within(slot("order-external-no-field")!).findByRole("alert");
    expect(alert.textContent).toBe("이미 등록된 원본 주문번호입니다");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toContain(alert.id);
    expect(field().value).toBe("ORD-20261130-0388");
    expect(document.activeElement).toBe(field());
    expect(existingLink()!.getAttribute("href")).toBe("/o/org-1/orders/o-9");
    expect(existingLink()!.textContent).toContain("SO-2026-001279");
    // Nothing else tells it: no rejected alert, and the draft is still unsaved.
    expect(screen.queryByText(/요청을 처리하지 못했습니다/)).toBeNull();
    expect(unsaved()).toBeTruthy();
    // Typing takes the sentence and the link away.
    await user.type(field(), "1");
    expect(within(slot("order-external-no-field")!).queryByRole("alert")).toBeNull();
    expect(existingLink()).toBeNull();
  });

  test("the field does not cut the text: a pasted space and 64 characters are kept, and 65 is a field error that stops the save", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    expect(field().getAttribute("maxlength")).toBeNull();
    await user.click(field());
    await user.paste(` ${"A".repeat(64)} `);
    expect(within(slot("order-external-no-field")!).queryByRole("alert")).toBeNull();
    api.apiWrite.mockResolvedValue(ok(orderBody({ version: 4, external_order_no: "A".repeat(64) })));
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect((sent()[0].body as { external_order_no: unknown }).external_order_no).toBe("A".repeat(64));

    await user.clear(field());
    await user.paste("B".repeat(65));
    expect((await within(slot("order-external-no-field")!).findByRole("alert")).textContent).toBe("원본 주문번호는 64자 이하로 입력하세요.");
    await user.click(saveButton());
    expect(sent()).toHaveLength(1);
    expect(document.activeElement).toBe(field());
    expect(field().value).toHaveLength(65);
    await user.type(field(), "{Backspace}");
    expect(within(slot("order-external-no-field")!).queryByRole("alert")).toBeNull();
  });

  test("a lost save, then [결과 확인] replays the stored 409: the field error and the link, the form is free again", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(field(), "ORD-20261130-0388");
    api.apiWrite.mockResolvedValue({ kind: "problem", problem: { status: 500, code: "INTERNAL_ERROR", requestId: "req-lost-3" } });
    await user.click(saveButton());
    const pending = await shown("pending-order-alert");
    api.apiWrite.mockResolvedValue(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));

    expect((await within(slot("order-external-no-field")!).findByRole("alert")).textContent).toBe("이미 등록된 원본 주문번호입니다");
    expect(existingLink()!.getAttribute("href")).toBe("/o/org-1/orders/o-9");
    expect(document.activeElement).toBe(field());
    expect(field().readOnly).toBe(false);
    expect(slot("pending-order-alert")).toBeNull();
    expect(saveButton().disabled).toBe(false);
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
  });

  test("a 400 on /external_order_no goes under the field and into the summary, and the focus goes to the field", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.type(field(), "ORD-1");
    api.apiWrite.mockResolvedValue(
      problem(400, "INVALID_INPUT", { errors: [{ field: "/external_order_no", message: "사용할 수 없는 문자가 있습니다." }] }),
    );
    await user.click(saveButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    const alert = await within(slot("order-external-no-field")!).findByRole("alert");
    expect(alert.textContent).toBe("사용할 수 없는 문자가 있습니다.");
    expect(document.activeElement).toBe(field());
    expect(existingLink()).toBeNull();
    expect(screen.getByRole("link", { name: /원본 주문번호/ })).toBeTruthy();
  });

  test("a confirmed order shows the number as a read-only line beside the customer, 「-」 with the hidden words when it has none", async () => {
    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z", external_order_no: "ORD-20261201-0457" });
    const { unmount } = render(tree("SALES"));
    await loaded();
    expect(screen.queryByRole("textbox", { name: /^원본 주문번호/ })).toBeNull();
    const line = slot("order-external-no-line")!;
    expect(line.textContent).toBe("원본 주문번호ORD-20261201-0457");
    expect(within(line).getByText("ORD-20261201-0457").className).toContain("font-mono");
    expect(slot("order-customer-line")!.parentElement).toBe(line.parentElement);
    unmount();

    current = orderBody({ status: "CONFIRMED", version: 5, confirmed_at: "2026-12-01T07:40:00Z" });
    render(tree("SALES"));
    await loaded();
    const none = slot("order-external-no-line")!;
    expect(within(none).getByText("원본 주문번호 없음").className).toContain("sr-only");
    expect(none.textContent).toContain("-");
  });

  test("a cancelled order keeps its number on the page", async () => {
    current = orderBody({
      status: "CANCELLED",
      version: 6,
      confirmed_at: "2026-12-01T07:40:00Z",
      cancelled_at: "2026-12-02T07:40:00Z",
      cancelled_by: { user_id: "user-2", display_name: "김서연" },
      external_order_no: "ORD-20261201-0457",
    });
    render(tree("ADMIN"));
    await loaded();
    expect(slot("order-external-no-line")!.textContent).toContain("ORD-20261201-0457");
  });

  test("WAREHOUSE sees a draft's number as a read-only line", async () => {
    current = orderBody({ external_order_no: "ORD-1" });
    render(tree("WAREHOUSE"));
    await loaded();
    expect(screen.queryByRole("textbox", { name: /^원본 주문번호/ })).toBeNull();
    expect(slot("order-external-no-line")!.textContent).toContain("ORD-1");
  });
});
