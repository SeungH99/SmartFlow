import { act, render, screen, waitFor, within } from "@testing-library/react";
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
import { ShipLines } from "./ship-dialog";

// ERP-S08 (SB-ERP-S08-1440 / -390, SB-09-1 number 3, SB-09-2, SB-09-4, 화면정의서 ERP-S08): the ship dialog opened from a CONFIRMED order.

const orgId = "org-1";
const userId = "user-1";
const orderUrl = `/api/v1/organizations/${orgId}/orders/o-1/`;
const shipUrl = `${orderUrl}ship/`;

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req-4b81e0d2", ...extra } } as ApiResult;
}
const lost: ApiResult = { kind: "unavailable" };

const line = (n: number, quantity: number) => ({
  id: `ol-${n}`,
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  quantity,
});
const orderBody = (over: Record<string, unknown> = {}) => ({
  id: "o-1",
  order_no: "SO-2026-001284",
  status: "CONFIRMED",
  version: 5,
  lines: [line(1, 360), line(3, 125), line(4, 48)],
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-01T07:40:00Z",
  confirmed_at: "2026-12-01T07:40:00Z",
  shipped_at: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-1`,
  ...over,
});
const shippedBody = (over: Record<string, unknown> = {}) =>
  orderBody({ status: "SHIPPED", version: 6, shipped_at: "2026-12-03T05:20:00Z", ...over });
const page = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, results });
const ledger = (type: string, n: number, onHand: number, reserved: number) => ({
  id: `m-${type}-${n}`,
  type,
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand_delta: onHand,
  reserved_delta: reserved,
  source: { type: "SALES_ORDER", order_id: "o-1", order_line_id: `ol-${n}`, order_no: "SO-2026-001284" },
  actor: { user_id: "user-2", display_name: "김서연" },
  occurred_at: "2026-12-03T07:40:00Z",
});

let current: Record<string, unknown>;
let movements: unknown[];
// The reads of the order after the page's first read (the ones the dialog asks for): undefined = the fake server's order.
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
const orderReads = () => api.apiFetch.mock.calls.filter(([path]) => String(path) === orderUrl).length;
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot=${name}]`);
// The page behind an open dialog is hidden from the accessibility tree, so the page's button is found with `hidden`.
const shipButton = () => screen.getByRole("button", { name: /전체 출고$|기록 중/, hidden: true }) as HTMLButtonElement;
const recordButton = () => screen.getByRole("button", { name: /전체 출고 기록|기록 중/ }) as HTMLButtonElement;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  current = orderBody();
  movements = [ledger("RESERVE", 1, 0, 360), ledger("RESERVE", 3, 0, 125), ledger("RESERVE", 4, 0, 48)];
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
      // The first read is the page's own; the next ones come from the dialog (and the page's reread after a write).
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
// A failed read is tried once more after 500ms (the library's rule, lib/query.tsx), so both answers of a failing read are queued.
const failing = (result: () => Promise<ApiResult>) => readQueue.push(result, result);
const slowly = { timeout: 4000 };
async function shown(name: string) {
  return waitFor(() => {
    const node = slot(name);
    expect(node).not.toBeNull();
    return node!;
  });
}
async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "전체 출고" }));
  return screen.findByRole("dialog", { name: "주문 전체 출고" });
}
async function readyDialog(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await openDialog(user);
  await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고 품목" })).toBeTruthy());
  return dialog;
}
const titleOf = () => screen.getByRole("heading", { level: 1 });

describe("the dialog", () => {
  test("opens on the title with the order number, the item count, the note and the lines to ship (SKU, product, quantity)", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await readyDialog(user);
    const heading = within(dialog).getByRole("heading", { name: "주문 전체 출고" });
    expect(document.activeElement).toBe(heading);
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.getAttribute("aria-modal") ?? "true").toBe("true");
    expect(within(dialog).getByText("SO-2026-001284").className).toContain("font-mono");
    expect(dialog.textContent).toContain("품목 3개");
    expect(dialog.textContent).toContain("아래 수량 전부를 출고로 기록합니다. 각 품목의 실재고와 예약이 같은 수량만큼 줄어듭니다. 부분 출고는 할 수 없습니다.");
    const table = within(dialog).getByRole("region", { name: "출고 품목" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["SKU", "상품", "출고 수량"]);
    const rows = within(table).getAllByRole("row").slice(1).map((row) => Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["TWL-4001", "수건 1호", "360"],
      ["TWL-4003", "수건 3호", "125"],
      ["TWL-4004", "수건 4호", "48"],
    ]);
    // The quantities are for checking: nothing in the table is an input.
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "취소" })).toBeTruthy();
    // The accent is the one button of the dialog (the page behind is inert).
    expect(recordButton().className).toContain("bg-accent");
    expect(recordButton().disabled).toBe(false);
  });

  test("[취소] closes it, writes nothing, and the focus goes back to [전체 출고]", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await readyDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("Esc closes it the same way; a click on the scrim does not", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    await readyDialog(user);
    const overlay = document.querySelector("[data-slot=dialog-overlay]") as HTMLElement;
    await user.click(overlay);
    expect(screen.getByRole("dialog", { name: "주문 전체 출고" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("the focus cycles inside: Tab from the last button goes to the first, Shift+Tab from the title goes to the last", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await readyDialog(user);
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    // The table scrolls with the keyboard, so it is a stop too.
    cancel.focus();
    await user.tab();
    expect(document.activeElement).toBe(recordButton());
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(shipButton());
    const heading = within(dialog).getByRole("heading", { name: "주문 전체 출고" });
    heading.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(recordButton());
  });

  test("a role that cannot ship does not see the action at all (SALES); ADMIN and WAREHOUSE do", async () => {
    const view = render(tree("SALES"));
    await loaded();
    expect(screen.queryByRole("button", { name: /출고/ })).toBeNull();
    view.unmount();
    const admin = render(tree("ADMIN"));
    await loaded();
    expect(screen.getByRole("button", { name: "전체 출고" })).toBeTruthy();
    admin.unmount();
    render(tree("WAREHOUSE"));
    await loaded();
    expect(screen.getByRole("button", { name: "전체 출고" })).toBeTruthy();
  });

  test("below 768px it is a full screen sheet with a close button; [취소] and the close button close it, [전체 출고 기록] is in the bar", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const dialog = await readyDialog(user);
    expect(dialog.getAttribute("data-slot")).toBe("ship-dialog");
    expect(dialog.getAttribute("data-side")).toBe("bottom");
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "주문 전체 출고" }));
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeTruthy();
    // 358px worth of three columns: the product name wraps on the sheet (no title to read on a touch screen).
    const name = within(dialog).getByText("수건 1호");
    expect(name.className).not.toContain("truncate");
    expect(name.getAttribute("title")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
    const again = await readyDialog(user);
    await user.click(within(again).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("ShipLines is a plain drawing of one order", () => {
  test("it draws the lines it is given and nothing else, compact (one line) or not (wrapped)", () => {
    const order = { orderNo: "SO-9", lines: [{ id: "a", product: { sku: "AAA-1", name: "아주 긴 상품 이름 아주 긴 상품 이름" }, quantity: 1200 }] };
    const view = render(<ShipLines order={order} compact />);
    expect(within(view.container).getByText("1,200")).toBeTruthy();
    expect(within(view.container).getByText("AAA-1").className).toContain("font-mono");
    expect(view.container.querySelector("td[title]")?.getAttribute("title")).toBe("아주 긴 상품 이름 아주 긴 상품 이름");
    view.unmount();
    const wrapped = render(<ShipLines order={order} compact={false} />);
    expect(wrapped.container.querySelector("td[title]")).toBeNull();
  });
});

describe("the latest read of the order", () => {
  test("while it is read the confirm button is disabled and the status sentence is shown; [취소] still works", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    let release!: () => void;
    readQueue.push(() => new Promise<ApiResult>((resolve) => (release = () => resolve(ok(current)))));
    const dialog = await openDialog(user);
    const status = within(dialog).getByRole("status");
    expect(status.textContent).toBe("최신 주문을 확인하는 중입니다. 확인이 끝나야 출고할 수 있습니다.");
    expect(recordButton().disabled).toBe(true);
    expect(within(dialog).queryByRole("region", { name: "출고 품목" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "취소" }).hasAttribute("disabled")).toBe(false);
    // Focus stays on the title while it waits.
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "주문 전체 출고" }));
    // The press of a disabled button sends nothing.
    await user.click(recordButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(recordButton().disabled).toBe(false));
    expect(within(dialog).queryByRole("status")).toBeNull();
  });

  test("the dialog reads the order again every time it opens (a cached order is not trusted)", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    const before = orderReads();
    const dialog = await readyDialog(user);
    expect(orderReads()).toBe(before + 1);
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await readyDialog(user);
    expect(orderReads()).toBe(before + 2);
  });

  test("a failed read: the danger alert with the request ID and [다시 시도], the confirm button stays disabled, and the lines of the page are not shown", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    failing(async () => problem(503, "STORAGE_BUSY", { requestId: "req_5c1d90ab" }));
    const dialog = await openDialog(user);
    const alert = await waitFor(() => within(dialog).getByRole("alert"), slowly);
    expect(alert.textContent).toContain("최신 주문을 확인하지 못했습니다");
    expect(alert.textContent).toContain("확인이 끝나야 출고할 수 있습니다.");
    expect(alert.textContent).toContain("요청 ID req_5c1d90ab");
    expect(recordButton().disabled).toBe(true);
    expect(within(dialog).queryByRole("region", { name: "출고 품목" })).toBeNull();
    await user.click(recordButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
    // [취소] works from here and the focus goes back to the button.
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
  });

  test("a read that never got an answer says why, in the words the other screens use", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    failing(async () => lost);
    const dialog = await openDialog(user);
    const alert = await waitFor(() => within(dialog).getByRole("alert"), slowly);
    expect(alert.textContent).toContain("서버가 응답하지 않았습니다. 확인이 끝나야 출고할 수 있습니다.");
  });

  test("[다시 시도] reads again: the focus stays on the button while it runs, and moves to the title when it works; then the lines show and the confirm button is on", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    failing(async () => problem(503, "STORAGE_BUSY"));
    const dialog = await openDialog(user);
    const alert = await waitFor(() => within(dialog).getByRole("alert"), slowly);
    let release!: () => void;
    readQueue.push(() => new Promise<ApiResult>((resolve) => (release = () => resolve(ok(current)))));
    const retry = within(alert).getByRole("button", { name: /다시 시도/ });
    await user.click(retry);
    await waitFor(() => expect(within(alert).getByRole("button", { name: /다시 시도|불러오는 중/ }).getAttribute("aria-busy")).toBe("true"));
    expect(recordButton().disabled).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고 품목" })).toBeTruthy());
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "주문 전체 출고" }));
    expect(recordButton().disabled).toBe(false);
  });

  test("an order without lines: DESIGN's sentence in place of the table and the confirm button stays disabled", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    readQueue.push(async () => ok(orderBody({ lines: [] })));
    const dialog = await openDialog(user);
    await waitFor(() => expect(slot("ship-empty")).not.toBeNull());
    expect(slot("ship-empty")!.textContent).toBe("출고할 품목이 없어 기록할 수 없습니다. 닫고 주문을 다시 확인하세요.");
    expect(within(dialog).getByRole("heading", { name: "주문 전체 출고" }).parentElement!.textContent).toContain("품목 0개");
    expect(recordButton().disabled).toBe(true);
    expect(within(dialog).queryByRole("region", { name: "출고 품목" })).toBeNull();
  });

  test("the order is not CONFIRMED any more: the dialog closes and the page tells the state (already shipped), the focus goes to that alert, nothing is sent", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    current = shippedBody();
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    const alert = await waitFor(() => {
      const node = slot("state-conflict-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("주문 상태가 바뀌었습니다");
    expect(alert.textContent).toContain("이미 출고된 주문입니다.");
    expect(alert.textContent).toContain("출고 요청은 적용되지 않았습니다.");
    expect(alert.textContent).toContain("버전 6");
    await waitFor(() => expect(titleOf().textContent).toBe("주문 SO-2026-001284 출고 완료"));
    expect(document.activeElement).toBe(alert);
    expect(screen.queryByRole("button", { name: "전체 출고" })).toBeNull();
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("the order is gone (404 on the read): the page shows the not found state with nothing of the order on it", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    readQueue.push(async () => problem(404, "NOT_FOUND"));
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    const title = await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
    expect(document.activeElement).toBe(title);
    expect(document.body.textContent).not.toContain("SO-2026-001284");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a 403 of another code than CSRF_FAILED on the read is the same forbidden state; CSRF_FAILED is not", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    readQueue.push(async () => problem(403, "PERMISSION_DENIED"));
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("the right to ship is gone (403 on the read): the forbidden state with the way back to the list", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    readQueue.push(async () => problem(403, "ROLE_REQUIRED"));
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(screen.getByText("전체 출고는 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/orders?status=CONFIRMED");
  });
});

describe("the write", () => {
  test("it sends the version of the read the dialog just made, with a UUID key (the page had read an older version)", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    // Another tab touched the order between the page's read and the press: still CONFIRMED, a newer version.
    current = orderBody({ version: 7 });
    api.apiWrite.mockImplementation(async () => {
      current = shippedBody({ version: 8 });
      return ok(current);
    });
    const dialog = await readyDialog(user);
    await user.click(recordButton());
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    const [call] = sent();
    expect(call.path).toBe(`/api/v1/organizations/${orgId}/orders/o-1/ship/`);
    expect(call.method ?? "POST").toBe("POST");
    expect(call.body).toEqual({ version: 7 });
    expect(call.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(dialog.isConnected).toBe(false);
  });

  test("success: the dialog closes, the page shows SHIPPED with the status line and the history the server holds, [전체 출고] is gone, and the focus is on the title", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = shippedBody();
      movements = [ledger("SHIP", 1, -360, -360), ledger("SHIP", 3, -125, -125), ledger("SHIP", 4, -48, -48), ...movements];
      return ok(current);
    });
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await waitFor(() => {
      const node = slot("ship-success-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.getAttribute("role")).toBe("status");
    expect(alert.textContent).toContain("전체 출고를 기록했습니다");
    expect(alert.textContent).toContain("SO-2026-001284 주문이 출고 완료 상태가 됐습니다. 품목 3개의 실재고와 예약을 차감했습니다.");
    expect(within(alert).getByRole("link", { name: "확정 주문 목록으로" }).getAttribute("href")).toBe("/o/org-1/orders?status=CONFIRMED");
    await waitFor(() => expect(titleOf().textContent).toBe("주문 SO-2026-001284 출고 완료"));
    expect(document.activeElement).toBe(titleOf());
    expect(slot("order-state-line")!.textContent).toBe("버전 6 · 출고 2026-12-03 14:20");
    expect(screen.queryByRole("button", { name: /출고/ })).toBeNull();
    // The history is read again: the three SHIP rows are on the page.
    await waitFor(() => expect(within(slot("order-history-list")!).getAllByText("출고")).toHaveLength(3));
    expect(sent()).toHaveLength(1);
  });

  test("a second press while the request is in the air sends nothing; the dialog cannot be closed then (cancel is aria-disabled, Esc does nothing)", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    let release!: (result: ApiResult) => void;
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    const dialog = await readyDialog(user);
    await user.click(recordButton());
    await waitFor(() => expect(recordButton().getAttribute("aria-busy")).toBe("true"));
    await user.click(recordButton());
    await user.click(recordButton());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    expect(recordButton().textContent).toContain("기록 중");
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    await user.click(cancel);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "주문 전체 출고" })).toBeTruthy();
    await act(async () => {
      current = shippedBody();
      release(ok(current));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toHaveLength(1);
  });

  test("409 ORDER_STATE_CONFLICT: the order is read again, the dialog closes, the alert names the current state (shipped by someone else) and takes the focus", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = shippedBody({ version: 6 });
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "CONFIRMED", currentStatus: "SHIPPED", providedVersion: 5, currentVersion: 6 },
      });
    });
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await waitFor(() => {
      const node = slot("state-conflict-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("이미 출고된 주문입니다.");
    expect(alert.textContent).toContain("출고 요청은 적용되지 않았습니다.");
    expect(alert.textContent).toContain("요청 ID req-4b81e0d2");
    expect(alert.getAttribute("role")).toBe("alert");
    await waitFor(() => expect(titleOf().textContent).toBe("주문 SO-2026-001284 출고 완료"));
    expect(document.activeElement).toBe(alert);
    expect(screen.queryByRole("button", { name: "전체 출고" })).toBeNull();
  });

  test("409 ORDER_STATE_CONFLICT with a failed read afterwards: nothing is shown as the order's state beyond what the server said, and [다시 시도] reads again", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      failing(async () => lost);
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "CONFIRMED", currentStatus: "SHIPPED", providedVersion: 5, currentVersion: 6 },
      });
    });
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await waitFor(() => {
      const node = slot("state-conflict-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    // The page still draws the order it had (CONFIRMED); the alert says what the server's problem gave.
    expect(alert.textContent).toContain("이미 출고된 주문입니다.");
    expect(titleOf().textContent).toBe("주문 SO-2026-001284 확정");
    current = shippedBody();
    await user.click(within(alert).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(titleOf().textContent).toBe("주문 SO-2026-001284 출고 완료"));
  });

  test("409 INSUFFICIENT_STOCK: a table of shortages (SKU, requested, short by with U+2212; the server's number is not called 판매 가능) in a danger alert; the order stays confirmed", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(
      problem(409, "INSUFFICIENT_STOCK", {
        shortages: [
          { sku: "TWL-4001", requestedQuantity: 360, available: 300 },
          { sku: "TWL-4003", requestedQuantity: 125, available: 100 },
        ],
      }),
    );
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await waitFor(() => {
      const node = slot("ship-shortage-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("재고가 부족해 출고하지 못했습니다 (2개 품목)");
    expect(alert.textContent).toContain("주문은 확정 상태로 남아 있습니다.");
    const table = within(alert).getByRole("region", { name: "부족한 품목" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["SKU", "요청", "부족"]);
    expect(alert.textContent).not.toContain("판매 가능");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent))).toEqual([
      ["TWL-4001", "360", "−60"],
      ["TWL-4003", "125", "−25"],
    ]);
    // No editor here: the SKU is text, not a link to a line.
    expect(within(alert).queryByRole("link")).toBeNull();
    expect(document.activeElement).toBe(alert);
    expect(titleOf().textContent).toBe("주문 SO-2026-001284 확정");
    // The button is still there for the next try.
    expect((screen.getByRole("button", { name: "전체 출고" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("409 IDEMPOTENCY_KEY_CONFLICT: the warning with [원래 요청 결과 보기] to the same order, the focus on it", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await shown("key-conflict-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("먼저 보낸 출고 요청과 내용이 다릅니다");
    // The closing verb is the action's own: a ship is not "saved".
    expect(alert.textContent).toContain("바꾼 내용은 다시 기록하세요.");
    expect(alert.textContent).not.toContain("다시 저장하세요");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/orders/o-1");
    expect(document.activeElement).toBe(alert);
  });

  test("403 ROLE_REQUIRED: the forbidden state, then the way back to the list the role may open", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(403, "ROLE_REQUIRED"));
    await readyDialog(user);
    await user.click(recordButton());
    const title = await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(document.activeElement).toBe(title);
    expect(screen.getByText("전체 출고는 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe("/o/org-1/orders?status=CONFIRMED");
    expect(document.body.textContent).not.toContain("SO-2026-001284");
  });

  test("404 on the write: the not found state", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(404, "NOT_FOUND"));
    await readyDialog(user);
    await user.click(recordButton());
    await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
  });

  test("503 STORAGE_BUSY: not processed (the order is unchanged), the request ID, no [결과 확인]; the next press sends the same key and body", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce(problem(503, "STORAGE_BUSY", { requestId: "req_5be81a07" }));
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await shown("storage-busy-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("출고 요청이 처리되지 않았습니다");
    expect(alert.textContent).toContain("저장 처리 시간을 넘겨 반영하지 않았습니다. 주문은 바뀌지 않았습니다. 잠시 후 다시 시도하세요.");
    expect(alert.textContent).toContain("요청 ID req_5be81a07");
    expect(within(alert).queryByRole("button", { name: "결과 확인" })).toBeNull();
    expect(document.activeElement).toBe(alert);
    expect(slot("pending-order-alert")).toBeNull();
    // Nothing is locked: [전체 출고] is on, and the second try of the same order goes out with the same key.
    api.apiWrite.mockImplementationOnce(async () => {
      current = shippedBody();
      return ok(current);
    });
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("region", { name: "출고 품목" })).toBeTruthy());
    await user.click(recordButton());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    expect(sent()[1].body).toEqual(sent()[0].body);
    await waitFor(() => expect(slot("storage-busy-alert")).toBeNull());
  });

  test("not sent (no security token): the order is unchanged, no request ID, no [결과 확인], nothing locked", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce({ kind: "not-sent" });
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await shown("not-sent-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("출고 요청을 보내지 못했습니다");
    expect(alert.textContent).toContain("주문은 바뀌지 않았습니다. 연결 상태를 확인한 후 다시 시도하세요.");
    expect(alert.textContent).not.toContain("요청 ID");
    expect(document.activeElement).toBe(alert);
    expect((screen.getByRole("button", { name: "전체 출고" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("an unexpected 4xx: the general danger alert with the server's sentence and the request ID", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(422, "SOMETHING_NEW", { detail: "서버가 보낸 설명입니다." }));
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await shown("rejected-alert");
    expect(alert.textContent).toContain("요청을 처리하지 못했습니다");
    expect(alert.textContent).toContain("서버가 보낸 설명입니다.");
    expect(alert.textContent).toContain("요청 ID req-4b81e0d2");
  });

  test("CSRF failure: the warning with [다시 제출], which sends again with the version that was read (a new key: the first never reached the server)", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await screen.findByText("요청을 확인하지 못했습니다");
    api.apiWrite.mockImplementationOnce(async () => {
      current = shippedBody();
      return ok(current);
    });
    await user.click(within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "다시 제출" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toEqual({ version: 5 });
    await waitFor(() => expect(slot("ship-success-alert")).not.toBeNull());
    // No dialog was opened for it; the focus goes to the title.
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(titleOf()));
  });

  test("409 ORDER_STATE_CONFLICT: the dialog closes before the read of the order is back (it does not hold the focus while it waits), then the alert takes the focus", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    let release!: () => void;
    api.apiWrite.mockImplementation(async () => {
      current = shippedBody({ version: 6 });
      readQueue.push(() => new Promise<ApiResult>((resolve) => (release = () => resolve(ok(current)))));
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "CONFIRMED", currentStatus: "SHIPPED", providedVersion: 5, currentVersion: 6 },
      });
    });
    await readyDialog(user);
    await user.click(recordButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    await waitFor(() => expect(release).toBeTypeOf("function"));
    // The read is still held: the dialog is already gone and no alert is drawn yet.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(slot("state-conflict-alert")).toBeNull();
    await act(async () => release());
    const alert = await shown("state-conflict-alert");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert.textContent).toContain("이미 출고된 주문입니다.");
  });

  test("another 409 code: the general danger alert takes the focus when the dialog has closed", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(409, "SOMETHING_NEW", { detail: "서버가 보낸 설명입니다." }));
    await readyDialog(user);
    await user.click(recordButton());
    const alert = await shown("rejected-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("서버가 보낸 설명입니다.");
    expect(document.activeElement).toBe(alert);
  });

  test("a result that comes while the dialog is already closed (after [다시 제출]) moves the focus to its alert too", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    await readyDialog(user);
    await user.click(recordButton());
    const csrf = (await screen.findByText("요청을 확인하지 못했습니다")).closest("[role=alert]") as HTMLElement;
    api.apiWrite.mockResolvedValueOnce(problem(409, "SOMETHING_NEW", { detail: "서버가 보낸 설명입니다." }));
    await user.click(within(csrf).getByRole("button", { name: "다시 제출" }));
    const alert = await shown("rejected-alert");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  test("the lock of another tab: the dialog stays open and sends nothing; when the lock frees the dialog reads the order again before the button turns on, and the new press sends that version", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    await readyDialog(user);
    const lockKey = `sf:lock:${[userId, orgId, "ship", "o-1"].map(encodeURIComponent).join(":")}`;
    // The other tab's fallback lock (a browser without navigator.locks).
    localStorage.setItem(lockKey, JSON.stringify({ owner: "other-tab", expiresAt: Date.now() + 60_000 }));
    await user.click(recordButton());
    await waitFor(() => expect(recordButton().disabled).toBe(true));
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "주문 전체 출고" })).toBeTruthy();
    const readsBefore = orderReads();
    // The other tab let go, and the order moved on meanwhile.
    let release!: () => void;
    readQueue.push(() => new Promise<ApiResult>((resolve) => (release = () => resolve(ok(current)))));
    current = orderBody({ version: 9 });
    localStorage.removeItem(lockKey);
    await waitFor(() => expect(orderReads()).toBe(readsBefore + 1), { timeout: 4000 });
    // The read is in the air: the button is still off, and it shows the reading state.
    expect(recordButton().disabled).toBe(true);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("최신 주문을 확인하는 중입니다");
    await act(async () => release());
    await waitFor(() => expect(recordButton().disabled).toBe(false));
    api.apiWrite.mockImplementation(async () => {
      current = shippedBody({ version: 10 });
      return ok(current);
    });
    await user.click(recordButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ version: 9 });
  });
});

describe("a lost answer", () => {
  test("the dialog closes, the page says the result is not known (request ID and time), blocks [전체 출고], and shows no number it cannot know", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR", { requestId: "req_7f3a9c21-0b4e" }));
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pending.getAttribute("role")).toBe("alert");
    expect(pending.textContent).toContain("출고 결과를 아직 확인하지 못했습니다");
    expect(pending.textContent).toContain("서버 응답이 끊겨 출고가 기록됐는지 모릅니다. 결과를 확인할 때까지 이 주문은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다. 새로고침해도 이 알림은 남습니다.");
    expect(pending.textContent).toContain("요청 ID req_7f3a9c21-0b4e");
    expect(pending.textContent).toMatch(/2026-\d\d-\d\d \d\d:\d\d:\d\d/);
    expect(document.activeElement).toBe(pending);
    // The page still says what the server said before: CONFIRMED.
    expect(titleOf().textContent).toBe("주문 SO-2026-001284 확정");
    expect(shipButton().disabled).toBe(true);
    // No second ship can start.
    await user.click(shipButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("the sentence about the reload is only there when the browser kept the request (storage failed: no such promise)", async () => {
    const user = userEvent.setup();
    const original = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (String(key).startsWith("sf:pending:")) throw new Error("quota");
      return original.call(this, key, value);
    });
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR", { requestId: "req_7f3a9c21-0b4e" }));
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    expect(pending.textContent).toContain("서버 응답이 끊겨 출고가 기록됐는지 모릅니다.");
    expect(pending.textContent).toContain("[결과 확인]으로 한 번 확인할 수 있습니다.");
    expect(pending.textContent).not.toContain("새로고침해도 이 알림은 남습니다");
    spy.mockRestore();
    // The request is held in the page's memory only; settle it so the next test starts clean (the store outlives a test).
    current = shippedBody();
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(slot("ship-success-alert")).not.toBeNull());
  });

  test("[결과 확인] reads the order first: SHIPPED is the success, nothing is sent again", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(lost);
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    current = shippedBody();
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(slot("ship-success-alert")).not.toBeNull());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(titleOf().textContent).toBe("주문 SO-2026-001284 출고 완료"));
    expect(slot("pending-order-alert")).toBeNull();
    expect(document.activeElement).toBe(titleOf());
  });

  test("[결과 확인] with the order still CONFIRMED sends the same key and body once more; the answer is the result", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce(lost);
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    api.apiWrite.mockImplementationOnce(async () => {
      current = shippedBody();
      return ok(current);
    });
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual({ version: 5 });
    await waitFor(() => expect(slot("ship-success-alert")).not.toBeNull());
  });

  test("a check that does not settle it: the ship stays blocked, the request ID stays, and there is no second check", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValue(problem(500, "INTERNAL_ERROR", { requestId: "req-lost-1" }));
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(slot("pending-order-alert")!).queryByRole("button", { name: "결과 확인" })).toBeNull());
    expect(slot("pending-order-alert")!.textContent).toContain("결과 확인은 한 번 썼고, 이 주문은 계속 고칠 수 없습니다. 요청 ID를 관리자에게 알려 주세요.");
    expect(shipButton().disabled).toBe(true);
    expect(api.apiWrite).toHaveBeenCalledTimes(2);
  });

  test("a key conflict found while checking: the warning with the link to the order, no resend", async () => {
    const user = userEvent.setup();
    render(tree());
    await loaded();
    api.apiWrite.mockResolvedValueOnce(lost);
    await readyDialog(user);
    await user.click(recordButton());
    const pending = await shown("pending-order-alert");
    api.apiWrite.mockResolvedValueOnce(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    const alert = await shown("key-conflict-alert");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe("/o/org-1/orders/o-1");
  });
});
