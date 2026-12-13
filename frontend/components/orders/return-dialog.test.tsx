import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { ToastProvider } from "@/components/ui/toast";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { OrderDetail } from "./order-detail";

// ERP-S17 반품 등록(2.0 I-5, SB-ERP-S17-1440 / -390, SB-ERP-S07-1440-returned / -closed / -partial, SB-09-1 입력 폐기): 출고된 주문의 [반품 등록].

const orgId = "org-1";
const userId = "user-1";
const orderUrl = `/api/v1/organizations/${orgId}/orders/o-1/`;
const returnUrl = `${orderUrl}return/`;

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req_8e13a4cc", ...extra } } as ApiResult;
}

const line = (n: number, quantity: number, shipped: number, returned = 0) => ({
  id: `ol-${n}`,
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  quantity,
  shipped_quantity: shipped,
  returned_quantity: returned,
});
const shipment = {
  id: "sh-1",
  shipment_no: "SH-2026-000187",
  shipped_at: "2026-12-03T06:20:00Z",
  shipped_by: { user_id: "user-2", display_name: "김서연" },
  lines: [
    { line_id: "ol-1", product: { id: "p-1", sku: "TWL-4001", name: "수건 1호" }, quantity: 360 },
    { line_id: "ol-3", product: { id: "p-3", sku: "TWL-4003", name: "수건 3호" }, quantity: 125 },
  ],
};
const orderBody = (over: Record<string, unknown> = {}) => ({
  id: "o-1",
  order_no: "SO-2026-001284",
  status: "SHIPPED",
  version: 8,
  customer: { id: "c-1", name: "해든유통(가상)", is_active: true },
  lines: [line(1, 360, 360), line(3, 125, 125), line(4, 48, 48)],
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-03T07:40:00Z",
  confirmed_at: "2026-12-01T07:40:00Z",
  shipped_at: "2026-12-03T06:20:00Z",
  shipments: [shipment],
  returns: [],
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-1`,
  ...over,
});
const returnRecord = (no: string, lines: [number, number][], reason = "DEFECT_DAMAGE", note: string | null = null) => ({
  id: `rt-${no}`,
  return_no: no,
  created_at: "2026-12-12T01:02:00Z",
  reason,
  note,
  created_by: { user_id: "user-1", display_name: "박도윤" },
  lines: lines.map(([n, quantity]) => ({ line_id: `ol-${n}`, product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` }, quantity })),
});
const page = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, results });

let current: Record<string, unknown>;
let movements: unknown[];
let readQueue: Array<() => Promise<ApiResult>>;

function tree(role: "ADMIN" | "SALES" | "WAREHOUSE" = "WAREHOUSE"): ReactNode {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: true, userId, displayName: "박도윤" };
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

const sent = () => api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot=${name}]`);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  current = orderBody();
  movements = [];
  readQueue = [];
  vi.stubGlobal("location", {
    assign: vi.fn(),
    href: `http://localhost/o/${orgId}/orders/o-1`,
    origin: "http://localhost",
    pathname: `/o/${orgId}/orders/o-1`,
    search: "",
    hash: "",
  });
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  let reads = 0;
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path === orderUrl) {
      reads += 1;
      const queued = reads > 1 ? readQueue.shift() : undefined;
      return queued ? queued() : ok(current);
    }
    if (path.includes("/stock-movements/")) return ok(page(movements));
    throw new Error(`unexpected read ${path}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

async function loaded() {
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(slot("order-lines")).not.toBeNull());
}
const pageButton = () => screen.getAllByRole("button", { name: "반품 등록", hidden: true }).find((button) => !button.closest("[role=dialog]")) as HTMLButtonElement;
async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(pageButton());
  return screen.findByRole("dialog", { name: "반품 등록" });
}
const recordButton = () => within(screen.getByRole("dialog")).getByRole("button", { name: /^반품 등록$|^등록 중$/ }) as HTMLButtonElement;
const box = (dialog: HTMLElement, sku: string) => within(dialog).getByRole("textbox", { name: `${sku} 반품 수량` }) as HTMLInputElement;
const phone = () => {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};

describe("who sees [반품 등록] and when", () => {
  test("ADMIN and WAREHOUSE see it on a shipped order, SALES does not", async () => {
    const warehouse = render(tree("WAREHOUSE"));
    await loaded();
    expect(pageButton()).toBeTruthy();
    warehouse.unmount();
    const admin = render(tree("ADMIN"));
    await loaded();
    expect(pageButton()).toBeTruthy();
    admin.unmount();
    render(tree("SALES"));
    await loaded();
    expect(screen.queryByRole("button", { name: "반품 등록" })).toBeNull();
  });

  test("a closed order and a partly shipped order show it too; an order that was never shipped does not", async () => {
    current = orderBody({ status: "CLOSED", closed_at: "2026-12-04T00:00:00Z", closed_by: { user_id: "user-2", display_name: "이하준" }, shipped_at: null, lines: [line(1, 360, 200), line(3, 125, 125), line(4, 48, 0)] });
    const closed = render(tree());
    await loaded();
    expect(pageButton()).toBeTruthy();
    closed.unmount();
    current = orderBody({ status: "PARTIALLY_SHIPPED", shipped_at: null, lines: [line(1, 360, 200), line(3, 125, 0), line(4, 48, 0)] });
    const partial = render(tree());
    await loaded();
    expect(Array.from(document.querySelectorAll("[data-bottom-bar] button")).map((button) => button.textContent?.replace("기록 중", ""))).toEqual(["잔량 취소", "반품 등록", "남은 수량 출고"]);
    partial.unmount();
    current = orderBody({ status: "CONFIRMED", shipped_at: null, shipments: [], lines: [line(1, 360, 0), line(3, 125, 0), line(4, 48, 0)] });
    render(tree());
    await loaded();
    expect(screen.queryByRole("button", { name: "반품 등록" })).toBeNull();
  });

  test("when nothing is left to return the button is not drawn", async () => {
    current = orderBody({ lines: [line(1, 360, 360, 360), line(3, 125, 125, 125), line(4, 48, 48, 48)] });
    render(tree());
    await loaded();
    expect(screen.queryByRole("button", { name: "반품 등록" })).toBeNull();
  });

  test("the item table has a 반품 column that is 「-」 for zero, and the records list names the returns with their reason", async () => {
    current = orderBody({
      lines: [line(1, 360, 360, 20), line(3, 125, 125), line(4, 48, 48)],
      returns: [returnRecord("RT-2026-000044", [[1, 20]])],
      version: 9,
    });
    render(tree());
    await loaded();
    const table = within(slot("order-lines")!).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["#", "SKU", "상품", "수량", "출고", "반품", "단가", "금액"]);
    const cells = Array.from(table.querySelectorAll("[data-slot=returned-quantity]")).map((cell) => cell.textContent);
    expect(cells).toEqual(["20", "-", "-"]);
    const rows = within(slot("order-records")!).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.getAttribute("data-record"))).toEqual(["반품", "출고"]);
    expect(rows[0].textContent).toContain("RT-2026-000044");
    expect(rows[0].textContent).toContain("TWL-4001 20 · 불량·파손");
    expect(rows[0].textContent).toContain("박도윤");
    expect(within(rows[0]).getByRole("link", { name: "RT-2026-000044" }).getAttribute("href")).toBe("#order-history-title");
  });
});

describe("the stock history", () => {
  test("a RETURN movement is a type of its own: the word 「반품」, the SKU and +n on the on-hand column", async () => {
    movements = [
      {
        id: "m-return-1",
        type: "RETURN",
        product: { id: "p-1", sku: "TWL-4001", name: "수건 1호" },
        on_hand_delta: 20,
        reserved_delta: 0,
        source: { type: "SALES_ORDER", order_id: "o-1", order_line_id: "ol-1", order_no: "SO-2026-001284", return_id: "rt-1", return_no: "RT-2026-000044" },
        actor: { user_id: "user-1", display_name: "박도윤" },
        occurred_at: "2026-12-12T01:02:00Z",
      },
    ];
    render(tree());
    await loaded();
    const list = await waitFor(() => {
      const node = slot("order-history-list");
      expect(node).not.toBeNull();
      return node!;
    });
    const row = within(list).getAllByRole("listitem")[0];
    expect(row.textContent).toContain("반품 · TWL-4001");
    expect(row.textContent).toContain("+20");
    expect(row.textContent).toContain("박도윤");
  });
});

describe("the dialog", () => {
  test("opens with the order and the customer, one quantity box per line starting at 0, and the focus on [돌아가기]", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "돌아가기" }));
    expect(dialog.textContent).toContain("SO-2026-001284 · 해든유통(가상)");
    const table = within(dialog).getByRole("region", { name: "반품 품목" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["SKU · 상품", "출고", "가능", "반품 수량"]);
    expect(within(dialog).getAllByRole("textbox", { name: /반품 수량$/ }).map((field) => (field as HTMLInputElement).value)).toEqual(["0", "0", "0"]);
    expect(within(dialog).getAllByRole("radio").map((radio) => radio.parentElement?.textContent)).toEqual(["고객 변심", "불량·파손", "오배송", "기타"]);
    expect((within(dialog).getAllByRole("radio") as HTMLInputElement[]).some((radio) => radio.checked)).toBe(false);
    expect(slot("return-summary")!.textContent).toContain("반품 요약 · 재고 +0개 · 품목 0개");
    expect(slot("return-summary")!.textContent).toContain("실재고와 판매 가능이 같은 수량만큼 늘어납니다. 예약은 바뀌지 않습니다.");
    expect(box(dialog, "TWL-4001").getAttribute("inputmode")).toBe("numeric");
  });

  test("the summary follows the boxes, a box takes digits only and Enter does not send", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "2a,0");
    expect(box(dialog, "TWL-4001").value).toBe("20");
    await user.clear(box(dialog, "TWL-4004"));
    await user.type(box(dialog, "TWL-4004"), "5{Enter}");
    expect(slot("return-summary")!.textContent).toContain("재고 +25개 · 품목 2개");
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("a line with nothing returnable keeps its row with 「-」 instead of a box", async () => {
    current = orderBody({ lines: [line(1, 360, 360, 360), line(3, 125, 125, 5), line(4, 48, 48)] });
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    expect(within(dialog).queryByRole("textbox", { name: "TWL-4001 반품 수량" })).toBeNull();
    const table = within(dialog).getByRole("region", { name: "반품 품목" });
    expect(within(table).getAllByRole("row")[1].textContent).toContain("TWL-4001");
    expect(within(table).getAllByRole("row")[1].textContent).toContain("-");
    expect(within(table).getAllByRole("row")[2].textContent).toContain("120");
  });

  test("[반품 등록] with a sum of 0 sends nothing, moves the focus to the first box and says to enter a quantity", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("radio", { name: "고객 변심" }));
    await user.click(recordButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(box(dialog, "TWL-4001"));
    expect(slot("return-need-one")!.textContent).toContain("반품할 수량을 입력하세요");
  });

  test("a box above the returnable quantity, no reason and Other without a memo are caught before sending, with the focus on the first wrong place", async () => {
    current = orderBody({ lines: [line(1, 360, 360, 20), line(3, 125, 125), line(4, 48, 48)] });
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "341");
    await user.click(recordButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(within(dialog).getByText("반품 가능 340개 이하로 입력하세요")).toBeTruthy();
    expect(within(dialog).getByText("반품 사유를 선택하세요")).toBeTruthy();
    expect(document.activeElement).toBe(box(dialog, "TWL-4001"));
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "340");
    await user.click(within(dialog).getByRole("radio", { name: "기타" }));
    await user.click(recordButton());
    expect(within(dialog).getByText("사유가 기타이면 메모를 입력하세요")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: /메모/ }));
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("closing with input asks before discarding; with nothing typed it just closes and the focus goes back to [반품 등록]", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    let dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "돌아가기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(pageButton());

    dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "5");
    await user.click(within(dialog).getByRole("button", { name: "돌아가기" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("이 창을 닫으면 입력 중인 반품(5개)이 사라집니다.");
    await user.click(within(ask).getByRole("button", { name: "계속 입력" }));
    expect(box(dialog, "TWL-4001").value).toBe("5");
    await user.click(within(dialog).getByRole("button", { name: "돌아가기" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("below 768px it is a sheet of cards with 「출고 n · 가능 n」, a close button and the bar [돌아가기] [반품 등록]", async () => {
    phone();
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    expect(dialog.getAttribute("data-slot")).toBe("return-dialog");
    expect(dialog.getAttribute("data-side")).toBe("bottom");
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(within(dialog).queryByRole("region", { name: "반품 품목" })).toBeNull();
    const cards = within(dialog).getByRole("list", { name: "반품 품목" });
    expect(within(cards).getAllByRole("listitem")).toHaveLength(3);
    expect(cards.textContent).toContain("출고 360 · 가능 360");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "돌아가기" }));
    expect(Array.from(dialog.querySelectorAll(".bottom-bar button")).map((button) => button.textContent?.replace("등록 중", ""))).toEqual(["돌아가기", "반품 등록"]);
  });
});

describe("the write", () => {
  test("it sends the version, the reason, the memo and the lines with a quantity, and success shows the server's numbers on the page", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({
        version: 9,
        lines: [line(1, 360, 360, 20), line(3, 125, 125), line(4, 48, 48)],
        returns: [returnRecord("RT-2026-000044", [[1, 20]], "DEFECT_DAMAGE", "포장이 뜯김")],
      });
      return ok(current);
    });
    const dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "20");
    await user.click(within(dialog).getByRole("radio", { name: "불량·파손" }));
    await user.type(within(dialog).getByRole("textbox", { name: /메모/ }), " 포장이 뜯김 ");
    expect(slot("return-summary")!.textContent).toContain("재고 +20개 · 품목 1개");
    await user.click(recordButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    const [call] = sent();
    expect(call.path).toBe(returnUrl);
    expect(call.body).toEqual({ version: 8, reason: "DEFECT_DAMAGE", note: "포장이 뜯김", lines: [{ line_id: "ol-1", quantity: 20 }] });
    expect(call.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const alert = await waitFor(() => {
      const node = slot("return-success-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("재고 +20개, 반품 RT-2026-000044를 등록했습니다");
    expect(alert.textContent).toContain("TWL-4001 20개가 실재고와 판매 가능에 더해졌습니다. 주문 상태는 그대로 출고 완료입니다.");
    expect(document.activeElement).toBe(alert);
    // The order keeps its badge (7-F) and the table shows the server's count; the button stays while something is left to return.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("출고 완료");
    expect(Array.from(document.querySelectorAll("[data-slot=returned-quantity]")).map((cell) => cell.textContent)).toEqual(["20", "-", "-"]);
    expect(pageButton()).toBeTruthy();
    expect(within(slot("order-records")!).getAllByRole("row")[1].getAttribute("data-record")).toBe("반품");
  });

  test("a return on a closed order says the status stays closed", async () => {
    current = orderBody({ status: "CLOSED", shipped_at: null, closed_at: "2026-12-04T00:00:00Z", closed_by: { user_id: "user-2", display_name: "이하준" }, lines: [line(1, 360, 200), line(3, 125, 125), line(4, 48, 0)] });
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({
        status: "CLOSED",
        shipped_at: null,
        closed_at: "2026-12-04T00:00:00Z",
        closed_by: { user_id: "user-2", display_name: "이하준" },
        version: 9,
        lines: [line(1, 360, 200, 10), line(3, 125, 125), line(4, 48, 0)],
        returns: [returnRecord("RT-2026-000045", [[1, 10]], "OTHER", "종결 뒤 회수")],
      });
      return ok(current);
    });
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    const dialog = await openDialog(user);
    expect(within(dialog).getAllByRole("textbox", { name: /반품 수량$/ })).toHaveLength(2);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "10");
    await user.click(within(dialog).getByRole("radio", { name: "기타" }));
    await user.type(within(dialog).getByRole("textbox", { name: /메모/ }), "종결 뒤 회수");
    await user.click(recordButton());
    const alert = await waitFor(() => {
      const node = slot("return-success-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("주문 상태는 그대로 종결입니다.");
  });

  test("409 RETURN_EXCEEDS_RETURNABLE keeps the dialog open, reads the order again, keeps what was typed and flags the box that is now too big", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "350");
    await user.click(within(dialog).getByRole("radio", { name: "고객 변심" }));
    api.apiWrite.mockImplementation(async () => {
      // Someone returned 20 of line 1 first.
      current = orderBody({ version: 9, lines: [line(1, 360, 360, 20), line(3, 125, 125), line(4, 48, 48)], returns: [returnRecord("RT-2026-000043", [[1, 20]])] });
      return problem(409, "RETURN_EXCEEDS_RETURNABLE", { returnReturnable: [{ lineId: "ol-1", returnable: 340 }] });
    });
    await user.click(recordButton());
    const notice = await waitFor(() => {
      const node = slot("return-quantity-conflict");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(notice.textContent).toContain("반품 가능 수량이 줄었습니다");
    expect(notice.textContent).toContain("다른 사람이 방금 TWL-4001 20개를 먼저 반품했습니다. 가능 수량을 최신 값으로 다시 읽었습니다.");
    expect(notice.textContent).toContain("RETURN_EXCEEDS_RETURNABLE");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(box(dialog, "TWL-4001").value).toBe("350");
    expect(within(dialog).getByText("반품 가능 340개 이하로 입력하세요")).toBeTruthy();
    // A fixed amount sends again with the version the dialog just read.
    api.apiWrite.mockImplementation(async () => ok(orderBody({ version: 10, lines: [line(1, 360, 360, 360), line(3, 125, 125), line(4, 48, 48)], returns: [returnRecord("RT-2026-000043", [[1, 20]]), returnRecord("RT-2026-000044", [[1, 340]])] })));
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "340");
    await user.click(recordButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    expect(sent()[1].body).toEqual({ version: 9, reason: "CHANGE_OF_MIND", lines: [{ line_id: "ol-1", quantity: 340 }] });
  });

  test("403 ROLE_REQUIRED turns the page into the access state", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await openDialog(user);
    await user.clear(box(dialog, "TWL-4001"));
    await user.type(box(dialog, "TWL-4001"), "1");
    await user.click(within(dialog).getByRole("radio", { name: "오배송" }));
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    await user.click(recordButton());
    await waitFor(() => expect(screen.getByText("반품은 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy());
  });
});
