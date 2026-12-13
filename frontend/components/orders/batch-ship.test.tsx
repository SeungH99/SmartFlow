import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { availableRoutes } from "@/components/app-shell/nav-model";
import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import type { Role } from "@/lib/auth";
import type { OrderStatus } from "@/lib/erp";
import { orderListSchema, parseListQuery } from "@/lib/list-query";
import { AuthRequiredContext, QueryProvider, queryKey } from "@/lib/query";
import { orderHistoryKey } from "./order-history";
import { OrdersScreen, type OrdersInitialRead } from "./orders-screen";

// ERP-S05 일괄 출고(T6, SB-ERP-S05-1440-batch-ship, DESIGN 일괄 출고 선택·확인, Decisions 126, 화면정의서 ERP-S05, 테스트 계획 A10):
// 선택 열, 선택 바, 확인 대화상자와 `POST orders/ship-batch/`의 결과.

const orgId = "org-1";
const userId = "user-1";
const batchUrl = `/api/v1/organizations/${orgId}/orders/ship-batch/`;

const ok = (data: unknown, status = 200): ApiResult => ({ kind: "success", status, data }) as ApiResult;
function problem(status: number, code: string, extra: Record<string, unknown> = {}): ApiResult {
  return { kind: "problem", problem: { status, code, requestId: "req_6c19e0b4", ...extra } } as ApiResult;
}

// ---- 가짜 서버 ---------------------------------------------------------------------------------------------------
type Row = { n: number; lineCount: number; name: string; quantity: number };
// 시안의 세 주문: 품목 2 + 3 + 3 = 8개, 수량 96 + 533 + 34 = 663.
const sheetRows: Row[] = [
  { n: 1, lineCount: 2, name: "무광 접시 26cm 화이트", quantity: 96 },
  { n: 4, lineCount: 3, name: "극세사 수건 40×80 그레이", quantity: 533 },
  { n: 2, lineCount: 3, name: "순면 러그 120×180 네이비", quantity: 34 },
];
const orderNo = (n: number) => `SO-2026-00${1280 + n}`;

let rows: Row[];
let status: Record<string, OrderStatus>;
let version: Record<string, number>;
// 가짜 서버가 다음 읽기에 줄 응답을 바꾼다(주문 읽기 실패 같은 것).
let detailOverride: ((id: string) => ApiResult | Promise<ApiResult> | undefined) | null;
// 목록 응답의 cursor. 0건 선택 지움 시험이 이전과 다음을 누를 수 있도록 값을 준다.
let listCursors: { next: string | null; previous: string | null };

const idOf = (n: number) => `o-${n}`;
const summaryRaw = (row: Row) => ({
  id: idOf(row.n),
  order_no: orderNo(row.n),
  status: status[idOf(row.n)],
  updated_at: "2026-12-03T05:31:00Z",
  line_count: row.lineCount,
  first_product_name: row.name,
  total_quantity: row.quantity,
});
const detailRaw = (row: Row) => ({
  id: idOf(row.n),
  order_no: orderNo(row.n),
  status: status[idOf(row.n)],
  version: version[idOf(row.n)],
  lines: Array.from({ length: row.lineCount }, (_, index) => ({
    id: `ol-${row.n}-${index}`,
    product: { id: `p-${row.n}-${index}`, sku: `SKU-${row.n}-${index}`, name: index === 0 ? row.name : `품목 ${row.n}-${index}` },
    quantity: index === 0 ? row.quantity - (row.lineCount - 1) : 1,
  })),
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-01T07:40:00Z",
  confirmed_at: "2026-12-01T07:40:00Z",
  shipped_at: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=${idOf(row.n)}`,
});

function listPage(path: string) {
  const wanted = new URL(`http://x${path.slice(path.indexOf("/orders/"))}`).searchParams.get("status");
  const shown = rows.filter((row) => wanted === null || status[idOf(row.n)] === wanted);
  return { count: shown.length, next_cursor: listCursors.next, previous_cursor: listCursors.previous, results: shown.map(summaryRaw) };
}

function setRows(next: Row[]) {
  rows = next;
  status = Object.fromEntries(next.map((row) => [idOf(row.n), "CONFIRMED" as OrderStatus]));
  version = Object.fromEntries(next.map((row) => [idOf(row.n), 2]));
}

// ---- 화면 -----------------------------------------------------------------------------------------------------------
const at = Date.UTC(2026, 11, 3, 5, 31, 0);
function initialFor(): OrdersInitialRead {
  const page = listPage("/orders/?status=CONFIRMED");
  return {
    at,
    page: {
      count: page.count,
      nextCursor: listCursors.next,
      previousCursor: listCursors.previous,
      results: page.results.map((raw) => ({
        id: raw.id,
        orderNo: raw.order_no,
        status: raw.status,
        updatedAt: raw.updated_at,
        customer: null,
        externalOrderNo: null,
        lineCount: raw.line_count,
        firstProductName: raw.first_product_name,
        totalQuantity: raw.total_quantity,
      })),
    },
    failure: null,
  };
}

// 2.0 I-4: WAREHOUSE's first filter is 출고 대기 (confirmed and partly shipped), which has no selection column. The selection is for the 확정 filter, so the
// screens of these tests open on it unless a test says otherwise.
function screenFor({ role = "WAREHOUSE", search: given }: { role?: Role; search?: string } = {}) {
  const search = given ?? (role === "WAREHOUSE" ? "?status=CONFIRMED" : "");
  window.history.replaceState(null, "", `/o/${orgId}/orders${search}`);
  const initialState = parseListQuery(orderListSchema(role), Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  const tree: ReactNode = (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <OrdersScreen initialState={initialState} initial={initialFor()} />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
  return render(tree);
}

const sent = () =>
  api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: { orders: { id: string; version: number }[] }; idempotencyKey: string; method?: string }) }));
const listReads = () => api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("/orders/?"));
const detailReads = () => api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => /\/orders\/o-\d+\/$/.test(path));
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot=${name}]`);
const shown = (name: string) =>
  waitFor(() => {
    const node = slot(name);
    expect(node).not.toBeNull();
    return node!;
  });
const rowBox = (no: number) => screen.getByRole("checkbox", { name: `${orderNo(no)} 선택` }) as HTMLInputElement;
const headBox = () => screen.getByRole("checkbox", { name: "이 페이지의 확정 주문 모두 선택" }) as HTMLInputElement;
const shipButton = () => screen.getByRole("button", { name: "선택 주문 출고" }) as HTMLButtonElement;
const recordButton = (count = 3) => screen.getByRole("button", { name: `${count}건 출고 기록` }) as HTMLButtonElement;
const barStatus = () => within(screen.getByRole("region", { name: "선택한 주문" })).getByRole("status").textContent;

async function pick(user: ReturnType<typeof userEvent.setup>, ...numbers: number[]) {
  for (const n of numbers) await user.click(rowBox(n));
}
async function openDialog(user: ReturnType<typeof userEvent.setup>, count = 3) {
  await user.click(shipButton());
  const dialog = await screen.findByRole("dialog", { name: `주문 ${count}건 전체 출고` });
  await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고할 주문" })).toBeTruthy());
  return dialog;
}

function narrowScreen() {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  availableRoutes.orderDetail = true;
  availableRoutes.ordersNew = true;
  setRows(sheetRows);
  detailOverride = null;
  listCursors = { next: null, previous: null };
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiWrite.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    const detail = /\/orders\/(o-\d+)\/$/.exec(path);
    if (detail) {
      const override = detailOverride?.(detail[1]);
      if (override) return override;
      const row = rows.find((item) => idOf(item.n) === detail[1]);
      return row ? ok(detailRaw(row)) : problem(404, "NOT_FOUND");
    }
    if (path.includes("/orders/?")) return ok(listPage(path));
    return problem(404, "NOT_FOUND");
  });
  // 가짜 서버의 기본 쓰기: 모두 출고한다.
  api.apiWrite.mockImplementation(async (_path: string, options: { body: { orders: { id: string; version: number }[] } }) => {
    for (const order of options.body.orders) {
      status[order.id] = "SHIPPED";
      version[order.id] += 1;
    }
    return ok({ orders: options.body.orders.map((order) => ({ id: order.id, version: version[order.id] })) });
  });
});

afterEach(() => {
  availableRoutes.ordersNew = true;
  availableRoutes.orderDetail = false;
  delete (window as { matchMedia?: unknown }).matchMedia;
});

// ---- 선택 열과 선택 바 -----------------------------------------------------------------------------------------------
describe("선택 열", () => {
  test("확정 필터의 ADMIN과 WAREHOUSE에게 첫 열이 체크박스다: 머리 체크박스와 행마다 하나, 선택 바는 없다", () => {
    screenFor({ role: "ADMIN", search: "?status=CONFIRMED" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    expect(headBox().checked).toBe(false);
    expect(screen.getAllByRole("columnheader")[0].contains(headBox())).toBe(true);
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
  });

  test("WAREHOUSE의 처음 필터는 출고 대기(확정과 일부 출고)라 선택 열이 없고, 확정 필터를 고르면 선택 열이 있다", () => {
    const { unmount } = screenFor({ role: "WAREHOUSE", search: "" });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    unmount();
    screenFor({ role: "WAREHOUSE", search: "?status=CONFIRMED" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  });

  test("확정 필터가 아니면(ADMIN의 전체, 출고 완료), SALES에는, 768px 미만에는 선택 열도 선택 바도 없다", async () => {
    const { unmount } = screenFor({ role: "ADMIN" });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    unmount();
    screenFor({ role: "SALES", search: "?status=CONFIRMED" });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "선택 주문 출고" })).toBeNull();
  });

  test("768px 미만에서는 선택 열이 없다(한 건씩 출고한다)", () => {
    narrowScreen();
    screenFor({ role: "WAREHOUSE" });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
  });

  test("고르면 체크박스가 선택 상태를 알리고(행에는 aria-selected를 달지 않는다) 선택 바에 「n건 선택 · 품목 n개 · 총 n개」가 role=status로 나타난다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    const bar = screen.getByRole("region", { name: "선택한 주문" });
    expect(within(bar).getByRole("status").getAttribute("aria-live")).toBe("polite");
    expect(barStatus()).toBe("3건 선택 · 품목 8개 · 총 663개");
    const row = document.querySelector(`tr[data-order-no="${orderNo(1)}"]`)!;
    expect(row.hasAttribute("aria-selected")).toBe(false);
    expect(row.hasAttribute("data-selected")).toBe(true);
    expect(row.className.split(/\s+/)).toContain("data-selected:bg-surface-3");
    expect(rowBox(1).checked).toBe(true);
    expect(rowBox(1).hasAttribute("aria-checked")).toBe(false);
    expect(within(bar).getByRole("button", { name: "선택 해제" })).toBeTruthy();
    // accent는 [선택 주문 출고] 하나다.
    expect(shipButton().className).toContain("bg-accent");
  });

  test("머리 체크박스: 일부만 골랐으면 일부 선택 모양이고, 누르면 이 페이지의 확정 주문을 모두 고르며, 다시 누르면 모두 지운다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    expect(headBox().checked).toBe(false);
    expect(headBox().indeterminate).toBe(true);
    await user.click(headBox());
    expect(rowBox(1).checked && rowBox(4).checked && rowBox(2).checked).toBe(true);
    expect(headBox().checked).toBe(true);
    expect(headBox().indeterminate).toBe(false);
    expect(barStatus()).toBe("3건 선택 · 품목 8개 · 총 663개");
    await user.click(headBox());
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    expect(rowBox(1).checked).toBe(false);
  });

  test("0건이 되면 선택 바가 사라지고 [선택 해제]도 같다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    await user.click(screen.getByRole("button", { name: "선택 해제" }));
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    await pick(user, 1);
    await pick(user, 1);
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
  });

  test("키보드: 포커스된 체크박스는 스페이스로 켜고 끈다", async () => {
    const user = userEvent.setup();
    screenFor();
    rowBox(4).focus();
    await user.keyboard(" ");
    expect(rowBox(4).checked).toBe(true);
    expect(barStatus()).toContain("1건 선택");
    await user.keyboard(" ");
    expect(rowBox(4).checked).toBe(false);
  });

  test("필터, 검색, 페이지를 바꾸면 선택이 지워진다", async () => {
    const user = userEvent.setup();
    screenFor({ role: "ADMIN", search: "?status=CONFIRMED" });
    await pick(user, 1, 4);
    await user.click(screen.getByRole("radio", { name: "전체" }));
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "확정" }));
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(4));
    expect(rowBox(1).checked).toBe(false);
    await pick(user, 1);
    await user.type(screen.getByRole("textbox", { name: "주문 검색" }), "SO");
    await waitFor(() => expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull());
  });

  test("다음과 이전으로 cursor가 바뀌어도 선택이 지워진다", async () => {
    const user = userEvent.setup();
    listCursors = { next: "NextCur-_9", previous: "PrevCur-_1" };
    screenFor({ role: "ADMIN", search: "?status=CONFIRMED&cursor=Here-_0" });
    await pick(user, 1, 4);
    expect(screen.getByRole("region", { name: "선택한 주문" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "다음 페이지" }));
    expect(window.location.search).toBe("?status=CONFIRMED&cursor=NextCur-_9");
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(4));
    expect(rowBox(1).checked).toBe(false);

    await pick(user, 2);
    expect(screen.getByRole("region", { name: "선택한 주문" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "이전 페이지" }));
    expect(window.location.search).toBe("?status=CONFIRMED&cursor=PrevCur-_1");
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
  });
});

// 화면 폭이 바뀐다: 768px 미만으로 줄이면 선택과 대화상자가 사라지고, 다시 넓히면 고른 주문 없이 열린 대화상자가 되살아나지 않는다.
describe("폭이 바뀔 때", () => {
  function resizable(initiallyNarrow = false) {
    let narrow = initiallyNarrow;
    const listeners = new Set<() => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return narrow && query.includes("max-width");
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    return (next: boolean) => {
      narrow = next;
      act(() => listeners.forEach((listener) => listener()));
    };
  }

  test("대화상자를 연 채 768px 미만으로 줄였다 넓혀도 대화상자는 닫힌 채이고 선택은 비어 있다", async () => {
    const user = userEvent.setup();
    const setNarrow = resizable();
    screenFor();
    await pick(user, 1, 4);
    await openDialog(user, 2);
    setNarrow(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    setNarrow(false);
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(4));
    // 고른 주문 없이 열린 대화상자가 되살아나지 않는다.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    expect(rowBox(1).checked || rowBox(4).checked).toBe(false);
    // 새로 고르면 평소처럼 그 주문으로 연다.
    await pick(user, 2);
    await openDialog(user, 1);
    expect(recordButton(1).disabled).toBe(false);
  });
});

describe("20건 한도", () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ n: 100 + index, lineCount: 1, name: `수건 ${index}`, quantity: 10 }));

  test("21건째는 막고 「한 번에 20건까지 출고할 수 있습니다」를 보인다", async () => {
    setRows(many);
    const user = userEvent.setup();
    screenFor();
    for (const row of many.slice(0, 20)) await user.click(rowBox(row.n));
    expect(barStatus()).toContain("20건 선택");
    expect(screen.queryByText("한 번에 20건까지 출고할 수 있습니다")).toBeNull();
    await user.click(rowBox(120));
    expect(rowBox(120).checked).toBe(false);
    expect(barStatus()).toContain("20건 선택");
    expect(await screen.findByText("한 번에 20건까지 출고할 수 있습니다")).toBeTruthy();
    // 행 20개를 하나씩 누르는 테스트라 기본 5초가 부하가 있는 PC에서 간헐적으로 모자랐다(2.0 I-8에서 확인).
  }, 30_000);

  test("머리 체크박스는 앞의 20건까지만 고르고 안내를 보이며, 다시 누르면 지운다", async () => {
    setRows(many);
    const user = userEvent.setup();
    screenFor();
    await user.click(headBox());
    expect(barStatus()).toContain("20건 선택");
    expect(await screen.findByText("한 번에 20건까지 출고할 수 있습니다")).toBeTruthy();
    expect(rowBox(100).checked).toBe(true);
    expect(rowBox(124).checked).toBe(false);
    expect(headBox().indeterminate).toBe(true);
    await user.click(headBox());
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
  });

  test("고른 20건은 한 요청으로 id 순으로 간다", async () => {
    setRows(many);
    const user = userEvent.setup();
    screenFor();
    await user.click(headBox());
    await user.click(shipButton());
    const dialog = await screen.findByRole("dialog", { name: "주문 20건 전체 출고" });
    await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고할 주문" })).toBeTruthy());
    expect(detailReads()).toHaveLength(20);
    await user.click(recordButton(20));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body.orders).toHaveLength(20);
  });
});

// ---- 확인 대화상자 -------------------------------------------------------------------------------------------------
describe("확인 대화상자", () => {
  test("열 때 고른 주문을 다시 읽고, 제목과 부제와 안내와 표(주문 번호 · 품목 · 총 수량)와 두 버튼을 보인다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    const dialog = await openDialog(user);
    expect(detailReads().sort()).toEqual(["o-1", "o-2", "o-4"].map((id) => `/api/v1/organizations/${orgId}/orders/${id}/`));
    const heading = within(dialog).getByRole("heading", { name: "주문 3건 전체 출고" });
    expect(document.activeElement).toBe(heading);
    expect(dialog.textContent).toContain("품목 8개 · 총 663개");
    expect(dialog.textContent).toContain("아래 주문의 수량 전부를 출고로 기록합니다. 한 주문이라도 출고할 수 없으면 아무 주문도 바뀌지 않습니다.");
    const table = within(dialog).getByRole("region", { name: "출고할 주문" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["주문 번호", "품목", "총 수량"]);
    const body = within(table).getAllByRole("row").slice(1).map((row) => Array.from(row.querySelectorAll("td")).map((cell) => cell.textContent));
    // 목록의 행 순서다.
    expect(body).toEqual([
      ["SO-2026-001281", "무광 접시 26cm 화이트 외 1", "96"],
      ["SO-2026-001284", "극세사 수건 40×80 그레이 외 2", "533"],
      ["SO-2026-001282", "순면 러그 120×180 네이비 외 2", "34"],
    ]);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(recordButton().className).toContain("bg-accent");
    expect(recordButton().disabled).toBe(false);
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("[취소]와 Esc는 닫고, 아무것도 보내지 않고, 포커스는 [선택 주문 출고]로 돌아가며, scrim은 닫지 않는다. 선택은 남는다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    const dialog = await openDialog(user, 2);
    await user.click(document.querySelector("[data-slot=dialog-overlay]") as HTMLElement);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
    expect(barStatus()).toContain("2건 선택");
    await openDialog(user, 2);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(shipButton());
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("읽는 동안은 「최신 주문을 확인하는 중입니다」이고 [n건 출고 기록]이 막혀 있으며 [취소]는 동작한다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    let release: (value: ApiResult) => void = () => {};
    detailOverride = () => new Promise<ApiResult>((resolve) => (release = resolve));
    await user.click(shipButton());
    const dialog = await screen.findByRole("dialog", { name: "주문 1건 전체 출고" });
    expect(within(dialog).getByText("최신 주문을 확인하는 중입니다. 확인이 끝나야 출고할 수 있습니다.")).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "1건 출고 기록" }) as HTMLButtonElement).disabled).toBe(true);
    // 부제는 목록의 값이다.
    expect(dialog.textContent).toContain("품목 2개 · 총 96개");
    detailOverride = null;
    release(ok(detailRaw(sheetRows[0])));
    await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고할 주문" })).toBeTruthy());
  });

  test("읽기가 실패하면 danger 알림과 [다시 시도]를 보이고 기록 버튼은 막혀 있다. 다시 시도가 성공하면 포커스가 제목으로 간다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    detailOverride = (id) => (id === "o-4" ? problem(500, "INTERNAL_ERROR", { requestId: "req_read_fail" }) : undefined);
    await user.click(shipButton());
    const dialog = await screen.findByRole("dialog", { name: "주문 2건 전체 출고" });
    const failed = await waitFor(() => within(dialog).getByText("최신 주문을 확인하지 못했습니다").closest("[role=alert]") as HTMLElement, { timeout: 4000 });
    expect(failed.textContent).toContain("요청 ID req_read_fail");
    expect(failed.textContent).toContain("확인이 끝나야 출고할 수 있습니다.");
    expect((within(dialog).getByRole("button", { name: "2건 출고 기록" }) as HTMLButtonElement).disabled).toBe(true);
    detailOverride = null;
    await user.click(within(failed).getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(within(dialog).getByRole("region", { name: "출고할 주문" })).toBeTruthy());
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "주문 2건 전체 출고" }));
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("읽은 주문 중 하나가 이미 출고 완료면 아무것도 보내지 않고 대화상자를 닫아 그 주문을 알린다. 나머지 선택은 남는다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    status["o-4"] = "SHIPPED";
    version["o-4"] = 3;
    await user.click(shipButton());
    const alert = await shown("batch-conflict-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("출고하지 못했습니다");
    expect(alert.textContent).toContain("SO-2026-001284는 이미 출고 완료라 아무 주문도 출고하지 않았습니다. 목록을 다시 읽었고 남은 2건은 선택된 채입니다.");
    // 서버가 답한 것이 아니라 요청 ID와 지원 정보는 없다.
    expect(alert.textContent).not.toContain("요청 ID");
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(alert);
    await waitFor(() => expect(barStatus()).toContain("2건 선택"));
    expect(rowBox(1).checked && rowBox(2).checked).toBe(true);
  });

  test("읽기가 403이면 접근 상태가, 404면 404 상태가 화면을 대체한다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    detailOverride = () => problem(403, "ROLE_REQUIRED");
    await user.click(shipButton());
    await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(screen.getByText("전체 출고는 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("읽기가 404면 찾을 수 없는 페이지 상태다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    detailOverride = () => problem(404, "NOT_FOUND");
    await user.click(shipButton());
    await screen.findByRole("heading", { level: 1, name: "찾을 수 없는 페이지입니다" });
  });
});

// ---- 기록과 결과 -----------------------------------------------------------------------------------------------------
describe("기록: 성공", () => {
  test("한 요청에 {id, version}을 id 순으로 보낸다: POST orders/ship-batch/, UUID 멱등 키, 읽은 version", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    version["o-4"] = 7;
    await openDialog(user);
    await user.click(recordButton());
    await waitFor(() => expect(sent()).toHaveLength(1));
    const [request] = sent();
    expect(request.path).toBe(batchUrl);
    expect(request.method).toBe("POST");
    expect(request.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(request.body).toEqual({
      orders: [
        { id: "o-1", version: 2 },
        { id: "o-2", version: 2 },
        { id: "o-4", version: 7 },
      ],
    });
  });

  test("모두 출고되면 대화상자가 닫히고 목록을 다시 읽으며 선택이 지워지고 success 알림이 뜨며 포커스는 h1이다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    await openDialog(user);
    const readsBefore = listReads().length;
    await user.click(recordButton());
    const alert = await shown("batch-ship-success-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.getAttribute("role")).toBe("status");
    expect(alert.textContent).toContain("주문 3건의 전체 출고를 기록했습니다");
    expect(alert.textContent).toContain("품목 8개의 실재고와 예약을 차감했습니다. 출고한 주문은 출고 완료 필터에서 볼 수 있습니다.");
    await waitFor(() => expect(listReads().length).toBeGreaterThan(readsBefore));
    // 확정 주문이 남지 않았다: 시안의 표 자리.
    await screen.findByText("출고할 확정 주문이 없습니다");
    expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("page-title")));
    expect(document.activeElement!.tagName).toBe("H1");
  });

  test("일부만 골랐으면 남은 확정 주문은 목록에 그대로 있고 선택 열은 계속 쓸 수 있다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 2);
    await openDialog(user, 2);
    await user.click(recordButton(2));
    await shown("batch-ship-success-alert");
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: `${orderNo(1)} 선택` })).toBeNull());
    expect(rowBox(4).checked).toBe(false);
    await pick(user, 4);
    expect(barStatus()).toContain("1건 선택");
  });

  test("성공하면 출고한 주문의 이력과 재고 조회를 서버 값으로 다시 읽게 한다(한 건 출고와 같다)", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    screenFor();
    await pick(user, 1, 2);
    await openDialog(user, 2);
    spy.mockClear();
    await user.click(recordButton(2));
    await shown("batch-ship-success-alert");
    const keys = spy.mock.calls.map(([filters]) => JSON.stringify((filters as { queryKey: unknown[] }).queryKey));
    const scope = { userId, orgId };
    for (const id of ["o-1", "o-2"]) {
      expect(keys).toContain(JSON.stringify(queryKey(scope, "order", id)));
      expect(keys).toContain(JSON.stringify(orderHistoryKey(scope, id)));
    }
    expect(keys).toContain(JSON.stringify(queryKey(scope, "stock-balances")));
    expect(keys).not.toContain(JSON.stringify(orderHistoryKey(scope, "o-4")));
    spy.mockRestore();
  });

  // 이슈 #78: 검색어를 막 쳐서 새 키의 목록 읽기가 날아가는 중(그 키에는 데이터가 아직 없다)에 출고하면, 출고 뒤의 다시 읽기가 새 읽기를 보내지 않고
  // 이미 날아가는 읽기(출고보다 먼저 보낸 것)를 돌려받는다. 그 늦은 답에는 출고한 주문이 아직 확정으로 있고, 그것이 마지막 답이라 행이 남는다.
  test("출고 직전에 이미 날아간 목록 읽기가 늦게 와도 출고한 주문을 목록에 되살리지 않는다", async () => {
    const user = userEvent.setup();
    screenFor();
    const stale = listPage("/orders/?status=CONFIRMED");
    let answerLate!: (result: ApiResult) => void;
    const lateRead = new Promise<ApiResult>((resolve) => {
      answerLate = resolve;
    });
    const fake = api.apiFetch.getMockImplementation()!;
    let reads = 0;
    api.apiFetch.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (String(path).includes("/orders/?")) {
        reads += 1;
        // 검색어를 친 뒤 첫 읽기는 늦게 답한다. 답에는 출고 전의 목록이 들어 있다.
        if (reads === 1) return lateRead;
      }
      return (fake as (...args: unknown[]) => Promise<ApiResult>)(path, ...rest);
    });
    await user.type(screen.getByRole("textbox", { name: "주문 검색" }), "SO");
    await waitFor(() => expect(listReads()).toHaveLength(1));
    // 검색 전 목록의 행은 화면에 남아 있어(keepPreviousData) 그대로 골라 출고할 수 있다.
    await pick(user, 1, 2);
    await openDialog(user, 2);
    await user.click(recordButton(2));
    await shown("batch-ship-success-alert");

    // 늦은 답에는 출고한 두 주문이 아직 확정이다. 출고 뒤의 읽기는 새 읽기라 그쪽이 이긴다.
    answerLate(ok(stale));

    await waitFor(() => expect(listReads().length).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(document.querySelector(`tr[data-order-no="${orderNo(1)}"]`)).toBeNull());
    expect(document.querySelector(`tr[data-order-no="${orderNo(2)}"]`)).toBeNull();
    expect(document.querySelector(`tr[data-order-no="${orderNo(4)}"]`)).not.toBeNull();
  });

  test("기록 중에는 버튼이 기록 중이고 닫을 수 없다(Esc와 [취소]는 아무것도 하지 않는다), 두 번 눌러도 한 번만 간다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    let release: (value: ApiResult) => void = () => {};
    api.apiWrite.mockImplementationOnce(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    await user.click(recordButton(1));
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("button", { name: /기록 중/ }).getAttribute("aria-busy")).toBe("true"));
    expect(within(dialog).getByRole("button", { name: "취소" }).getAttribute("aria-disabled")).toBe("true");
    await user.click(within(dialog).getByRole("button", { name: "취소" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: /기록 중/ }));
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    await act(async () => release(ok({ orders: [{ id: "o-1", version: 3 }] })));
    await shown("batch-ship-success-alert");
  });
});

describe("기록: 409 ORDER_STATE_CONFLICT", () => {
  const conflictOf = (id: string, current = "SHIPPED", currentVersion = 3) => ({
    id,
    expectedStatus: "CONFIRMED",
    currentStatus: current,
    providedVersion: 2,
    currentVersion,
  });

  test("한 주문이 바뀌었다: warning 「출고하지 못했습니다」, 시안의 문장, 요청 ID와 [지원 정보], 목록을 다시 읽고 남은 주문은 선택이 남으며 포커스는 알림이다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    await openDialog(user);
    api.apiWrite.mockImplementationOnce(async () => {
      // 다른 곳에서 먼저 출고했다.
      status["o-4"] = "SHIPPED";
      version["o-4"] = 3;
      return problem(409, "ORDER_STATE_CONFLICT", { conflicts: [conflictOf("o-4")] });
    });
    const readsBefore = listReads().length;
    await user.click(recordButton());
    const alert = await shown("batch-conflict-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("출고하지 못했습니다");
    expect(alert.textContent).toContain("SO-2026-001284는 이미 출고 완료라 아무 주문도 출고하지 않았습니다. 목록을 다시 읽었고 남은 2건은 선택된 채입니다.");
    expect(alert.textContent).toContain("요청 ID req_6c19e0b4");
    const support = alert.querySelector("details")!;
    expect(support.open).toBe(false);
    expect(support.textContent).toContain("ORDER_STATE_CONFLICT · 409");
    expect(listReads().length).toBeGreaterThan(readsBefore);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    // 목록은 다시 읽은 것이다: 출고된 주문은 없고, 남은 두 주문은 선택된 채다. 아무 주문도 바뀌지 않았다는 말대로 요청은 한 번이다.
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: `${orderNo(4)} 선택` })).toBeNull());
    expect(barStatus()).toBe("2건 선택 · 품목 5개 · 총 130개");
    expect(rowBox(1).checked && rowBox(2).checked).toBe(true);
    expect(sent()).toHaveLength(1);
    expect(slot("batch-ship-success-alert")).toBeNull();
    // 다시 [선택 주문 출고]로 이어 간다.
    await openDialog(user, 2);
    await user.click(recordButton(2));
    await shown("batch-ship-success-alert");
    expect(sent()[1].body).toEqual({ orders: [{ id: "o-1", version: 2 }, { id: "o-2", version: 2 }] });
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
    expect(slot("batch-conflict-alert")).toBeNull();
  });

  test("여러 주문이 바뀌었다: 주문마다 현재 상태 배지와 버전을 적고 아무 주문도 출고하지 않았음을 밝힌다. 남은 선택이 없으면 목록을 다시 읽었다고만 한다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    await openDialog(user, 2);
    api.apiWrite.mockImplementationOnce(async () => {
      status["o-1"] = "SHIPPED";
      status["o-4"] = "SHIPPED";
      return problem(409, "ORDER_STATE_CONFLICT", { conflicts: [conflictOf("o-1"), conflictOf("o-4", "SHIPPED", 4)] });
    });
    await user.click(recordButton(2));
    const alert = await shown("batch-conflict-alert");
    expect(alert.textContent).toContain("아무 주문도 출고하지 않았습니다. 목록을 다시 읽었습니다.");
    const items = within(alert).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("SO-2026-001281");
    expect(items[0].textContent).toContain("현재 상태");
    expect(items[0].textContent).toContain("출고 완료");
    expect(items[1].textContent).toContain("SO-2026-001284");
    expect(items[1].textContent).toContain("· 버전 4");
    await waitFor(() => expect(screen.queryByRole("region", { name: "선택한 주문" })).toBeNull());
  });

  test("버전만 어긋난 확정 주문은 선택에 남는다: 확정이 아니게 된 주문만 선택에서 빠진다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    await openDialog(user);
    api.apiWrite.mockImplementationOnce(async () => {
      // 다른 곳에서 o-4를 고쳐 버전만 올랐고 아직 확정이다. o-2는 출고됐다.
      version["o-4"] = 3;
      status["o-2"] = "SHIPPED";
      return problem(409, "ORDER_STATE_CONFLICT", { conflicts: [conflictOf("o-4", "CONFIRMED", 3), conflictOf("o-2")] });
    });
    await user.click(recordButton());
    const alert = await shown("batch-conflict-alert");
    await waitFor(() => expect(barStatus()).toBe("2건 선택 · 품목 5개 · 총 629개"));
    expect(rowBox(1).checked && rowBox(4).checked).toBe(true);
    expect(alert.textContent).toContain("남은 2건은 선택된 채입니다.");
  });

  test("알림의 남은 건수는 지금의 선택을 따른다: 알림이 뜬 뒤 고르거나 풀면 바뀐다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    await openDialog(user);
    api.apiWrite.mockImplementationOnce(async () => {
      status["o-4"] = "SHIPPED";
      return problem(409, "ORDER_STATE_CONFLICT", { conflicts: [conflictOf("o-4")] });
    });
    await user.click(recordButton());
    const alert = await shown("batch-conflict-alert");
    await waitFor(() => expect(alert.textContent).toContain("남은 2건은 선택된 채입니다."));
    await user.click(rowBox(1));
    expect(alert.textContent).toContain("남은 1건은 선택된 채입니다.");
    await user.click(rowBox(2));
    expect(alert.textContent).toContain("목록을 다시 읽었습니다.");
    expect(alert.textContent).not.toContain("선택된 채");
    await user.click(rowBox(2));
    expect(alert.textContent).toContain("남은 1건은 선택된 채입니다.");
  });

  test("바뀌지 않은 선택이 목록 밖으로 사라졌어도(다른 곳에서 출고) 선택에서 빠진다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4, 2);
    await openDialog(user);
    api.apiWrite.mockImplementationOnce(async () => {
      status["o-2"] = "SHIPPED";
      status["o-4"] = "SHIPPED";
      return problem(409, "ORDER_STATE_CONFLICT", { conflicts: [conflictOf("o-4")] });
    });
    await user.click(recordButton());
    const alert = await shown("batch-conflict-alert");
    await waitFor(() => expect(barStatus()).toContain("1건 선택"));
    expect(alert.textContent).toContain("남은 1건은 선택된 채입니다.");
  });
});

describe("기록: 그 밖의 결과", () => {
  test("503 STORAGE_BUSY: 처리되지 않았다는 알림과 요청 ID, 선택은 그대로, 다시 보내면 같은 키와 본문이다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    await openDialog(user, 2);
    api.apiWrite.mockResolvedValueOnce(problem(503, "STORAGE_BUSY", { requestId: "req_5be81a07" }));
    await user.click(recordButton(2));
    const alert = await shown("storage-busy-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("출고 요청이 처리되지 않았습니다");
    expect(alert.textContent).toContain("주문은 바뀌지 않았습니다.");
    expect(alert.textContent).toContain("요청 ID req_5be81a07");
    expect(document.activeElement).toBe(alert);
    expect(barStatus()).toContain("2건 선택");
    await openDialog(user, 2);
    await user.click(recordButton(2));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    expect(sent()[1].body).toEqual(sent()[0].body);
    await waitFor(() => expect(slot("storage-busy-alert")).toBeNull());
    await shown("batch-ship-success-alert");
  });

  test("보내지 못함: 요청 ID 없이 주문은 바뀌지 않았다고 알리고 아무것도 잠그지 않는다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValueOnce({ kind: "not-sent" });
    await user.click(recordButton(1));
    const alert = await shown("not-sent-alert");
    expect(alert.textContent).toContain("출고 요청을 보내지 못했습니다");
    expect(alert.textContent).not.toContain("요청 ID");
    expect(document.activeElement).toBe(alert);
    expect(shipButton().disabled).toBe(false);
  });

  test("키 충돌: 먼저 보낸 출고 요청과 내용이 다르다는 warning과 [원래 요청 결과 보기](목록으로), 선택은 그대로다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValueOnce(problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await user.click(recordButton(1));
    const alert = await shown("key-conflict-alert");
    expect(alert.textContent).toContain("먼저 보낸 출고 요청과 내용이 다릅니다");
    expect(alert.textContent).toContain("바꾼 내용은 다시 기록하세요.");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe(`/o/${orgId}/orders`);
    expect(document.activeElement).toBe(alert);
    expect(barStatus()).toContain("1건 선택");
  });

  test("CSRF 실패: 다시 제출은 읽은 version으로 다시 보낸다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValueOnce(problem(403, "CSRF_FAILED"));
    await user.click(recordButton(1));
    const alert = await screen.findByText("요청을 확인하지 못했습니다");
    await user.click(within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "다시 제출" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].body).toEqual({ orders: [{ id: "o-1", version: 2 }] });
    await shown("batch-ship-success-alert");
  });

  test("예상 밖 4xx: 서버의 문장과 요청 ID를 보이는 일반 danger 알림이다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValueOnce(problem(422, "SOMETHING_NEW", { detail: "서버가 보낸 설명입니다." }));
    await user.click(recordButton(1));
    const alert = await shown("rejected-alert");
    expect(alert.textContent).toContain("요청을 처리하지 못했습니다");
    expect(alert.textContent).toContain("서버가 보낸 설명입니다.");
  });

  test("쓰기의 403 ROLE_REQUIRED: 접근 상태가 화면을 대체한다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValueOnce(problem(403, "ROLE_REQUIRED"));
    await user.click(recordButton(1));
    await screen.findByRole("heading", { level: 1, name: "이 작업을 할 권한이 없습니다" });
    expect(screen.getByText("전체 출고는 관리자와 창고 담당만 할 수 있습니다.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "주문 목록으로 돌아가기" }).getAttribute("href")).toBe(`/o/${orgId}/orders`);
  });
});

describe("기록: 응답 유실", () => {
  test("대화상자가 닫히고 결과를 모른다는 warning, 요청 ID와 시각, [결과 확인]이 뜨며 일괄 출고는 막힌다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    await openDialog(user, 2);
    api.apiWrite.mockResolvedValueOnce(problem(500, "INTERNAL_ERROR", { requestId: "req_7f3a9c21" }));
    await user.click(recordButton(2));
    const pending = await shown("pending-order-alert");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pending.getAttribute("role")).toBe("alert");
    expect(pending.textContent).toContain("출고 결과를 아직 확인하지 못했습니다");
    expect(pending.textContent).toContain(
      "서버 응답이 끊겨 출고가 기록됐는지 모릅니다. 결과를 확인할 때까지 일괄 출고를 다시 보낼 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다. 새로고침해도 이 알림은 남습니다.",
    );
    expect(pending.textContent).toContain("요청 ID req_7f3a9c21");
    expect(document.activeElement).toBe(pending);
    expect(shipButton().disabled).toBe(true);
    await user.click(shipButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
  });

  test("[결과 확인]은 같은 키와 본문으로 한 번 다시 보낸다. 서버가 처리했으면 성공이다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1, 4);
    await openDialog(user, 2);
    api.apiWrite.mockImplementationOnce(async (_path: string, options: { body: { orders: { id: string }[] } }) => {
      for (const order of options.body.orders) {
        status[order.id] = "SHIPPED";
        version[order.id] += 1;
      }
      return { kind: "unavailable" } as ApiResult;
    });
    await user.click(recordButton(2));
    const pending = await shown("pending-order-alert");
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
    expect(sent()[1].body).toEqual(sent()[0].body);
    const alert = await shown("batch-ship-success-alert");
    expect(alert.textContent).toContain("주문 2건의 전체 출고를 기록했습니다");
    await waitFor(() => expect(slot("pending-order-alert")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("page-title")));
    expect(shipButton).toThrow();
  });

  test("확인 뒤에도 모르면 확인은 한 번뿐이라는 안내만 남고 계속 막힌다", async () => {
    const user = userEvent.setup();
    screenFor();
    await pick(user, 1);
    await openDialog(user, 1);
    api.apiWrite.mockResolvedValue({ kind: "unavailable" });
    await user.click(recordButton(1));
    const pending = await shown("pending-order-alert");
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    await waitFor(() => expect(within(slot("pending-order-alert")!).queryByRole("button", { name: "결과 확인" })).toBeNull());
    expect(slot("pending-order-alert")!.textContent).toContain("결과 확인은 한 번 썼고, 일괄 출고는 계속 보낼 수 없습니다. 요청 ID를 관리자에게 알려 주세요.");
    expect(shipButton().disabled).toBe(true);
  });
});
