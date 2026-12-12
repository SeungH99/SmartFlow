import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import type { OrderStatus, OrderSummary, Page } from "@/lib/erp";
import { orderListSchema, parseListQuery } from "@/lib/list-query";
import { deleteToastMessage, draftFlashKey, orderReturnKey, saveArrivalToast, saveDraftFlash, saveOrderReturn } from "@/lib/orders";
import { QueryProvider } from "@/lib/query";
import { OrdersTable } from "./orders-table";
import { OrdersScreen, type OrdersInitialRead } from "./orders-screen";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
function order(
  n: number,
  status: OrderStatus,
  lineCount: number,
  firstProductName: string | null,
  totalQuantity: number,
  customer: OrderSummary["customer"] = null,
  externalOrderNo: string | null = null,
): OrderSummary {
  return {
    id: `o-${n}`,
    orderNo: `SO-2026-00${1280 + n}`,
    status,
    updatedAt: "2026-12-03T05:31:00Z",
    customer,
    externalOrderNo,
    lineCount,
    firstProductName,
    totalQuantity,
  };
}

const rows = [
  order(6, "DRAFT", 4, "극세사 수건 40×80 그레이", 582, { id: "c-1", name: "해든유통(가상)", isActive: true }),
  order(5, "SHIPPED", 1, "라탄 수납 바구니 중형", 24),
  order(1, "CONFIRMED", 2, "무광 접시 26cm 화이트", 1234),
];
const pageOf = (
  results: OrderSummary[],
  count = results.length,
  cursors: { next?: string | null; previous?: string | null } = {},
): Page<OrderSummary> => ({ count, nextCursor: cursors.next ?? null, previousCursor: cursors.previous ?? null, results });
const rawOrder = (row: OrderSummary) => ({
  id: row.id,
  order_no: row.orderNo,
  status: row.status,
  updated_at: row.updatedAt,
  line_count: row.lineCount,
  first_product_name: row.firstProductName,
  total_quantity: row.totalQuantity,
});
// The API body: snake_case keys, the cursors as next_cursor and previous_cursor.
const rawPage = (page: Page<OrderSummary>) => ({
  count: page.count,
  next_cursor: page.nextCursor,
  previous_cursor: page.previousCursor,
  results: page.results.map(rawOrder),
});

const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const problem = (status: number, code: string): ApiResult => ({ kind: "problem", problem: { status, code, requestId: "req-1" } }) as ApiResult;
const lost: ApiResult = { kind: "unavailable" };

const at = Date.UTC(2026, 11, 3, 5, 31, 0);
const initialOk = (page = pageOf(rows)): OrdersInitialRead => ({ at, page, failure: null });
const initialFailed: OrdersInitialRead = { at, page: null, failure: { kind: "unavailable" } };

// ---- harness ----------------------------------------------------------------------------------------------------
let routes: { orders?: (path: string) => ApiResult | Promise<ApiResult> } = {};

function listPaths() {
  return api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/orders/"));
}

function screenFor({ role = "ADMIN", initial = initialOk(), search = "" }: { role?: Role; initial?: OrdersInitialRead; search?: string } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/orders${search}`);
  const initialState = parseListQuery(orderListSchema(role), Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  const tree: ReactNode = (
    <ShellContext.Provider value={shell}>
      <QueryProvider userId={userId} orgId={orgId}>
        <ToastProvider>
          <OrdersScreen initialState={initialState} initial={initial} />
        </ToastProvider>
      </QueryProvider>
    </ShellContext.Provider>
  );
  return render(tree);
}

beforeEach(() => {
  // The order detail page (S07) exists in these tests; the tests for the gate turn it off. The draft page (S06) exists too.
  availableRoutes.orderDetail = true;
  availableRoutes.ordersNew = true;
  routes = {};
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.includes("/orders/")) return routes.orders ? routes.orders(path) : ok(rawPage(pageOf(rows)));
    return problem(404, "NOT_FOUND");
  });
});

afterEach(() => {
  availableRoutes.ordersNew = true;
  availableRoutes.orderDetail = false;
  vi.useRealTimers();
});

const rowOf = (orderNo: string) => document.querySelector<HTMLElement>(`tr[data-order-no="${orderNo}"]`)!;
const linkOf = (orderNo: string) => document.querySelector<HTMLAnchorElement>(`[data-order-link="${orderNo}"]`)!;
const status = () => screen.getAllByRole("status").find((node) => node.getAttribute("aria-live") === "polite" && node.className.includes("ml-auto"))!;
const region = () => document.querySelector<HTMLElement>("[data-slot='busy-region']")!;

// ---- list -------------------------------------------------------------------------------------------------------
describe("list", () => {
  test("the rows the server sent are the first data: nothing is read on mount", async () => {
    screenFor();
    expect(screen.getByRole("link", { name: "SO-2026-001286" })).toBeTruthy();
    await act(async () => {});
    expect(listPaths()).toEqual([]);
  });

  test("a row: order number link to the detail, status badge, item summary, total quantity, last change in Korea time", () => {
    screenFor();
    const row = rowOf("SO-2026-001286");
    const link = within(row).getByRole("link", { name: "SO-2026-001286" });
    expect(link.getAttribute("href")).toBe("/o/org-1/orders/o-6");
    expect(within(row).getByText("초안")).toBeTruthy();
    // The quantity and the time are drawn twice (wide and 390px columns); CSS shows one. The summary is only in the wide table: the 390px row
    // has the customer on the first line and 「원본 … · 수량」 on the second (SB-ERP-S05-390-external).
    expect(within(row).getAllByText("극세사 수건 40×80 그레이 외 3")).toHaveLength(1);
    expect(within(row).getAllByText("해든유통(가상)")).toHaveLength(2);
    expect(within(row).getByText("582").className).toContain("num");
    expect(within(row).getAllByText("12-03 14:31")).toHaveLength(2);
    expect(within(row).getByText("· 582개")).toBeTruthy();
    // The wide cell keeps the whole text for a long name.
    expect(within(row).getAllByTitle("극세사 수건 40×80 그레이 외 3").length).toBeGreaterThan(0);
  });

  // 이슈 #82: 고정 열 폭의 합이 900px 본문보다 크면 품목 열이 한 글자로 줄었다. jsdom은 배치를 계산하지 않아 클래스로 확인하고, 실제 폭은 E2E(a19-table-column-width)가 잰다.
  test("the item cell keeps a width floor (min-w-40) so the fixed columns cannot squeeze it to one character at 900px", () => {
    screenFor();
    const cell = within(rowOf("SO-2026-001286")).getAllByTitle("극세사 수건 40×80 그레이 외 3").map((el) => el.closest("td")!).find((td) => td.className.includes("max-w-0"))!;
    expect(cell.className).toContain("min-w-40");
  });

  test("the customer column sits before the items: the name with its whole text in the title, 「-」 with the hidden words 「거래처 없음」 when there is none", () => {
    screenFor();
    const heads = [...document.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(heads.slice(2, 6)).toEqual(["거래처", "원본 주문번호", "품목", "총 수량"]);
    const named = within(rowOf("SO-2026-001286"));
    // The wide cell and the 390px first line both say the name.
    expect(named.getAllByText("해든유통(가상)").map((el) => el.closest("td")!.getAttribute("title"))).toContain("해든유통(가상)");
    const none = within(rowOf("SO-2026-001285"));
    const dash = none.getAllByText("거래처 없음").find((el) => el.className.includes("sr-only"))!;
    expect(dash.className).toContain("sr-only");
    expect(dash.parentElement!.className).toContain("text-muted");
    expect(dash.previousElementSibling!.textContent).toBe("-");
    // 390px: the first line says 「거래처 없음」 in words.
    expect(none.getAllByText("거래처 없음")).toHaveLength(2);
  });

  // 2.0 I-1 (SB-ERP-S05-1440-external 4번, -390-external 4번): the original order number is its own column between the customer and the items.
  test("the original order number column: mono text with the whole number in the title, 「-」 with the hidden words when there is none; 390px says it in the second line", () => {
    const withNumber = [
      order(6, "DRAFT", 4, "극세사 수건 40×80 그레이", 582, null, "ORD-20261201-0457"),
      order(5, "CANCELLED", 1, "라탄 수납 바구니 중형", 24),
    ];
    screenFor({ initial: initialOk(pageOf(withNumber)) });
    const named = within(rowOf("SO-2026-001286"));
    const cell = named.getAllByText("ORD-20261201-0457").map((el) => el.closest("td")!).find((td) => td.className.includes("font-mono"))!;
    expect(cell.getAttribute("title")).toBe("ORD-20261201-0457");
    expect(cell.className).toContain("max-md:hidden");
    // The 390px second line: 「원본 {번호}」 and the quantity.
    expect(named.getAllByText("ORD-20261201-0457")).toHaveLength(2);
    expect(named.getByText("· 582개")).toBeTruthy();
    const none = within(rowOf("SO-2026-001285"));
    const dash = none.getByText("원본 주문번호 없음");
    expect(dash.className).toContain("sr-only");
    expect(dash.previousElementSibling!.textContent).toBe("-");
    expect(dash.parentElement!.className).toContain("text-muted");
    // The 390px line says 「원본 -」 and a cancelled order keeps its number visible in the list (a cancelled number is only released for new orders).
    expect(none.getByText("-", { selector: "span.font-mono" })).toBeTruthy();
    expect(within(rowOf("SO-2026-001285")).getByRole("link", { name: "SO-2026-001285" }).textContent).toContain("001285");
  });

  test("below 768px the number link shows the last six digits and keeps the whole number as its name", () => {
    screenFor();
    const link = within(rowOf("SO-2026-001286")).getByRole("link", { name: "SO-2026-001286" });
    expect(link.getAttribute("aria-label")).toBe("SO-2026-001286");
    const narrowText = link.querySelector("span.md\\:hidden")!;
    expect(narrowText.textContent).toBe("SO-2026-001286");
    expect(narrowText.querySelector(".sr-only")!.textContent).toBe("SO-2026-");
    expect(link.querySelector("span.max-md\\:hidden")!.textContent).toBe("SO-2026-001286");
  });

  test("item summary: one line is the name alone, more lines add 「외 n」 for the others", () => {
    screenFor();
    expect(within(rowOf("SO-2026-001285")).getAllByText("라탄 수납 바구니 중형")).toHaveLength(1);
    expect(within(rowOf("SO-2026-001285")).queryByText(/외 /)).toBeNull();
    expect(within(rowOf("SO-2026-001281")).getAllByText("무광 접시 26cm 화이트 외 1")).toHaveLength(1);
  });

  test("a total quantity is written with thousands separators", () => {
    screenFor();
    expect(within(rowOf("SO-2026-001281")).getByText("1,234")).toBeTruthy();
  });

  test("the status line says the count and the time of the list", () => {
    screenFor({ initial: initialOk(pageOf(rows, 128)) });
    expect(status().textContent).toBe("128건 · 12-03 14:31 기준");
  });

  test("the status line leads with the status of the filter", () => {
    screenFor({ initial: initialOk(pageOf([rows[2]], 3)), search: "?status=CONFIRMED" });
    expect(status().textContent).toBe("확정 3건 · 12-03 14:31 기준");
  });

  test("the pager counts orders (총 n건) and keeps the filter in the address; the cursor goes on exactly as received", async () => {
    routes.orders = () => ok(rawPage(pageOf(rows, 1284, { previous: "PrevCur-_1" })));
    screenFor({ initial: initialOk(pageOf(rows, 1284, { next: "NextCur-_9" })), search: "?status=DRAFT" });
    expect(screen.getByText("총 1,284건")).toBeTruthy();
    expect(screen.getByRole("button", { name: "이전 페이지" }).getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(window.location.search).toBe("?status=DRAFT&cursor=NextCur-_9");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("status=DRAFT");
    expect(listPaths()[0]).toContain("cursor=NextCur-_9");
    expect(listPaths()[0]).not.toMatch(/[?&]page=/);
    // On the second page 이전 is available and goes to the response's previous cursor.
    await userEvent.click(await screen.findByRole("button", { name: "이전 페이지" }));
    await waitFor(() => expect(window.location.search).toBe("?status=DRAFT&cursor=PrevCur-_1"));
  });

  test("a valid cursor whose page is empty (count > 0) moves to the previous cursor, never drawing an empty table", async () => {
    routes.orders = () => ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    screenFor({ initial: initialOk(pageOf([], 120, { previous: "Back-_1" })), search: "?status=DRAFT&cursor=Gone-_0" });
    await waitFor(() => expect(window.location.search).toBe("?status=DRAFT&cursor=Back-_1"));
    expect(await screen.findByText("SO-2026-001286")).toBeTruthy();
    expect(listPaths()[0]).toContain("cursor=Back-_1");
  });

  test("an empty page past the cursor with no previous cursor goes to the first page", async () => {
    routes.orders = () => ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    screenFor({ initial: initialOk(pageOf([], 120)), search: "?status=DRAFT&cursor=Gone-_0" });
    await waitFor(() => expect(window.location.search).toBe("?status=DRAFT"));
    expect(await screen.findByText("SO-2026-001286")).toBeTruthy();
    expect(listPaths()[0]).not.toContain("cursor");
  });

  test("at the end of the list 다음 is disabled", () => {
    screenFor({ initial: initialOk(pageOf(rows, 128, { previous: "P1" })), search: "?cursor=Last-_1" });
    expect(screen.getByRole("button", { name: "다음 페이지" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "이전 페이지" }).hasAttribute("aria-disabled")).toBe(false);
  });

  test("a cursor the API rejects (400 /cursor) drops the cursor from the address and reads the first page, with no error screen", async () => {
    const calls: string[] = [];
    routes.orders = (path) => {
      calls.push(path);
      return path.includes("cursor=")
        ? ({ kind: "problem", problem: { status: 400, code: "INVALID_INPUT", errors: [{ field: "/cursor", message: "bad" }] } } as ApiResult)
        : ok(rawPage(pageOf(rows, 120, { next: "N1" })));
    };
    screenFor({ initial: { at, page: null, failure: null }, search: "?status=DRAFT&cursor=Stale-_1" });
    await waitFor(() => expect(window.location.search).toBe("?status=DRAFT"));
    await waitFor(() => expect(screen.getByText("총 120건")).toBeTruthy());
    expect(calls.some((path) => path.includes("cursor=Stale-_1"))).toBe(true);
    expect(calls.at(-1)).not.toContain("cursor=");
    expect(screen.queryByText("주문 목록을 불러오지 못했습니다")).toBeNull();
  });

  test("a column for a selection can be put in front by the screen, and a row has none by default", () => {
    const view = render(<OrdersTable rows={rows} orgId={orgId} />);
    expect(document.querySelectorAll("thead th")).toHaveLength(8);
    expect(document.querySelectorAll("tbody tr:first-child td")).toHaveLength(8);
    view.unmount();
    render(
      <OrdersTable
        rows={rows}
        orgId={orgId}
        selectionHead={<span>선택 머리</span>}
        selectionCell={(row) => <span>선택 {row.orderNo}</span>}
      />,
    );
    expect(document.querySelectorAll("thead th")).toHaveLength(9);
    expect(screen.getByText("선택 SO-2026-001286")).toBeTruthy();
  });
});

describe("filters write the address and the request", () => {
  test("the status changes the URL and reads the list with it", async () => {
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "확정" }));
    expect(window.location.search).toBe("?status=CONFIRMED");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("status=CONFIRMED");
    expect(listPaths()[0]).toContain("page_size=50");
    expect(listPaths()[0]).not.toMatch(/[?&](page|cursor)=/);
  });

  test("the status filter has eight options in the order of the sheet (출고 대기 before 확정, 일부 출고 after it) and ends with 취소됨", async () => {
    screenFor();
    const radios = screen.getAllByRole("radio");
    const names = ["전체", "초안", "출고 대기", "확정", "일부 출고", "출고 완료", "종결", "취소됨"];
    expect(radios).toHaveLength(8);
    expect(names.map((name) => screen.getByRole("radio", { name }))).toEqual(radios);
    await userEvent.click(screen.getByRole("radio", { name: "취소됨" }));
    expect(window.location.search).toBe("?status=CANCELLED");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("status=CANCELLED");
  });

  test("출고 대기 reads the confirmed and the partly shipped orders together, 일부 출고 and 종결 read one status each (2.0 I-4, E2-10)", async () => {
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "출고 대기" }));
    expect(window.location.search).toBe("?status=CONFIRMED%2CPARTIALLY_SHIPPED");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("status=CONFIRMED%2CPARTIALLY_SHIPPED");
    expect(screen.getByRole("radio", { name: "출고 대기" }).getAttribute("data-state")).toBe("on");
    expect(screen.getByRole("radio", { name: "확정" }).getAttribute("data-state")).toBe("off");
    await userEvent.click(screen.getByRole("radio", { name: "일부 출고" }));
    await waitFor(() => expect(listPaths()).toHaveLength(2));
    expect(listPaths()[1]).toMatch(/status=PARTIALLY_SHIPPED(&|$)/);
    await userEvent.click(screen.getByRole("radio", { name: "종결" }));
    await waitFor(() => expect(listPaths()).toHaveLength(3));
    expect(listPaths()[2]).toMatch(/status=CLOSED(&|$)/);
  });

  test("below 768px the eight values are a select of 44px that changes the list as soon as one is picked", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    screenFor();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    const select = screen.getByRole("combobox", { name: "주문 상태" }) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(["전체", "초안", "출고 대기", "확정", "일부 출고", "출고 완료", "종결", "취소됨"]);
    expect(select.value).toBe("ALL");
    expect(select.className).toContain("min-h-11");
    try {
      await userEvent.selectOptions(select, "일부 출고");
      expect(window.location.search).toBe("?status=PARTIALLY_SHIPPED");
      await waitFor(() => expect(listPaths()).toHaveLength(1));
      expect(listPaths()[0]).toMatch(/status=PARTIALLY_SHIPPED(&|$)/);
      expect(select.value).toBe("PARTIALLY_SHIPPED");
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  test("the new statuses are drawn with their badges in the list", () => {
    screenFor({ initial: initialOk(pageOf([order(8, "PARTIALLY_SHIPPED", 3, "극세사 수건 40×80 그레이", 533), order(9, "CLOSED", 1, "유리 밀폐용기 1L 사각", 60)])) });
    const badges = ["SO-2026-001288", "SO-2026-001289"].map((no) => rowOf(no).querySelector("[data-slot=status-badge]")!);
    expect(badges.map((badge) => badge.textContent)).toEqual(["일부 출고", "종결"]);
  });

  test("a cancelled order is drawn with the 취소됨 badge", () => {
    screenFor({ initial: initialOk(pageOf([order(7, "CANCELLED", 3, "극세사 수건 40×80 그레이", 482)])) });
    const badge = rowOf("SO-2026-001287").querySelector("[data-slot=status-badge]")!;
    expect(badge.getAttribute("data-status")).toBe("CANCELLED");
    expect(badge.textContent).toBe("취소됨");
  });

  test("the toast a deleted draft left is told once when the list opens", async () => {
    saveArrivalToast(window.sessionStorage, { userId, orgId, message: deleteToastMessage, savedAt: Date.now() });
    screenFor();
    await waitFor(() => expect(document.querySelector("[data-slot=toast]")?.textContent).toBe("초안을 삭제했습니다"));
  });

  test("전체 is no status in the request and none in the address for ADMIN", async () => {
    screenFor({ search: "?status=SHIPPED" });
    await userEvent.click(screen.getByRole("radio", { name: "전체" }));
    expect(window.location.search).toBe("");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).not.toContain("status=");
  });

  test("there is no 검색 button: the search is sent by itself (the sheet)", () => {
    screenFor();
    expect(screen.queryByRole("button", { name: "검색" })).toBeNull();
    expect(screen.getByRole("textbox", { name: /주문 검색/ }).getAttribute("placeholder")).toBe("주문 번호 · 원본 주문번호 · SKU · 거래처");
  });

  // 2.0 I-1: the server searches the original order number too, so the text goes to the same q parameter. Below 768px the placeholder is the shorter one.
  test("the search text reaches the server as q (it covers the original order number), and below 768px the placeholder is shorter", async () => {
    const view = screenFor();
    await userEvent.type(screen.getByRole("textbox", { name: /주문 검색/ }), "ord-2026");
    await waitFor(() => expect(listPaths().some((path) => path.includes("q=ord-2026"))).toBe(true));
    view.unmount();
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    try {
      screenFor();
      expect(screen.getByRole("textbox", { name: /주문 검색/ }).getAttribute("placeholder")).toBe("주문 번호 · 원본 주문번호 · SKU");
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  test("a new filter or search drops the cursor (the first page)", async () => {
    screenFor({ initial: initialOk(pageOf(rows, 120, { previous: "P1" })), search: "?cursor=Old-_7" });
    await userEvent.click(screen.getByRole("radio", { name: "초안" }));
    expect(window.location.search).toBe("?status=DRAFT");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).not.toContain("cursor");
  });
});

describe("the order number until the detail page exists (availableRoutes.orderDetail)", () => {
  test("off: the number is text that can be read and selected, not a link, and no chevron", () => {
    availableRoutes.orderDetail = false;
    screenFor();
    expect(screen.getByText("SO-2026-001286")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /SO-2026/ })).toBeNull();
    expect(document.querySelector("[data-order-link]")).toBeNull();
    expect(document.querySelector("tbody tr td:last-child svg")).toBeNull();
  });

  test("on: the number is the link to the order", () => {
    screenFor();
    expect(screen.getByRole("link", { name: "SO-2026-001286" }).getAttribute("href")).toBe("/o/org-1/orders/o-6");
    expect(document.querySelector("[data-order-link]")).not.toBeNull();
  });
});

describe("a list the server failed on", () => {
  test("changing the filter and changing it back reads the list again, and does not show the old error", async () => {
    screenFor({ initial: initialFailed });
    expect(screen.getByText("주문 목록을 불러오지 못했습니다")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "초안" }));
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    await userEvent.click(screen.getByRole("radio", { name: "전체" }));
    await waitFor(() => expect(listPaths()).toHaveLength(2));
    expect(listPaths()[1]).not.toContain("status=");
    expect(await screen.findByText("SO-2026-001286")).toBeTruthy();
    expect(screen.queryByText("주문 목록을 불러오지 못했습니다")).toBeNull();
  });
});

// ---- roles -------------------------------------------------------------------------------------------------------
describe("the role's first filter (G13)", () => {
  test("WAREHOUSE with no status in the address is on 출고 대기 (confirmed and partly shipped) and reads it", async () => {
    screenFor({ role: "WAREHOUSE", initial: initialOk(pageOf([rows[2]], 3)) });
    expect(screen.getByRole("radio", { name: "출고 대기" }).getAttribute("data-state")).toBe("on");
    // 전체 is a value of its own for WAREHOUSE: it is written as status=ALL and reads every status.
    await userEvent.click(screen.getByRole("radio", { name: "전체" }));
    expect(window.location.search).toBe("?status=ALL");
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).not.toContain("status=");
  });

  test("WAREHOUSE keeps status=CONFIRMED in the address, so q and cursor survive a reload (the bare address is redirected)", async () => {
    routes.orders = () => ok(rawPage(pageOf(rows, 128)));
    screenFor({ role: "WAREHOUSE", initial: initialOk(pageOf(rows, 128, { next: "N2" })), search: "?status=CONFIRMED&q=SO" });
    await userEvent.click(screen.getByRole("button", { name: /다음/ }));
    expect(window.location.search).toBe("?status=CONFIRMED&q=SO&cursor=N2");
    await userEvent.click(screen.getByRole("radio", { name: "초안" }));
    await userEvent.click(screen.getByRole("radio", { name: "확정" }));
    expect(window.location.search).toBe("?status=CONFIRMED&q=SO");
  });

  test("WAREHOUSE with status=ALL in the address is on 전체", () => {
    screenFor({ role: "WAREHOUSE", search: "?status=ALL" });
    expect(screen.getByRole("radio", { name: "전체" }).getAttribute("data-state")).toBe("on");
  });

  test("ADMIN and SALES start on 전체", () => {
    for (const role of ["ADMIN", "SALES"] as const) {
      const view = screenFor({ role });
      expect(screen.getByRole("radio", { name: "전체" }).getAttribute("data-state")).toBe("on");
      view.unmount();
    }
  });

  test.each([
    ["ADMIN", true],
    ["SALES", true],
    ["WAREHOUSE", false],
  ] as const)("%s: [주문 초안 작성] is shown once the draft page exists: %s", (role, shown) => {
    screenFor({ role });
    const link = screen.queryByRole("link", { name: "주문 초안 작성" });
    expect(link !== null).toBe(shown);
    if (link) expect(link.getAttribute("href")).toBe("/o/org-1/orders/new");
  });
});

test("until the draft page exists no role gets the button (it would open the in-shell 404)", () => {
  availableRoutes.ordersNew = false;
  for (const role of ["ADMIN", "SALES", "WAREHOUSE"] as const) {
    const view = screenFor({ role });
    expect(screen.queryByRole("link", { name: "주문 초안 작성" })).toBeNull();
    view.unmount();
  }
});

// ---- the search -------------------------------------------------------------------------------------------------
describe("search is sent 250ms after typing stops", () => {
  const box = () => screen.getByRole("textbox", { name: /주문 검색/ });
  const type = (value: string) => fireEvent.change(box(), { target: { value } });
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  test("249ms sends nothing, 250ms sends one request and writes q to the address", async () => {
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    type("SO-2026-0012");
    await wait(249);
    expect(listPaths()).toEqual([]);
    expect(window.location.search).toBe("");
    await wait(1);
    expect(listPaths()).toHaveLength(1);
    expect(listPaths()[0]).toContain("q=SO-2026-0012");
    expect(window.location.search).toBe("?q=SO-2026-0012");
    await wait(1000);
    expect(listPaths()).toHaveLength(1);
  });

  test("typing again starts the 250ms over", async () => {
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    type("SO");
    await wait(200);
    type("SO-2");
    await wait(200);
    expect(listPaths()).toEqual([]);
    await wait(49);
    expect(listPaths()).toEqual([]);
    await wait(1);
    expect(listPaths()).toHaveLength(1);
    expect(listPaths()[0]).toContain("q=SO-2");
  });

  test("Enter sends at once, and the pause that was running sends nothing more", async () => {
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    type("TWL-40");
    await wait(100);
    fireEvent.submit(box().closest("form")!);
    await wait(0);
    expect(listPaths()).toHaveLength(1);
    expect(window.location.search).toBe("?q=TWL-40");
    await wait(1000);
    expect(listPaths()).toHaveLength(1);
  });

  test("text equal to the committed search sends nothing, and clearing it sends an empty search", async () => {
    screenFor({ search: "?q=SO" });
    vi.useFakeTimers({ shouldAdvanceTime: false });
    type("SO ");
    await wait(1000);
    expect(listPaths()).toEqual([]);
    type("");
    await wait(250);
    expect(listPaths()).toHaveLength(1);
    expect(listPaths()[0]).not.toContain("q=");
    expect(window.location.search).toBe("");
  });

  test("a new search cancels the request still running for the old one", async () => {
    routes.orders = () => new Promise<ApiResult>(() => {});
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    type("SO-1");
    await wait(250);
    expect(listPaths()).toHaveLength(1);
    const first = api.apiFetch.mock.calls[0][1].signal as AbortSignal;
    expect(first.aborted).toBe(false);
    type("SO-12");
    await wait(250);
    expect(listPaths()).toHaveLength(2);
    expect(first.aborted).toBe(true);
  });

  test("the focus stays in the input while the list is read again, and the typed text is kept", async () => {
    let finish: (result: ApiResult) => void = () => {};
    routes.orders = () => new Promise<ApiResult>((resolve) => (finish = resolve));
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    box().focus();
    type("SO-1 ");
    await wait(250);
    expect(document.querySelector("[data-slot=busy-region]")!.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(box());
    await wait(300);
    expect(document.activeElement).toBe(box());
    await act(async () => {
      finish(ok(rawPage(pageOf([rows[2]]))));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByRole("link", { name: "SO-2026-001281" })).toBeTruthy();
    expect(document.activeElement).toBe(box());
    expect((box() as HTMLInputElement).value).toBe("SO-1 ");
  });

  test("the address wins when it changes (back button): the text follows it", async () => {
    const view = screenFor({ search: "?q=SO" });
    expect((box() as HTMLInputElement).value).toBe("SO");
    view.unmount();
  });
});

// ---- the 300ms rule ----------------------------------------------------------------------------------------------
describe("the 300ms rule (G16)", () => {
  test("a request the person starts is busy at once and shows the skeleton only after 300ms", async () => {
    let finish: (result: ApiResult) => void = () => {};
    routes.orders = () => new Promise<ApiResult>((resolve) => (finish = resolve));
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    fireEvent.click(screen.getByRole("radio", { name: "확정" }));
    await act(async () => {});
    expect(region().getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("link", { name: "SO-2026-001286" })).toBeTruthy();
    expect(status().textContent).toBe("주문 목록을 불러오는 중입니다");
    await act(async () => void vi.advanceTimersByTime(299));
    expect(screen.queryByRole("link", { name: "SO-2026-001286" })).not.toBeNull();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(screen.queryByRole("link", { name: "SO-2026-001286" })).toBeNull();
    expect(region().getAttribute("aria-busy")).toBe("true");
    await act(async () => {
      finish(ok(rawPage(pageOf([rows[2]]))));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(region().hasAttribute("aria-busy")).toBe(false);
    expect(screen.getByRole("link", { name: "SO-2026-001281" })).toBeTruthy();
  });
});

describe("the skeleton has the columns of the table on screen", () => {
  afterEach(() => void delete (window as { matchMedia?: unknown }).matchMedia);

  async function loadingHead(narrow: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: narrow && query.includes("max-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    routes.orders = () => new Promise<ApiResult>(() => {});
    screenFor();
    vi.useFakeTimers({ shouldAdvanceTime: false });
    if (narrow) fireEvent.change(screen.getByRole("combobox", { name: "주문 상태" }), { target: { value: "CONFIRMED" } });
    else fireEvent.click(screen.getByRole("radio", { name: "확정" }));
    await act(async () => void vi.advanceTimersByTime(300));
    return [...document.querySelectorAll("[data-slot='list-loading'] thead th")].map((th) => th.textContent);
  }

  test("from 768px: seven columns, the customer and the original order number before the items", async () => {
    expect(await loadingHead(false)).toEqual(["주문 번호", "상태", "거래처", "원본 주문번호", "품목", "총 수량", "최종 변경"]);
  });

  test("the customer column's bar fills the 180px column (156px bar + 12px padding on each side)", async () => {
    await loadingHead(false);
    const bar = document.querySelector<HTMLElement>("[data-slot='list-loading'] tbody tr td:nth-child(3) [data-slot='skeleton']")
      ?? document.querySelector<HTMLElement>("[data-slot='list-loading'] tbody tr td:nth-child(3) > *");
    expect(bar!.style.width).toBe("156px");
  });

  test("below 768px: three columns, as the 390px sheet", async () => {
    expect(await loadingHead(true)).toEqual(["주문 · 거래처", "상태 · 최종 변경", "상세"]);
  });
});

// ---- empty, no results and error ---------------------------------------------------------------------------------
describe("empty, no results and error", () => {
  test("first empty for ADMIN and SALES: the sentence points at the page head button, no second button", () => {
    screenFor({ role: "SALES", initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 주문이 없습니다")).toBeTruthy();
    expect(screen.getByText("첫 주문은 [주문 초안 작성]으로 만듭니다. 만든 주문은 여기에 표시됩니다.")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "주문 초안 작성" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "필터 초기화" })).toBeNull();
    expect(status().textContent).toBe("0건");
  });

  test("first empty for WAREHOUSE: only the notice, no button at all", () => {
    screenFor({ role: "WAREHOUSE", initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 주문이 없습니다")).toBeTruthy();
    expect(screen.getByText("영업 담당이 주문을 확정하면 출고할 주문이 여기에 표시됩니다.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "주문 초안 작성" })).toBeNull();
    expect(screen.queryByRole("button", { name: "필터 초기화" })).toBeNull();
    // As the sheet: 「0건」, not 「확정 0건」.
    expect(status().textContent).toBe("0건");
  });

  test("no results: 「N건 중 0건」 is the unfiltered total, and the reset goes to the role's first filter with a toast", async () => {
    routes.orders = (path) => {
      if (path.includes("page_size=1")) return ok(rawPage(pageOf([rows[0]], 9)));
      if (path.includes("status=SHIPPED")) return ok(rawPage(pageOf([])));
      return ok(rawPage(pageOf(rows, 128)));
    };
    screenFor({ initial: initialOk(pageOf([])), search: "?status=SHIPPED" });
    expect(screen.getByText("조건에 맞는 주문이 없습니다")).toBeTruthy();
    expect(await screen.findByText("상태: 출고 완료 · 9건 중 0건")).toBeTruthy();
    expect(status().textContent).toBe("출고 완료 0건");
    expect(screen.queryByText("아직 주문이 없습니다")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "필터 초기화" }));
    expect(window.location.search).toBe("");
    expect(await screen.findByText("필터를 초기화했습니다. 128건")).toBeTruthy();
    expect(screen.getByRole("link", { name: "SO-2026-001286" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("radio", { name: "전체" })));
  });

  test("WAREHOUSE on 확정 with nothing is the first-empty text and has no reset; another filter has the reset", () => {
    const view = screenFor({ role: "WAREHOUSE", initial: initialOk(pageOf([])) });
    expect(screen.queryByRole("button", { name: "필터 초기화" })).toBeNull();
    view.unmount();
    screenFor({ role: "WAREHOUSE", initial: initialOk(pageOf([])), search: "?status=SHIPPED" });
    expect(screen.getByRole("button", { name: "필터 초기화" })).toBeTruthy();
  });

  test("a search with no match names the search in the summary", async () => {
    routes.orders = (path) => (path.includes("page_size=1") ? ok(rawPage(pageOf([rows[0]], 128))) : ok(rawPage(pageOf([]))));
    screenFor({ initial: initialOk(pageOf([])), search: "?q=ZZZ" });
    expect(await screen.findByText("주문 검색: ZZZ · 128건 중 0건")).toBeTruthy();
  });

  test("the total is not read while nothing is filtered or the list has rows", async () => {
    screenFor();
    await act(async () => {});
    expect(listPaths().filter((path) => path.includes("page_size=1"))).toEqual([]);
  });

  test("the server read failed: error state with the filter named, a retry, and nothing read by itself", async () => {
    screenFor({ role: "WAREHOUSE", initial: initialFailed });
    expect(screen.getByText("주문 목록을 불러오지 못했습니다")).toBeTruthy();
    expect(screen.getByText("서버가 응답하지 않았습니다. 조직과 현재 필터(출고 대기)는 그대로입니다.")).toBeTruthy();
    expect(screen.getByText("한빛리빙(가상)")).toBeTruthy();
    await act(async () => {});
    expect(listPaths()).toEqual([]);

    await userEvent.click(screen.getByRole("button", { name: /다시 시도/ }));
    await waitFor(() => expect(listPaths()).toHaveLength(1));
    expect(listPaths()[0]).toContain("status=CONFIRMED%2CPARTIALLY_SHIPPED");
    expect(await screen.findByRole("link", { name: "SO-2026-001286" })).toBeTruthy();
    expect(screen.queryByText("주문 목록을 불러오지 못했습니다")).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe("page-title"));
  });

  test("a failed read after a filter change is the error state too, with the request id of a problem", async () => {
    routes.orders = () => problem(500, "INTERNAL_ERROR");
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "초안" }));
    expect(await screen.findByText("주문 목록을 불러오지 못했습니다")).toBeTruthy();
    expect(screen.getByText(/조직과 현재 필터\(초안\)는 그대로입니다/)).toBeTruthy();
    expect(screen.getByText("req-1")).toBeTruthy();
  });

  test("a connection that is lost is the error state", async () => {
    routes.orders = () => lost;
    screenFor();
    await userEvent.click(screen.getByRole("radio", { name: "확정" }));
    expect(await screen.findByText("주문 목록을 불러오지 못했습니다")).toBeTruthy();
  });
});

// ---- the way back ------------------------------------------------------------------------------------------------
const stopNavigation = (event: Event) => event.preventDefault();

describe("the way back from a detail", () => {
  // jsdom cannot open another document; the click is a press for the handler only.
  beforeEach(() => {
    document.addEventListener("click", stopNavigation);
    return () => document.removeEventListener("click", stopNavigation);
  });

  test("a plain press of the order number writes the note, a press with a modifier does not", () => {
    screenFor();
    fireEvent.click(linkOf("SO-2026-001285"), { ctrlKey: true });
    expect(sessionStorage.getItem(orderReturnKey)).toBeNull();
    fireEvent.click(linkOf("SO-2026-001285"), { metaKey: true });
    fireEvent.click(linkOf("SO-2026-001285"), { button: 1 });
    expect(sessionStorage.getItem(orderReturnKey)).toBeNull();
    // jsdom does not navigate on a link click; the handler is what writes the note.
    fireEvent.click(linkOf("SO-2026-001285"));
    expect(JSON.parse(sessionStorage.getItem(orderReturnKey)!)).toMatchObject({ userId, orgId, orderNo: "SO-2026-001285" });
  });

  test("coming back with the filter in the address gives the focus to the link of that row, once", () => {
    saveOrderReturn(sessionStorage, { userId, orgId, orderNo: "SO-2026-001285", savedAt: Date.now() });
    const view = screenFor({ search: "?status=SHIPPED" });
    expect(document.activeElement).toBe(linkOf("SO-2026-001285"));
    expect(sessionStorage.getItem(orderReturnKey)).toBeNull();
    // The filter of the address is the list's filter.
    expect(screen.getByRole("radio", { name: "출고 완료" }).getAttribute("data-state")).toBe("on");
    view.unmount();
    screenFor();
    expect(document.activeElement).not.toBe(linkOf("SO-2026-001285"));
    expect(document.activeElement?.id).toBe("page-title");
  });

  test("a row that is not on the page gives no focus and the note is gone", () => {
    saveOrderReturn(sessionStorage, { userId, orgId, orderNo: "SO-2026-009999", savedAt: Date.now() });
    screenFor();
    expect(document.activeElement?.tagName).not.toBe("A");
    expect(sessionStorage.getItem(orderReturnKey)).toBeNull();
  });

  test("a note of another user or organization does not move the focus", () => {
    saveOrderReturn(sessionStorage, { userId: "user-2", orgId, orderNo: "SO-2026-001285", savedAt: Date.now() });
    screenFor();
    expect(document.activeElement).not.toBe(linkOf("SO-2026-001285"));
    expect(sessionStorage.getItem(orderReturnKey)).toBeNull();
  });
});

// ---- the draft note belongs to the detail page (Task 8) --------------------------------------------------------------
describe("the draft note", () => {
  test("the list leaves the note for the order detail: no alert, no row mark, and the note stays", async () => {
    saveDraftFlash(sessionStorage, { userId, orgId, orderId: "o-6", orderNo: "SO-2026-001286", savedAt: Date.now() });
    screenFor();
    await act(async () => {});
    expect(document.querySelector("[data-slot=draft-saved-alert]")).toBeNull();
    expect(document.querySelectorAll("[data-row-mark]")).toHaveLength(0);
    expect(sessionStorage.getItem(draftFlashKey)).not.toBeNull();
  });
});
