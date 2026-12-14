import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { availableRoutes } from "@/components/app-shell/nav-model";
import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import type { Role } from "@/lib/auth";
import type { Page, StockBalance } from "@/lib/erp";
import { saveReceiptFlash } from "@/lib/inventory";
import { initialListState, inventoryListSchema, parseListQuery } from "@/lib/list-query";
import { QueryProvider } from "@/lib/query";
import { browserWriteStore } from "@/lib/write-store";
import { InventoryScreen, type InitialRead } from "./inventory-screen";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
// safetyStock 0 is no alert. A row the server found below its safety stock carries isLowStock (the screen never works it out).
function balance(n: number, onHand: number, reserved: number, safetyStock = 0, isLowStock = false): StockBalance {
  return {
    product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
    onHand,
    reserved,
    available: onHand - reserved,
    updatedAt: "2026-12-08T05:00:00Z",
    isActive: true,
    defaultPrice: null,
    defaultCost: null,
    safetyStock,
    isLowStock,
  };
}

const rows = [balance(1, 1240, 40), balance(2, 300, 300), balance(3, 80, 10)];
const pageOf = (
  results: StockBalance[],
  count = results.length,
  cursors: { next?: string | null; previous?: string | null } = {},
): Page<StockBalance> => ({ count, nextCursor: cursors.next ?? null, previousCursor: cursors.previous ?? null, results });
const rawBalance = (row: StockBalance) => ({
  product: row.product,
  on_hand: row.onHand,
  reserved: row.reserved,
  available: row.available,
  updated_at: row.updatedAt,
  safety_stock: row.safetyStock,
  is_low_stock: row.isLowStock,
});
// The API body: snake_case keys, the cursors as next_cursor and previous_cursor.
const rawPage = (page: Page<StockBalance>) => ({
  count: page.count,
  next_cursor: page.nextCursor,
  previous_cursor: page.previousCursor,
  results: page.results.map(rawBalance),
});

const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const problem = (status: number, code: string): ApiResult => ({ kind: "problem", problem: { status, code, requestId: "req-1" } }) as ApiResult;
const lost: ApiResult = { kind: "unavailable" };

function movement(id: string, delta = 120) {
  return {
    id,
    product: rows[0].product,
    type: "RECEIPT",
    on_hand_delta: delta,
    reserved_delta: 0,
    actor: { user_id: "u-9", display_name: "김창고" },
    occurred_at: "2026-12-08T04:00:00Z",
    source: { type: "RECEIPT", receipt_id: `r-${id}`, receipt_no: `RC-${id}` },
  };
}
function orderMovement(id: string) {
  return {
    ...movement(id, 0),
    type: "RESERVE",
    on_hand_delta: 0,
    reserved_delta: 5,
    source: { type: "SALES_ORDER", order_id: "o-7", order_line_id: "l-1", order_no: "SO-0007" },
  };
}
const movementPage = (ids: string[], count: number, nextCursor: string | null = null) => ({
  count,
  next_cursor: nextCursor,
  previous_cursor: null,
  results: ids.map((id) => movement(id)),
});

const initialOk = (page = pageOf(rows)): InitialRead => ({ at: Date.UTC(2026, 11, 8, 5, 0, 0), page, failure: null });
const initialFailed: InitialRead = { at: Date.UTC(2026, 11, 8, 5, 0, 0), page: null, failure: { kind: "unavailable" } };

// ---- harness ----------------------------------------------------------------------------------------------------
type Routes = { balances?: (path: string) => ApiResult | Promise<ApiResult>; movements?: (path: string) => ApiResult | Promise<ApiResult> };
let routes: Routes = {};

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("stock-balances/"));
}
function historyPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("stock-movements/"));
}

function screenFor({
  role = "ADMIN",
  initial = initialOk(),
  search = "",
  product = null,
}: { role?: Role; initial?: InitialRead; search?: string; product?: string | null } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/inventory${search}`);
  const initialState = parseListQuery(inventoryListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  const tree: ReactNode = (
    <ShellContext.Provider value={shell}>
      <QueryProvider userId={userId} orgId={orgId}>
        <ToastProvider>
          <InventoryScreen initialState={initialState} initial={initial} productId={product} />
        </ToastProvider>
      </QueryProvider>
    </ShellContext.Provider>
  );
  return render(tree);
}

beforeEach(() => {
  // The order detail page (S07) exists in these tests and the receipt page (S04) exists for good (the flag is on by default);
  // the tests for the gates turn them off.
  availableRoutes.orderDetail = true;
  availableRoutes.receipts = true;
  routes = {};
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.includes("stock-movements/")) return routes.movements ? routes.movements(path) : ok(movementPage([], 0));
    if (path.includes("stock-balances/")) return routes.balances ? routes.balances(path) : ok(rawPage(pageOf(rows)));
    return problem(404, "NOT_FOUND");
  });
});

afterEach(() => {
  availableRoutes.receipts = true;
  availableRoutes.orderDetail = false;
  vi.useRealTimers();
});

const historyButton = (sku: string) => screen.getByRole("button", { name: `${sku} 변경 이력` });
const rowOf = (sku: string) => historyButton(sku).closest("tr")!;
const status = () => screen.getAllByRole("status").find((node) => node.getAttribute("aria-live") === "polite" && node.className.includes("ml-auto"))!;

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are the first data: nothing is read on mount", async () => {
    screenFor();
    expect(screen.getByText("수건 1호")).toBeTruthy();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(historyPaths()).toEqual([]);
  });

  test("판매 가능 is the server's number and the most prominent in its row", () => {
    screenFor();
    const [first] = within(rowOf("TWL-4001")).getAllByText(/^\d/).filter((node) => node.className.includes("text-strong"));
    expect(first.textContent).toBe("1,200");
    const muted = within(rowOf("TWL-4001")).getByText("1,240");
    expect(muted.className).not.toContain("text-strong");
    // 1,240 - 40 is worked out by the server; the screen shows the field it was given.
    expect(within(rowOf("TWL-4001")).getByText("40")).toBeTruthy();
  });

  test("a row with nothing to sell says 판매 불가 and shows 0", () => {
    screenFor();
    const row = rowOf("TWL-4002");
    expect(within(row).getByText("판매 불가")).toBeTruthy();
    expect(within(row).getByText("0")).toBeTruthy();
  });

  test("the help button opens the plain meaning of 판매 가능", async () => {
    screenFor();
    await userEvent.click(screen.getByRole("button", { name: "판매 가능 뜻" }));
    expect(await screen.findByText("실재고에서 확정 주문이 예약한 수량을 뺀 값입니다. 새 주문에 쓸 수 있는 수량입니다.")).toBeTruthy();
  });
});

describe("filters write the address and the request", () => {
  test("the stock state changes the URL and reads the list with it", async () => {
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "판매 불가" }));
    expect(window.location.search).toBe("?stock_state=OUT_OF_STOCK");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("stock_state=OUT_OF_STOCK");
    expect(listPaths()[0]).toContain("page_size=50");
    expect(listPaths()[0]).not.toMatch(/[?&](page|cursor)=/);
  });

  test("search is sent by Enter, and by the 검색 button, never per keystroke", async () => {
    screenFor();
    const input = screen.getByRole("textbox", { name: /SKU 검색/ });
    await userEvent.type(input, "TWL-40");
    await act(async () => {});
    expect(listPaths()).toEqual([]);
    expect(window.location.search).toBe("");
    await userEvent.type(input, "{Enter}");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(window.location.search).toBe("?sku=TWL-40");
    expect(listPaths()[0]).toContain("sku=TWL-40");

    await userEvent.clear(input);
    await userEvent.type(input, "ABC");
    await userEvent.click(screen.getByRole("button", { name: "검색" }));
    await waitFor(() => expect(listPaths()).toHaveLength(2));
    expect(window.location.search).toBe("?sku=ABC");
  });

  test("다음 keeps the filter and puts the cursor, exactly as received, in the URL and in the request", async () => {
    routes.balances = () => ok(rawPage(pageOf(rows, 120, { previous: "PrevCur-_1" })));
    screenFor({ initial: initialOk(pageOf(rows, 120, { next: "NextCur-_9" })), search: "?stock_state=AVAILABLE" });
    await userEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(window.location.search).toBe("?stock_state=AVAILABLE&cursor=NextCur-_9");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("stock_state=AVAILABLE");
    expect(listPaths()[0]).toContain("cursor=NextCur-_9");
    expect(listPaths()[0]).toContain("page_size=50");
  });

  test("a filter or search change drops the cursor from the URL and from the request", async () => {
    screenFor({ initial: initialOk(pageOf(rows, 120, { previous: "PrevCur-_1" })), search: "?cursor=OldCur-_7" });
    await userEvent.click(screen.getByRole("radio", { name: "판매 불가" }));
    expect(window.location.search).toBe("?stock_state=OUT_OF_STOCK");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).not.toContain("cursor");

    window.history.replaceState(null, "", `/o/${orgId}/inventory?stock_state=OUT_OF_STOCK&cursor=OldCur-_7`);
    await userEvent.type(screen.getByRole("textbox", { name: /SKU 검색/ }), "TWL{Enter}");
    await waitFor(() => expect(listPaths()).toHaveLength(2));
    expect(window.location.search).not.toContain("cursor");
    expect(listPaths()[1]).not.toContain("cursor");
  });
});

describe("pager (keyset)", () => {
  const pager = () => document.querySelector<HTMLElement>("[data-slot='pagination']")!;

  test("shows 총 n개 with the thousands separator, 이전 and 다음, and no page numbers or range", () => {
    screenFor({ initial: initialOk(pageOf(rows, 1284, { next: "N1" })) });
    expect(within(pager()).getByText("총 1,284개")).toBeTruthy();
    expect(within(pager()).getAllByRole("button").map((button) => button.textContent)).toEqual(["이전", "다음"]);
    expect(pager().textContent).not.toMatch(/\d\s*\/\s*\d|\u2013/);
  });

  test("the first page has 이전 disabled; the end has 다음 disabled", () => {
    screenFor({ initial: initialOk(pageOf(rows, 1284, { next: "N1" })) });
    expect(screen.getByRole("button", { name: "이전 페이지" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "다음 페이지" }).hasAttribute("aria-disabled")).toBe(false);
    cleanup();
    screenFor({ initial: initialOk(pageOf(rows, 1284, { previous: "P1" })), search: "?cursor=Last-_1" });
    expect(screen.getByRole("button", { name: "이전 페이지" }).hasAttribute("aria-disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "다음 페이지" }).getAttribute("aria-disabled")).toBe("true");
  });

  test("이전 goes to the previous cursor and 다음 to the next cursor of the page on screen", async () => {
    routes.balances = () => ok(rawPage(pageOf(rows, 120, { next: "N3", previous: "P3" })));
    screenFor({ initial: initialOk(pageOf(rows, 120, { next: "N2", previous: "P2" })), search: "?cursor=Here-_0" });
    await userEvent.click(screen.getByRole("button", { name: "이전 페이지" }));
    expect(window.location.search).toBe("?cursor=P2");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("cursor=P2");
    await userEvent.click(await screen.findByRole("button", { name: "다음 페이지" }));
    await waitFor(() => expect(window.location.search).toBe("?cursor=N3"));
  });

  test("a cursor the API rejects (400 /cursor) drops the cursor from the address and reads the first page, with no error screen", async () => {
    const calls: string[] = [];
    routes.balances = (path) => {
      calls.push(path);
      return path.includes("cursor=")
        ? ({ kind: "problem", problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] } } as ApiResult)
        : ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    };
    // The server page normally redirects; this is the client's own change (a link followed in the browser).
    screenFor({ initial: { at: Date.now(), page: null, failure: null }, search: "?sku=TWL&cursor=Stale-_1" });
    await waitFor(() => expect(window.location.search).toBe("?sku=TWL"));
    await waitFor(() => expect(screen.getByText("총 120개")).toBeTruthy());
    expect(calls.some((path) => path.includes("cursor=Stale-_1"))).toBe(true);
    expect(calls.at(-1)).not.toContain("cursor=");
    expect(screen.queryByText("재고 목록을 불러오지 못했습니다")).toBeNull();
  });

  test("a valid cursor whose page is empty (count > 0) moves to the previous cursor, never drawing an empty table", async () => {
    routes.balances = () => ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    screenFor({ initial: initialOk(pageOf([], 120, { previous: "Back-_1" })), search: "?sku=TWL&cursor=Gone-_0" });
    await waitFor(() => expect(window.location.search).toBe("?sku=TWL&cursor=Back-_1"));
    expect(await screen.findByText("수건 1호")).toBeTruthy();
    expect(listPaths()[0]).toContain("cursor=Back-_1");
  });

  test("an empty page past the cursor with no previous cursor goes to the first page", async () => {
    routes.balances = () => ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    screenFor({ initial: initialOk(pageOf([], 120)), search: "?cursor=Gone-_0" });
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(await screen.findByText("수건 1호")).toBeTruthy();
    expect(listPaths()[0]).not.toContain("cursor");
  });

  test("an empty first page (no cursor) is the empty state and does not move", async () => {
    screenFor({ initial: initialOk(pageOf([], 0)) });
    expect(await screen.findByText("입고할 수 있는 SKU가 없습니다")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  test("a 400 that does not name the cursor is still an error screen", async () => {
    routes.balances = () =>
      ({ kind: "problem", problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/stock_state", message: "bad" }] } }) as ApiResult;
    screenFor({ initial: { at: Date.now(), page: null, failure: null }, search: "?cursor=Stale-_1" });
    expect(await screen.findByText("재고 목록을 불러오지 못했습니다")).toBeTruthy();
    expect(window.location.search).toBe("?cursor=Stale-_1");
  });
});

describe("the 300ms rule (G16)", () => {
  test("a request the person starts is busy at once and shows the skeleton only after 300ms", async () => {
    let finish: (result: ApiResult) => void = () => {};
    routes.balances = () => new Promise<ApiResult>((resolve) => (finish = resolve));
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    fireEvent.click(screen.getByRole("radio", { name: "판매 불가" }));
    const region = () => document.querySelector<HTMLElement>("[data-slot='busy-region']")!;
    await act(async () => {});
    expect(region().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("수건 1호")).toBeTruthy();
    expect(status().textContent).toBe("재고를 불러오는 중");
    await act(async () => void vi.advanceTimersByTime(299));
    expect(screen.queryByText("수건 1호")).not.toBeNull();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(screen.queryByText("수건 1호")).toBeNull();
    expect(region().getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      finish(ok(rawPage(pageOf([rows[1]]))));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(region().hasAttribute("aria-busy")).toBe(false);
    expect(screen.getByText("수건 2호")).toBeTruthy();
  });

  test("a refresh nobody asked for (the list read again behind a receipt) is not busy", async () => {
    const view = screenFor();
    api.apiFetch.mockClear();
    await act(async () => {});
    expect(document.querySelector("[data-slot='busy-region']")!.hasAttribute("aria-busy")).toBe(false);
    view.unmount();
  });
});

// ---- empty and error ----------------------------------------------------------------------------------------------
describe("empty, no results and error", () => {
  test("first empty: no SKU to receive, no reset button", () => {
    screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getByText("입고할 수 있는 SKU가 없습니다")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "필터 초기화" })).toBeNull();
  });

  test("no results: the unfiltered total is N, shown as 「N건 중 0건」, and the reset restores the list with a toast", async () => {
    routes.balances = (path) => {
      if (path.includes("page_size=1")) return ok(rawPage(pageOf([rows[0]], 87)));
      if (path.includes("sku=ZZZ")) return ok(rawPage(pageOf([])));
      return ok(rawPage(pageOf(rows, 3)));
    };
    screenFor({ initial: initialOk(pageOf([])), search: "?sku=ZZZ" });
    expect(screen.getByText("조건에 맞는 SKU가 없습니다")).toBeTruthy();
    expect(await screen.findByText(/87건 중 0건/)).toBeTruthy();
    expect(screen.getByText(/SKU 앞부분: ZZZ/)).toBeTruthy();
    expect(screen.queryByText("입고할 수 있는 SKU가 없습니다")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "필터 초기화" }));
    expect(window.location.search).toBe("");
    expect(await screen.findByText("필터를 초기화했습니다. 3개 SKU")).toBeTruthy();
    expect(screen.getByText("수건 1호")).toBeTruthy();
  });

  test("the total is not read while nothing is filtered or the list has rows", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths().filter((path) => path.includes("page_size=1"))).toEqual([]);
  });

  test("the server read failed: the list starts in the error state with the filter and a retry, and reads nothing by itself", async () => {
    screenFor({ initial: initialFailed, search: "?sku=TWL&stock_state=AVAILABLE" });
    expect(screen.getByText("재고 목록을 불러오지 못했습니다")).toBeTruthy();
    expect(screen.getByText(/서버가 응답하지 않았습니다/)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /SKU 검색/ })).toHaveProperty("value", "TWL");
    expect(screen.getByText("한빛리빙(가상)")).toBeTruthy();
    await act(async () => {});
    expect(listPaths()).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: /다시 시도/ }));
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("sku=TWL");
    expect(listPaths()[0]).toContain("stock_state=AVAILABLE");
    expect(await screen.findByText("수건 1호")).toBeTruthy();
    expect(screen.queryByText("재고 목록을 불러오지 못했습니다")).toBeNull();
  });

  test("after a failed server read, changing the filter and back reads the list again and drops the old error", async () => {
    screenFor({ initial: initialFailed });
    await userEvent.click(screen.getByRole("radio", { name: "판매 가능" }));
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    await userEvent.click(screen.getByRole("radio", { name: "전체" }));
    await waitFor(() => expect(listPaths()).toHaveLength(2));
    expect(listPaths()[1]).not.toContain("stock_state");
    expect(await screen.findByText("수건 1호")).toBeTruthy();
    expect(screen.queryByText("재고 목록을 불러오지 못했습니다")).toBeNull();
  });

  test("a failed read after a filter change is the error state too", async () => {
    routes.balances = () => lost;
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "판매 가능" }));
    expect(await screen.findByText("재고 목록을 불러오지 못했습니다")).toBeTruthy();
  });
});

describe("[입고 등록] by role", () => {
  test.each([
    ["ADMIN", true],
    ["WAREHOUSE", true],
    ["SALES", false],
  ] as const)("%s: button is %s once the receipt page exists", (role, shown) => {
    availableRoutes.receipts = true;
    screenFor({ role });
    const link = screen.queryByRole("link", { name: /입고 등록/ });
    expect(link !== null).toBe(shown);
    if (link) expect(link.getAttribute("href")).toBe("/o/org-1/receipts/new");
  });

  test("with the flag off (no receipt page) no role gets the button (it would open the in-shell 404)", () => {
    availableRoutes.receipts = false;
    screenFor({ role: "ADMIN" });
    expect(screen.queryByRole("link", { name: /입고 등록/ })).toBeNull();
  });
});

// ---- history panel -----------------------------------------------------------------------------------------------
describe("history panel", () => {
  const panel = () => document.querySelector<HTMLElement>("[data-slot='history-panel']")!;

  test("opens from the row button, shows the numbers of the row, and moves the focus to its title", async () => {
    routes.movements = () => ok(movementPage(["m1", "m2"], 2));
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    await waitFor(() => expect(historyPaths()).toHaveLength(1));
    expect(historyPaths()[0]).toContain("product_id=p-1");
    expect(historyPaths()[0]).toContain("page_size=20");
    expect(historyPaths()[0]).not.toMatch(/[?&](page|cursor)=/);
    const title = within(panel()).getByRole("heading", { name: "재고 변경 이력" });
    expect(document.activeElement).toBe(title);
    expect(within(panel()).getByText("TWL-4001")).toBeTruthy();
    expect(within(panel()).getByText("1,200")).toBeTruthy();
    expect(rowOf("TWL-4001").getAttribute("aria-selected")).toBe("true");
    expect(await within(panel()).findAllByText(/김창고/)).toHaveLength(2);
  });

  test("issue #54: opening moves the focus without scrolling (the panel is still sliding in); switching rows scrolls normally", async () => {
    routes.movements = () => ok(movementPage(["m1"], 1));
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      screenFor();
      await userEvent.click(historyButton("TWL-4001"));
      const title = within(panel()).getByRole("heading", { name: "재고 변경 이력" });
      await waitFor(() => expect(document.activeElement).toBe(title));
      const opened = focus.mock.contexts.findIndex((element) => element === title);
      expect(focus.mock.calls[opened]).toEqual([{ preventScroll: true }]);
      focus.mockClear();
      await userEvent.click(historyButton("TWL-4002"));
      await waitFor(() => expect(focus.mock.contexts).toContain(title));
      const switched = focus.mock.contexts.findIndex((element) => element === title);
      expect(focus.mock.calls[switched]).toEqual([undefined]);
    } finally {
      focus.mockRestore();
    }
  });

  test("closing hands the focus back to the row's history button and clears the selection", async () => {
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    await userEvent.click(within(panel()).getByRole("button", { name: "이력 패널 닫기" }));
    expect(document.querySelector("[data-slot='history-panel']")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(historyButton("TWL-4001")));
    expect(rowOf("TWL-4001").getAttribute("aria-selected")).toBeNull();
  });

  test("pressing the same row's button again closes it, another row's button switches it", async () => {
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    await userEvent.click(historyButton("TWL-4003"));
    expect(within(panel()).getByText("TWL-4003")).toBeTruthy();
    expect(document.activeElement).toBe(within(panel()).getByRole("heading", { name: "재고 변경 이력" }));
    await userEvent.click(historyButton("TWL-4003"));
    expect(document.querySelector("[data-slot='history-panel']")).toBeNull();
  });

  test("[더 보기] reads the next 20, drops a row that came on two pages, and toasts the count that is new", async () => {
    const first = Array.from({ length: 20 }, (_, i) => `m${i + 1}`);
    const second = ["m20", ...Array.from({ length: 4 }, (_, i) => `n${i + 1}`)];
    routes.movements = (path) =>
      path.includes("cursor=Hist-_2") ? ok(movementPage(second, 25)) : ok(movementPage(first, 25, "Hist-_2"));
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    await within(panel()).findByText("RC-m1");
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(20);

    await userEvent.click(within(panel()).getByRole("button", { name: /더 보기/ }));
    await within(panel()).findByText("RC-n4");
    // The next_cursor of the first response is sent back unchanged; page numbers are never sent.
    expect(historyPaths().at(-1)).toContain("cursor=Hist-_2");
    expect(historyPaths().at(-1)).toContain("page_size=20");
    expect(historyPaths().at(-1)).not.toMatch(/[?&]page=/);
    // 24 distinct movements: m20 was on both pages and counts once.
    expect(within(panel()).getAllByRole("listitem")).toHaveLength(24);
    expect(await screen.findByText("이력 4건을 더 불러왔습니다")).toBeTruthy();
    expect(within(panel()).getByText("모든 이력을 표시했습니다")).toBeTruthy();
    expect(within(panel()).queryByRole("button", { name: /더 보기/ })).toBeNull();
  });

  test("an order movement links to the order, a receipt shows its number", async () => {
    routes.movements = () => ok({ count: 2, next_cursor: null, previous_cursor: null, results: [orderMovement("m1"), movement("m2")] });
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    const link = await within(panel()).findByRole("link", { name: /SO-0007/ });
    expect(link.getAttribute("href")).toBe("/o/org-1/orders/o-7");
    expect(within(panel()).getByText("RC-m2")).toBeTruthy();
    expect(within(panel()).queryByRole("link", { name: /RC-m2/ })).toBeNull();
  });

  test("until the order detail page exists an order movement shows the number as text, not a link", async () => {
    availableRoutes.orderDetail = false;
    routes.movements = () => ok({ count: 1, next_cursor: null, previous_cursor: null, results: [orderMovement("m1")] });
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    expect(await within(panel()).findByText("SO-0007")).toBeTruthy();
    expect(within(panel()).queryByRole("link")).toBeNull();
  });

  test("no history yet: the empty line, no error", async () => {
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    expect(await within(panel()).findByText("변경 이력이 없습니다")).toBeTruthy();
    expect(within(panel()).queryByText("이력을 불러오지 못했습니다")).toBeNull();
  });

  test("a failed history read is shown inside the panel only: the list and the numbers stay, and retry reads it again", async () => {
    let fail = true;
    routes.movements = () => (fail ? lost : ok(movementPage(["m1"], 1)));
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    expect(await within(panel()).findByText("이력을 불러오지 못했습니다")).toBeTruthy();
    expect(within(panel()).getByText(/재고 수량은 표와 위 요약 그대로입니다/)).toBeTruthy();
    // The list is untouched and its quantities and the panel summary are the same numbers.
    expect(screen.queryByText("재고 목록을 불러오지 못했습니다")).toBeNull();
    expect(screen.getByText("수건 2호")).toBeTruthy();
    expect(within(panel()).getByText("1,200")).toBeTruthy();

    fail = false;
    await userEvent.click(within(panel()).getByRole("button", { name: /다시 시도/ }));
    expect(await within(panel()).findByText("RC-m1")).toBeTruthy();
    expect(within(panel()).queryByText("이력을 불러오지 못했습니다")).toBeNull();
  });

  test("404: the panel names nothing about the object", async () => {
    routes.movements = () => problem(404, "NOT_FOUND");
    screenFor();
    await userEvent.click(historyButton("TWL-4001"));
    expect(await within(panel()).findByText("이력을 찾을 수 없습니다")).toBeTruthy();
    expect(within(panel()).queryByText("TWL-4001")).toBeNull();
    expect(within(panel()).queryByText("수건 1호")).toBeNull();
    expect(within(panel()).queryByText("1,200")).toBeNull();
    expect(within(panel()).queryByText("이력을 불러오지 못했습니다")).toBeNull();
  });

  test("docked: the table column is held inside content-max and the panel sticks to the window's right edge (Decisions 144)", async () => {
    screenFor();
    const column = () => document.querySelector<HTMLElement>("[data-slot='stock-column']")!;
    const cap = "max-w-[calc(var(--content-max)-var(--panel-width)-var(--space-6)*2)]";
    expect(column().classList.contains(cap)).toBe(false);
    await userEvent.click(historyButton("TWL-4001"));
    expect(await within(panel()).findByRole("heading", { name: "재고 변경 이력" })).toBeTruthy();
    expect(column().classList.contains(cap)).toBe(true);
    // The shell lifts main's content-max while this element is in the page; ml-auto keeps the panel at the edge.
    expect(panel().hasAttribute("data-history-open")).toBe(true);
    expect(panel().classList.contains("ml-auto")).toBe(true);
    await userEvent.click(within(panel()).getByRole("button", { name: "이력 패널 닫기" }));
    await waitFor(() => expect(panel()).toBeNull());
    expect(column().classList.contains(cap)).toBe(false);
  });

  test("1024-1279px (narrow dock): the panel is docked but the table column gets no cap", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(min-width: 1024px)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      screenFor();
      await userEvent.click(historyButton("TWL-4001"));
      expect(await within(panel()).findByRole("heading", { name: "재고 변경 이력" })).toBeTruthy();
      expect(panel().classList.contains("w-panel-narrow")).toBe(true);
      expect(document.querySelector("[data-slot='stock-column']")!.className).not.toContain("max-w-");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("below 1024px it is a Sheet that takes the focus on its title and gives it back on close", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      screenFor();
      await userEvent.click(historyButton("TWL-4001"));
      const dialog = await screen.findByRole("dialog");
      const title = within(dialog).getByRole("heading", { name: "재고 변경 이력" });
      await waitFor(() => expect(document.activeElement).toBe(title));
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(historyButton("TWL-4001")));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ---- unconfirmed receipt ------------------------------------------------------------------------------------------
describe("unconfirmed receipt", () => {
  // 보관한 요청은 보낸 뒤 24시간에 지워진다. 고정 날짜로 두면 그 날짜에서 하루가 지난 뒤 시험이 깨지므로(이슈 #48)
  // 보낸 시각은 지금보다 30초 전으로 잡는다.
  const sentAt = Date.now() - 30_000;
  function plant({ recheckUsed = false } = {}) {
    browserWriteStore().save(
      { userId, orgId, action: "receipt", target: "collection" },
      {
        key: "11111111-1111-4111-8111-111111111111",
        method: "POST",
        path: `/api/v1/organizations/${orgId}/receipts/`,
        body: { product_id: "p-1", quantity: 120 },
        sentAt,
        recheckUsed,
        requestId: "req-lost-1",
        leaveMarker: true,
      },
    );
  }
  const receiptBody = {
    id: "r-1",
    receipt_no: "RC-0001",
    product: rows[0].product,
    quantity: 120,
    balance: { on_hand: 1360, reserved: 40, available: 1320 },
    movement_id: "m-1",
    created_at: "2026-12-08T05:01:00Z",
  };
  const pendingAlert = () => document.querySelector<HTMLElement>("[data-slot='pending-receipt-alert']");

  test("the warning shows the request ID, the time to the second, the sentence and [결과 확인]", async () => {
    plant();
    screenFor();
    const alert = await waitFor(() => {
      const node = pendingAlert();
      expect(node).not.toBeNull();
      return node!;
    });
    expect(within(alert).getByText("입고 결과를 아직 확인하지 못했습니다")).toBeTruthy();
    expect(within(alert).getByText("req-lost-1")).toBeTruthy();
    expect(alert.textContent).toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(alert.textContent).toContain("처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다.");
    expect(within(alert).getByRole("button", { name: "결과 확인" })).toBeTruthy();
  });

  test("the row shows the last confirmed 판매 가능 and 실재고 as pending values, and 예약 as it is", async () => {
    plant();
    screenFor();
    await waitFor(() => expect(pendingAlert()).not.toBeNull());
    const row = rowOf("TWL-4001");
    expect(row.getAttribute("data-row-state")).toBe("unconfirmed");
    const pendingValues = row.querySelectorAll("[data-slot='pending-value']");
    expect(pendingValues).toHaveLength(2);
    expect([...pendingValues].map((node) => node.querySelector("[data-slot='pending-value-number']")!.textContent)).toEqual(["1,200", "1,240"]);
    // Other rows are untouched.
    expect(rowOf("TWL-4003").querySelectorAll("[data-slot='pending-value']")).toHaveLength(0);
  });

  test("no expected quantity is ever shown: 1,200 + 120 = 1,320 and 1,240 + 120 = 1,360 appear nowhere in the table or the panel", async () => {
    plant();
    screenFor();
    await waitFor(() => expect(pendingAlert()).not.toBeNull());
    const table = document.querySelector("table")!;
    expect(table.textContent).not.toContain("1,320");
    expect(table.textContent).not.toContain("1,360");
    await userEvent.click(historyButton("TWL-4001"));
    const text = document.querySelector("[data-slot='history-panel']")!.textContent!;
    expect(text).not.toContain("1,320");
    expect(text).not.toContain("1,360");
    expect(text).toContain("1,200");
  });

  test("[결과 확인] with the server's answer replaces the values with the confirmed ones, marks the row and says so", async () => {
    plant();
    api.apiWrite.mockResolvedValue({ kind: "success", status: 200, data: receiptBody });
    routes.balances = () => ok(rawPage(pageOf([balance(1, 1360, 40), rows[1], rows[2]])));
    screenFor();
    await userEvent.click(await screen.findByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(pendingAlert()).toBeNull());
    const row = rowOf("TWL-4001");
    expect(row.querySelectorAll("[data-slot='pending-value']")).toHaveLength(0);
    expect(row.getAttribute("data-row-state")).toBeNull();
    expect(within(row).getByText("1,320")).toBeTruthy();
    expect(within(row).getByText("1,360")).toBeTruthy();
    expect(row.className).toContain("row-mark");
    expect(await screen.findByText("수량을 다시 읽었습니다")).toBeTruthy();
    // The success alert of the hand-off says what the server confirmed.
    expect(document.querySelector("[data-slot='receipt-saved-alert']")!.textContent).toContain("판매 가능 1,320개");
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("[결과 확인] of a receipt that has an amount tells the server's 「매입 금액」; a stored body from before prices (no unit_cost) is sent as it was and no amount is made up", async () => {
    plant();
    api.apiWrite.mockResolvedValue({ kind: "success", status: 200, data: { ...receiptBody, unit_cost: 1500, amount: 180000 } });
    routes.balances = () => ok(rawPage(pageOf([balance(1, 1360, 40), rows[1], rows[2]])));
    screenFor();
    await userEvent.click(await screen.findByRole("button", { name: "결과 확인" }));
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot='receipt-saved-alert']");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("입고 120개를 저장했습니다. 판매 가능 1,320개 · 매입 금액 180,000원");
    // The planted request is the old shape ({product_id, quantity}): the check resends it as it is (the server replays it).
    expect(api.apiWrite.mock.calls[0][1]).toMatchObject({ body: { product_id: "p-1", quantity: 120 } });
  });

  test("[결과 확인] of a receipt replayed from before prices has no 「매입 금액」 in the alert", async () => {
    plant();
    api.apiWrite.mockResolvedValue({ kind: "success", status: 200, data: receiptBody });
    routes.balances = () => ok(rawPage(pageOf([balance(1, 1360, 40), rows[1], rows[2]])));
    screenFor();
    await userEvent.click(await screen.findByRole("button", { name: "결과 확인" }));
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot='receipt-saved-alert']");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).not.toContain("매입 금액");
  });

  test("still unconfirmed after the one check: the pending values stay and the button is gone", async () => {
    plant();
    api.apiWrite.mockResolvedValue(lost);
    screenFor();
    await userEvent.click(await screen.findByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "결과 확인" })).toBeNull());
    expect(pendingAlert()).not.toBeNull();
    expect(rowOf("TWL-4001").querySelectorAll("[data-slot='pending-value']")).toHaveLength(2);
    expect(pendingAlert()!.textContent).not.toContain("[결과 확인]을 누를 때");
    expect(screen.queryByText("수량을 다시 읽었습니다")).toBeNull();
  });

  test("a check used before a reload has no button from the start", async () => {
    plant({ recheckUsed: true });
    screenFor();
    await waitFor(() => expect(pendingAlert()).not.toBeNull());
    expect(screen.queryByRole("button", { name: "결과 확인" })).toBeNull();
  });
});

// ---- hand-off from ERP-S04 ----------------------------------------------------------------------------------------
describe("hand-off from the receipt screen (G11)", () => {
  const flash = { userId, orgId, productId: "p-1", sku: "TWL-4001", quantity: 120, available: 1320, savedAt: Date.now() };

  test("[입고 더 등록] is left out until the receipt page exists; the alert stays", async () => {
    availableRoutes.receipts = false;
    saveReceiptFlash(sessionStorage, flash);
    screenFor({ search: "?sku=TWL-4001&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot=receipt-saved-alert]");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("입고 120개를 저장했습니다");
    expect(within(alert).queryByRole("link", { name: "입고 더 등록" })).toBeNull();
  });

  test("a sessionStorage that throws when it is read does not break the arrival: no note, the row is selected", async () => {
    const spy = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    try {
      screenFor({ search: "?sku=TWL-4001&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
      await act(async () => {});
      expect(rowOf("TWL-4001").getAttribute("aria-selected")).toBe("true");
      expect(document.querySelector("[data-slot=receipt-saved-alert]")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  test("the success alert tells the amount the server worked out for the receipt (매입 금액), only when the note carries it", async () => {
    saveReceiptFlash(sessionStorage, { ...flash, amount: 720000 });
    window.history.replaceState(null, "", `/o/${orgId}/inventory?sku=TWL-4001&product=p-1`);
    screenFor({ search: "?sku=TWL-4001&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot='receipt-saved-alert']");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("입고 120개를 저장했습니다. 판매 가능 1,320개 · 매입 금액 720,000원");
  });

  test("?product= selects the row, opens its panel, marks the row; the success alert gets the focus and the note is used once", async () => {
    saveReceiptFlash(sessionStorage, flash);
    window.history.replaceState(null, "", `/o/${orgId}/inventory?sku=TWL-4001&product=p-1`);
    screenFor({ search: "?sku=TWL-4001&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
    const alert = await waitFor(() => {
      const node = document.querySelector<HTMLElement>("[data-slot='receipt-saved-alert']");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("TWL-4001");
    expect(alert.textContent).toContain("입고 120개를 저장했습니다. 판매 가능 1,320개");
    expect(within(alert).getByRole("link", { name: "입고 더 등록" }).getAttribute("href")).toBe("/o/org-1/receipts/new");
    // 1.0 기능 7: a note without an amount says none (the server sent none); the amount is only ever the server's.
    expect(alert.textContent).not.toContain("매입 금액");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(rowOf("TWL-4001").getAttribute("aria-selected")).toBe("true");
    expect(rowOf("TWL-4001").className).toContain("row-mark");
    expect(document.querySelector("[data-slot='history-panel']")).not.toBeNull();
    // The note is gone: another arrival does not show the alert again.
    expect(sessionStorage.getItem("smartflow:receipt-flash")).toBeNull();
  });

  test("below 1024px the panel waits for the history button, so the Sheet does not cover the alert the focus went to", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      saveReceiptFlash(sessionStorage, flash);
      screenFor({ search: "?sku=TWL-4001&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
      const alert = await waitFor(() => {
        const node = document.querySelector<HTMLElement>("[data-slot='receipt-saved-alert']");
        expect(node).not.toBeNull();
        return node!;
      });
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(rowOf("TWL-4001").getAttribute("aria-selected")).toBe("true");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("without a note the panel opens and no alert is drawn", async () => {
    screenFor({ search: "?product=p-3", product: "p-3" });
    expect(rowOf("TWL-4003").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector("[data-slot='history-panel']")).not.toBeNull();
    expect(document.querySelector("[data-slot='receipt-saved-alert']")).toBeNull();
    expect(rowOf("TWL-4003").className).not.toContain("row-mark");
  });

  test("a note for another user is dropped and not shown", async () => {
    saveReceiptFlash(sessionStorage, { ...flash, userId: "someone-else" });
    screenFor({ search: "?product=p-1", product: "p-1" });
    await act(async () => {});
    expect(document.querySelector("[data-slot='receipt-saved-alert']")).toBeNull();
    expect(sessionStorage.getItem("smartflow:receipt-flash")).toBeNull();
  });

  test("closing the panel removes ?product= from the address and keeps the other filters", async () => {
    screenFor({ search: "?sku=TWL&product=p-1", product: "p-1", initial: initialOk(pageOf([rows[0]])) });
    await userEvent.click(within(document.querySelector<HTMLElement>("[data-slot='history-panel']")!).getByRole("button", { name: "이력 패널 닫기" }));
    expect(window.location.search).toBe("?sku=TWL");
  });
});

// ---- stock adjustment (1.0 기능 3, SB-ERP-S03-1440-adjust) --------------------------------------------------------------
describe("stock adjustment", () => {
  const adjustBody = (overrides: Record<string, unknown> = {}) => ({
    product: rows[0].product,
    reason: "COUNT_DIFF",
    note: null,
    delta: -6,
    balance: { on_hand: 1234, reserved: 40, available: 1194 },
    movement_id: "m-adj",
    created_at: "2026-12-10T00:42:00Z",
    ...overrides,
  });
  const adjustMovement = {
    ...movement("adj", -6),
    type: "ADJUST",
    on_hand_delta: -6,
    source: { type: "ADJUST", reason: "COUNT_DIFF", note: "3층 선반" },
  };
  const stockChanged = (overrides: Record<string, unknown> = {}): ApiResult =>
    ({
      kind: "problem",
      problem: {
        status: 409,
        code: "STOCK_CHANGED",
        requestId: "req-9",
        stockChange: { expectedOnHand: 1240, currentOnHand: 1280, currentReserved: 40, asOf: "2026-12-10T00:31:00Z" },
        ...overrides,
      },
    }) as ApiResult;
  const invalidInput = (field: string, message: string, code?: string, extra: Record<string, unknown> = {}): ApiResult =>
    ({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", requestId: "req-8", errors: [{ field, message, ...(code ? { code } : {}) }], ...extra },
    }) as ApiResult;
  const belowReserved = (reserved: number): ApiResult =>
    invalidInput(
      "/counted_quantity",
      `확정 주문이 예약한 ${reserved}개보다 적게 맞출 수 없습니다. 먼저 확정을 취소하거나 수량을 줄이세요.`,
      "BELOW_RESERVED",
      { reservedQuantity: reserved },
    );
  const sent = () => api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));

  const panelEl = () => document.querySelector<HTMLElement>("[data-slot='history-panel']")!;
  const adjustButton = () => within(panelEl()).getByRole("button", { name: "재고 조정" });
  const dialog = () => screen.getByRole("dialog", { name: "재고 조정" });
  const countedBox = () => within(dialog()).getByRole("textbox", { name: /^실사 수량/ }) as HTMLInputElement;
  const noteBox = () => within(dialog()).getByRole("textbox", { name: /^메모/ }) as HTMLInputElement;
  const save = () => within(dialog()).getByRole("button", { name: "조정 저장" });
  const diff = () => dialog().querySelector("[data-slot=adjust-diff]")!.textContent;

  async function openDialog(user: ReturnType<typeof userEvent.setup>, row = 1) {
    await user.click(historyButton(`TWL-400${row}`));
    await within(panelEl()).findByRole("button", { name: "재고 조정" });
    await user.click(adjustButton());
    await screen.findByRole("dialog", { name: "재고 조정" });
  }

  async function fill(user: ReturnType<typeof userEvent.setup>, counted: string, reason: string | null, note = "") {
    if (counted) await user.type(countedBox(), counted);
    if (reason) await user.click(within(dialog()).getByRole("radio", { name: reason }));
    if (note) await user.type(noteBox(), note);
  }

  test("[재고 조정] is at the head of the panel for ADMIN and WAREHOUSE and is not drawn for SALES", async () => {
    for (const [role, drawn] of [["ADMIN", true], ["WAREHOUSE", true], ["SALES", false]] as const) {
      const view = screenFor({ role });
      await userEvent.click(historyButton("TWL-4001"));
      expect(within(panelEl()).queryByRole("button", { name: "재고 조정" }) !== null, role).toBe(drawn);
      view.unmount();
      cleanup();
    }
  });

  test("the dialog shows the server's numbers and time, takes the focus in the quantity box and works out the difference as typed", async () => {
    const user = userEvent.setup();
    screenFor();
    await openDialog(user);
    expect(within(dialog()).getByText("TWL-4001")).toBeTruthy();
    const summary = dialog().querySelector("[data-slot=adjust-current]")!;
    expect(summary.textContent).toContain("현재 실재고1,240");
    expect(summary.textContent).toContain("예약40");
    expect(summary.textContent).toContain("12-08 14:00");
    expect(document.activeElement).toBe(countedBox());
    expect(countedBox().getAttribute("inputmode")).toBe("numeric");

    await user.type(countedBox(), "1234");
    expect(diff()).toBe("현재 실재고 1,240 → 실사 1,234, 차이 −6");
    await user.clear(countedBox());
    await user.type(countedBox(), "1,300");
    expect(diff()).toBe("현재 실재고 1,240 → 실사 1,300, 차이 +60");
    expect(dialog().querySelector("[data-slot=adjust-diff]")!.getAttribute("aria-live")).toBe("polite");
  });

  test("the four reasons are a required radio group and the memo says (선택), and 필수 for 기타", async () => {
    const user = userEvent.setup();
    screenFor();
    await openDialog(user);
    const group = within(dialog()).getByRole("radiogroup", { name: /사유/ });
    expect(within(group).getAllByRole("radio").map((radio) => radio.parentElement!.textContent)).toEqual(["기초재고", "실사 차이", "파손·분실", "기타"]);
    expect(within(group).getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(dialog().textContent).toContain("메모 (선택)");
    await user.click(within(dialog()).getByRole("radio", { name: "기타" }));
    expect(dialog().textContent).toContain("메모 필수");
  });

  test("empty required inputs send nothing, tell each, keep the focus on the button and read the message", async () => {
    const user = userEvent.setup();
    screenFor();
    await openDialog(user);
    save().focus();
    await user.click(save());
    expect(sent()).toEqual([]);
    expect(within(dialog()).getByText("실사 수량을 입력하세요")).toBeTruthy();
    expect(within(dialog()).getByText("사유를 고르세요")).toBeTruthy();
    expect(document.activeElement).toBe(save());
    expect(dialog().querySelector("[data-slot=validation-live]")!.textContent).toContain("실사 수량: 실사 수량을 입력하세요.");
    expect(countedBox().getAttribute("aria-invalid")).toBe("true");

    await fill(user, "1234", "기타");
    await user.click(save());
    expect(sent()).toEqual([]);
    expect(within(dialog()).getByText("사유가 기타이면 메모를 입력하세요")).toBeTruthy();
  });

  test("a count below the reserved quantity is not decided by the screen: it is sent, and the server's 400 (code BELOW_RESERVED) draws the field error and the link", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(belowReserved(40));
    screenFor();
    await openDialog(user);
    await fill(user, "30", "실사 차이");
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    await user.click(save());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ counted_quantity: 30, expected_on_hand: 1240, reason: "COUNT_DIFF" });
    expect((await within(dialog()).findByRole("alert")).textContent).toBe("확정 주문이 예약한 40개보다 적게 맞출 수 없습니다. 먼저 확정을 취소하거나 수량을 줄이세요.");
    const link = within(dialog()).getByRole("link", { name: "TWL-4001의 확정 주문 보기" });
    expect(link.getAttribute("href")).toBe(`/o/${orgId}/orders?status=CONFIRMED%2CPARTIALLY_SHIPPED&q=TWL-4001`);
    expect(diff()).toBe("현재 실재고 1,240 → 실사 30, 차이 −1,210");
    expect(document.activeElement).toBe(countedBox());
  });

  test("the same quantity as the screen's current one is also the server's decision (a stale screen would be wrong); a text that is not a number is the screen's", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(invalidInput("/counted_quantity", "현재 실재고와 같습니다. 실사 수량을 확인하세요."));
    screenFor();
    await openDialog(user);
    await fill(user, "1240", "실사 차이");
    await user.click(save());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe("현재 실재고와 같습니다. 실사 수량을 확인하세요.");
    // No code: no link to the confirmed orders.
    expect(within(dialog()).queryByRole("link")).toBeNull();
    await user.clear(countedBox());
    await user.type(countedBox(), "12a");
    await user.click(save());
    expect(sent()).toHaveLength(1);
    expect(within(dialog()).getByText("실사 수량은 0 이상의 정수로 입력하세요")).toBeTruthy();
  });

  test("saving sends the counted quantity, the on-hand the screen saw, the reason and the memo with one key; the history and the numbers follow", async () => {
    const user = userEvent.setup();
    let history: unknown[] = [movement("a")];
    routes.movements = () => ok({ count: history.length, next_cursor: null, previous_cursor: null, results: history });
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody({ note: "3층 선반" })));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이", "  3층 선반  ");
    history = [adjustMovement, movement("a")];
    // The list is read again after the write and now carries the server's new numbers.
    routes.balances = () => ok(rawPage(pageOf([{ ...rows[0], onHand: 1234, available: 1194 }, rows[1], rows[2]])));
    await user.click(save());

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    const [request] = sent();
    expect(request.path).toBe(`/api/v1/organizations/${orgId}/stock-balances/p-1/adjust/`);
    expect(request.body).toEqual({ counted_quantity: 1234, expected_on_hand: 1240, reason: "COUNT_DIFF", note: "3층 선반" });
    expect(request.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent()).toHaveLength(1);
    // The history is read again and the adjustment is its first row: 「재고 조정 · 실사 차이」, −6, the memo.
    await waitFor(() => expect(within(panelEl()).getByText("메모: 3층 선반")).toBeTruthy());
    const first = panelEl().querySelector<HTMLElement>("[data-slot=history-list] > li")!;
    expect(first.textContent).toContain("재고 조정 · 실사 차이");
    expect(first.textContent).toContain("−6");
    // The summary shows the server's numbers and the toast says so.
    expect(within(panelEl()).getByText("1,194")).toBeTruthy();
    expect(screen.getByText("재고를 조정했습니다")).toBeTruthy();
    expect(document.activeElement).toBe(adjustButton());
  });

  // 이슈 #78: 쓰기 직전에 이미 날아간 읽기(그 키에는 데이터가 아직 없다)는 쓰기보다 먼저 보낸 것이다. invalidateQueries만 쓰면 새 읽기를 보내지 않고
  // 그 읽기를 그대로 돌려받아, 쓰기 전 값이 마지막 답이 된다. refreshAfterWrite가 그 읽기를 취소하고 쓰기 뒤의 새 읽기로 바꾼다.
  test("a history read that was already in the air when the adjustment was saved cannot overwrite the history read after it", async () => {
    const user = userEvent.setup();
    const stale = [movement("a")];
    const fresh = [adjustMovement, movement("a")];
    let answerLate!: (result: ApiResult) => void;
    const lateRead = new Promise<ApiResult>((resolve) => {
      answerLate = resolve;
    });
    let reads = 0;
    routes.movements = () => {
      reads += 1;
      // The first read is the one the panel sent on opening; it answers late, with the history as it was before the write.
      return reads === 1 ? lateRead : ok({ count: fresh.length, next_cursor: null, previous_cursor: null, results: fresh });
    };
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody({ note: "3층 선반" })));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이", "3층 선반");
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    expect(screen.getByText("재고를 조정했습니다")).toBeTruthy();

    // The late answer still lacks the adjustment. The read after the write is a new one, so it wins.
    answerLate(ok({ count: stale.length, next_cursor: null, previous_cursor: null, results: stale }));

    await waitFor(() => expect(historyPaths().length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(within(panelEl()).getByText("메모: 3층 선반")).toBeTruthy());
    await act(async () => {});
    expect(within(panelEl()).getByText("메모: 3층 선반")).toBeTruthy();
  });

  test("a list read that was already in the air when the adjustment was saved cannot bring the old numbers back", async () => {
    const user = userEvent.setup();
    let answerLate!: (result: ApiResult) => void;
    const lateRead = new Promise<ApiResult>((resolve) => {
      answerLate = resolve;
    });
    let reads = 0;
    // The first read after the page opened is the search the person sent. It answers late, with the numbers as they were before the write.
    routes.balances = () => {
      reads += 1;
      return reads === 1 ? lateRead : ok(rawPage(pageOf([{ ...rows[0], onHand: 1234, available: 1194 }, rows[1], rows[2]])));
    };
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody()));
    screenFor();
    await user.type(screen.getByRole("textbox", { name: /SKU 검색/ }), "TWL{Enter}");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    // The rows of the list before the search stay on screen (keepPreviousData), so the person can still open one and adjust it.
    await openDialog(user);
    await fill(user, "1234", "실사 차이");
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    expect(screen.getByText("재고를 조정했습니다")).toBeTruthy();

    answerLate(ok(rawPage(pageOf(rows))));

    await waitFor(() => expect(listPaths().length).toBeGreaterThanOrEqual(2));
    await act(async () => {});
    await waitFor(() => expect(within(rowOf("TWL-4001")).getByText("1,194")).toBeTruthy());
    expect(within(rowOf("TWL-4001")).queryByText("1,200")).toBeNull();
  });

  test("a memo is left out of the body when it is empty", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody()));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "파손·분실");
    await user.click(save());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ counted_quantity: 1234, expected_on_hand: 1240, reason: "DAMAGE_LOSS" });
  });

  test("409 STOCK_CHANGED: a warning with the new numbers, the difference worked out again, the input kept, and a new key for the next save", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(stockChanged()).mockResolvedValueOnce(ok(adjustBody({ delta: -46, balance: { on_hand: 1234, reserved: 40, available: 1194 } })));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이", "3층");
    await user.click(save());

    const alert = await screen.findByText("그사이 수량이 바뀌었습니다");
    expect(alert.closest("[data-tone=warning]")).not.toBeNull();
    expect(dialog().textContent).toContain("다른 작업으로 실재고가 1,240개에서 1,280개로 바뀌었습니다");
    expect(dialog().textContent).not.toContain("입고");
    expect(dialog().textContent).toContain("요청 ID");
    const summary = dialog().querySelector("[data-slot=adjust-current]")!;
    expect(summary.textContent).toContain("현재 실재고1,280");
    expect(summary.textContent).toContain("12-10 09:31");
    expect(diff()).toBe("현재 실재고 1,280 → 실사 1,234, 차이 −46");
    expect(countedBox().value).toBe("1234");
    expect((within(dialog()).getByRole("radio", { name: "실사 차이" }) as HTMLInputElement).checked).toBe(true);
    expect(noteBox().value).toBe("3층");
    expect(document.activeElement).toBe(alert.closest("[data-slot=stock-changed-alert]"));
    expect(screen.queryByRole("dialog", { name: "재고 조정" })).not.toBeNull();

    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    const [first, second] = sent();
    expect(first.body).toMatchObject({ expected_on_hand: 1240 });
    expect(second.body).toMatchObject({ counted_quantity: 1234, expected_on_hand: 1280 });
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  test("a 400 below the reserved quantity from the server shows its sentence with the link, and the focus goes to the quantity box", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(belowReserved(60));
    screenFor();
    await openDialog(user);
    await fill(user, "50", "실사 차이");
    // The screen thinks 40 are reserved, so it sends; the server knows 60.
    await user.click(save());
    await waitFor(() => expect(within(dialog()).getByText(/예약한 60개보다/)).toBeTruthy());
    expect(within(dialog()).getByRole("link", { name: "TWL-4001의 확정 주문 보기" })).toBeTruthy();
    expect(document.activeElement).toBe(countedBox());
    expect(countedBox().value).toBe("50");
  });

  test("a result that is not known locks the input, keeps the dialog and offers the one check", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost).mockResolvedValueOnce(ok(adjustBody()));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이");
    await user.click(save());
    const pending = await screen.findByText("재고 조정 결과를 아직 확인하지 못했습니다");
    expect(pending).toBeTruthy();
    expect(countedBox().readOnly).toBe(true);
    expect(save().hasAttribute("disabled")).toBe(true);

    await user.click(within(dialog()).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
  });

  test("a 409 sets the list and the open panel to the server's numbers and reads them again, so reopening the dialog does not meet the same 409", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(stockChanged());
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이");
    // The server's list now says 1,280 (the receipt that made the screen's 1,240 old).
    routes.balances = () => ok(rawPage(pageOf([{ ...rows[0], onHand: 1280, available: 1240 }, rows[1], rows[2]])));
    api.apiFetch.mockClear();
    await user.click(save());
    await screen.findByText("그사이 수량이 바뀌었습니다");
    // The panel's summary and the table row show the server's 1,280 at once.
    expect(within(panelEl()).getByText("1,280")).toBeTruthy();
    expect(within(document.querySelector<HTMLElement>("tr[data-product-id='p-1']")!).getByText("1,280")).toBeTruthy();
    // And both are read again.
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
    await waitFor(() => expect(historyPaths().length).toBeGreaterThan(0));

    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    await user.click(await screen.findByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    await user.click(adjustButton());
    await screen.findByRole("dialog", { name: "재고 조정" });
    expect(dialog().querySelector("[data-slot=adjust-current]")!.textContent).toContain("현재 실재고1,280");
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody({ delta: -46 })));
    await fill(user, "1234", "실사 차이");
    await user.click(save());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toMatchObject({ expected_on_hand: 1280 });
  });

  test("a 409 without numbers the screen can read does not claim a new calculation: the numbers are unknown, saving is off, the lists are read again", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(stockChanged({ stockChange: undefined }));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이");
    api.apiFetch.mockClear();
    await user.click(save());
    const alert = await screen.findByText("그사이 수량이 바뀌었습니다");
    const box = alert.closest("[data-slot=stock-changed-alert]")!;
    expect(box.textContent).toContain("새 현재값을 읽지 못했습니다");
    expect(box.textContent).not.toContain("다시 계산했으니");
    const summary = dialog().querySelector("[data-slot=adjust-current]")!;
    expect(summary.textContent).not.toContain("1,240");
    expect(summary.textContent).toContain("확인 필요");
    expect(diff()).toBe("");
    expect(save().hasAttribute("disabled")).toBe(true);
    expect(countedBox().value).toBe("1234");
    await waitFor(() => expect(listPaths().length).toBeGreaterThan(0));
  });

  test("after a saved adjustment the panel keeps the server's numbers even when the re-read no longer returns the row (a filter, another page)", async () => {
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(ok(adjustBody())).mockResolvedValueOnce(ok(adjustBody({ delta: 1, balance: { on_hand: 1235, reserved: 40, available: 1195 } })));
    screenFor();
    await openDialog(user);
    await fill(user, "1234", "실사 차이");
    // The list read behind the save no longer has the row.
    routes.balances = () => ok(rawPage(pageOf([], 0)));
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: "TWL-4001 변경 이력" })).toBeNull());
    expect(within(panelEl()).getByText("1,194")).toBeTruthy();

    await user.click(adjustButton());
    await screen.findByRole("dialog", { name: "재고 조정" });
    expect(dialog().querySelector("[data-slot=adjust-current]")!.textContent).toContain("현재 실재고1,234");
    await fill(user, "1235", "실사 차이");
    await user.click(save());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toMatchObject({ counted_quantity: 1235, expected_on_hand: 1234 });
  });

  test("the line under the history points to [재고 조정] for the roles that have it and still asks the administrator of the others", async () => {
    for (const [role, text] of [
      ["ADMIN", "수량이 실제와 다르면 [재고 조정]으로 맞추세요."],
      ["WAREHOUSE", "수량이 실제와 다르면 [재고 조정]으로 맞추세요."],
      ["SALES", "수량을 잘못 입력했다면 관리자에게 알려 주세요."],
    ] as const) {
      const view = screenFor({ role });
      await userEvent.click(historyButton("TWL-4001"));
      await waitFor(() => expect(within(panelEl()).queryByText(text)).not.toBeNull());
      expect(within(panelEl()).queryByText(role === "SALES" ? "수량이 실제와 다르면 [재고 조정]으로 맞추세요." : "수량을 잘못 입력했다면 관리자에게 알려 주세요.")).toBeNull();
      view.unmount();
      cleanup();
    }
  });

  test("closing with input asks before it throws the input away; closing an empty dialog does not ask", async () => {
    const user = userEvent.setup();
    screenFor();
    await openDialog(user);
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull();
    expect(document.activeElement).toBe(adjustButton());

    await user.click(adjustButton());
    await screen.findByRole("dialog", { name: "재고 조정" });
    await fill(user, "1234", null);
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    const confirm = await screen.findByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" });
    expect(confirm.textContent).toContain("입력 중인 재고 조정(실사 1234개)");
    await user.click(within(confirm).getByRole("button", { name: "계속 편집" }));
    expect(countedBox().value).toBe("1234");
    await user.click(within(dialog()).getByRole("button", { name: "취소" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "입력 버리고 닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "재고 조정" })).toBeNull());
    expect(sent()).toEqual([]);
  });

  test("the history draws an adjustment without a memo as the type and the reason only", async () => {
    const user = userEvent.setup();
    routes.movements = () =>
      ok({
        count: 1,
        next_cursor: null,
        previous_cursor: null,
        results: [{ ...adjustMovement, on_hand_delta: 50, source: { type: "ADJUST", reason: "OPENING_STOCK", note: null } }],
      });
    screenFor();
    await user.click(historyButton("TWL-4001"));
    const item = await waitFor(() => {
      const found = panelEl().querySelector<HTMLElement>("[data-slot=history-list] > li");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(item.textContent).toContain("재고 조정 · 기초재고");
    expect(item.textContent).toContain("+50");
    expect(item.querySelector("[data-slot=adjust-note]")).toBeNull();
  });
});

test("initialListState is the plain list", () => {
  expect(initialListState(inventoryListSchema).cursor).toBeNull();
});

// ---- 2.0 기능 3: 안전재고, 부족 캡션, [부족] 토글 ---------------------------------------------------------------------
describe("low stock (안전재고)", () => {
  // 수건 1호: 판매 가능 1,200 (안전재고 1,500 미만). 수건 2호: 판매 불가 0 (안전재고 40 미만). 수건 3호: 판매 가능 70, 안전재고 50이라 부족 아님.
  const lowRows = [balance(1, 1240, 40, 1500, true), balance(2, 300, 300, 40, true), balance(3, 80, 10, 50, false)];
  const captionOf = (sku: string) => rowOf(sku).querySelector<HTMLElement>("[data-slot=low-stock-caption]");

  test("a row the server found low carries 「안전재고 n 미만」 under its 판매 가능 number, in the warning colour with a hidden triangle", () => {
    screenFor({ initial: initialOk(pageOf(lowRows)) });
    const caption = captionOf("TWL-4001")!;
    expect(caption.textContent).toBe("안전재고 1,500 미만");
    expect(caption.className).toContain("text-warning-text");
    expect(caption.className).toContain("text-caption");
    expect(caption.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    // 판매 가능 숫자(16/500 strong)가 그 칸에서 가장 눈에 띄는 값이고 캡션은 그 아래 보조다.
    const cell = caption.closest("td")!;
    const number = within(cell).getByText("1,200");
    expect(number.className).toContain("text-strong");
    expect(number.className).toContain("text-num-key");
    expect(number.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a low row with nothing to sell keeps the 판매 불가 badge and the 0, and adds the caption (the badge values are not widened)", () => {
    screenFor({ initial: initialOk(pageOf(lowRows)) });
    const row = rowOf("TWL-4002");
    expect(within(row).getByText("판매 불가")).toBeTruthy();
    expect(captionOf("TWL-4002")!.textContent).toBe("안전재고 40 미만");
    expect(screen.queryByText("부족", { selector: "[data-slot=badge]" })).toBeNull();
  });

  test("a row that is not low has no caption, whatever its safety stock is: the screen never compares the numbers itself", () => {
    screenFor({ initial: initialOk(pageOf(lowRows)) });
    expect(captionOf("TWL-4003")).toBeNull();
    // The server says low for 20 < 100 but the flag is what counts: a row with the flag off has no caption even if the numbers would say low.
    cleanup();
    screenFor({ initial: initialOk(pageOf([balance(4, 100, 80, 100, false)])) });
    expect(captionOf("TWL-4004")).toBeNull();
  });

  test("the 안전재고 [부족] toggle is a pressed button; pressing it writes ?low_stock=1 and reads the list with it", async () => {
    screenFor();
    const toggle = screen.getByRole("button", { name: "부족" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(toggle);
    expect(window.location.search).toBe("?low_stock=1");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("low_stock=1");
    expect(screen.getByRole("button", { name: "부족" }).getAttribute("aria-pressed")).toBe("true");
    // The label is 「안전재고」 and the toolbar is named by it.
    expect(screen.getByRole("toolbar", { name: "안전재고" })).toBeTruthy();
  });

  test("pressing the pressed toggle again turns it off: the address and the request lose low_stock", async () => {
    screenFor({ initial: initialOk(pageOf(lowRows)), search: "?low_stock=1" });
    const toggle = screen.getByRole("button", { name: "부족" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(toggle);
    expect(window.location.search).toBe("");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).not.toContain("low_stock");
    expect(screen.getByRole("button", { name: "부족" }).getAttribute("aria-pressed")).toBe("false");
  });

  test("the toggle is an AND with the stock state and the search: all three are in the address and in the request", async () => {
    screenFor({ search: "?sku=TWL&stock_state=AVAILABLE" });
    await userEvent.click(screen.getByRole("button", { name: "부족" }));
    expect(new URLSearchParams(window.location.search).toString()).toBe("sku=TWL&stock_state=AVAILABLE&low_stock=1");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    const query = new URLSearchParams(listPaths()[0].split("?")[1]);
    expect([query.get("sku"), query.get("stock_state"), query.get("low_stock")]).toEqual(["TWL", "AVAILABLE", "1"]);
    // Changing the stock state keeps the toggle.
    await userEvent.click(screen.getByRole("radio", { name: "판매 불가" }));
    expect(new URLSearchParams(window.location.search).get("low_stock")).toBe("1");
  });

  test("with the toggle on the status line and the pager say 부족", () => {
    screenFor({ initial: initialOk(pageOf([lowRows[0], lowRows[1]], 2)), search: "?low_stock=1" });
    expect(status().textContent).toMatch(/^부족 2개 · 12-08 14:00 기준$/);
    expect(document.querySelector("[data-slot=pagination]")!.textContent).toContain("부족 2개");
  });

  test("a toggle with no result: 「조건에 맞는 재고가 없습니다」, the sentence, the state and the total, and the reset turns the toggle off", async () => {
    routes.balances = (path) => {
      if (path.includes("page_size=1")) return ok(rawPage(pageOf([rows[0]], 1284)));
      if (path.includes("low_stock=1")) return ok(rawPage(pageOf([])));
      return ok(rawPage(pageOf(rows, 3)));
    };
    screenFor({ initial: initialOk(pageOf([])), search: "?stock_state=AVAILABLE&low_stock=1" });
    expect(screen.getByText("조건에 맞는 재고가 없습니다")).toBeTruthy();
    expect(await screen.findByText("안전재고 아래인 상품이 없습니다. 상태: 판매 가능 · 부족 · 1,284개 중 0개")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "필터 초기화" }));
    expect(window.location.search).toBe("");
    expect(await screen.findByText("필터를 초기화했습니다. 3개 SKU")).toBeTruthy();
    expect(screen.getByRole("button", { name: "부족" }).getAttribute("aria-pressed")).toBe("false");
  });
});
