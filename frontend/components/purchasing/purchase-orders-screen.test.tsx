import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import type { Page, PurchaseOrderSummary } from "@/lib/erp";
import { parseListQuery } from "@/lib/list-query";
import { purchaseOrderListSchema } from "@/lib/purchasing";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { PurchaseOrdersScreen, type PurchaseOrdersInitialRead } from "./purchase-orders-screen";

const orgId = "org-1";
const userId = "user-1";
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const supplier = (name: string) => ({ id: `s-${name}`, name, isActive: true });

const rows: PurchaseOrderSummary[] = [
  { id: "po-38", poNo: "PO-2026-000038", status: "DRAFT", supplier: supplier("청명주방(가상)"), totalAmount: 1240000, lineCount: 2, receivedLineCount: 0, updatedAt: "2026-12-12T00:12:00Z" },
  { id: "po-36", poNo: "PO-2026-000036", status: "ORDERED", supplier: supplier("다온패브릭(가상)"), totalAmount: 3150000, lineCount: 3, receivedLineCount: 0, updatedAt: "2026-12-11T05:05:00Z" },
  { id: "po-35", poNo: "PO-2026-000035", status: "PARTIALLY_RECEIVED", supplier: supplier("한결도매(가상)"), totalAmount: 5420000, lineCount: 5, receivedLineCount: 2, updatedAt: "2026-12-10T07:22:00Z" },
  { id: "po-37", poNo: "PO-2026-000037", status: "PENDING_APPROVAL", supplier: supplier("새벽물산(가상)"), totalAmount: 8640000, lineCount: 3, receivedLineCount: 0, updatedAt: "2026-12-11T08:40:00Z" },
  { id: "po-33", poNo: "PO-2026-000033", status: "REJECTED", supplier: supplier("제일포장(가상)"), totalAmount: 12300000, lineCount: 2, receivedLineCount: 0, updatedAt: "2026-12-08T06:31:00Z" },
  { id: "po-30", poNo: "PO-2026-000030", status: "CANCELLED", supplier: supplier("청명주방(가상)"), totalAmount: 2190000, lineCount: 2, receivedLineCount: 0, updatedAt: "2026-12-04T01:12:00Z" },
];
const pageOf = (results: PurchaseOrderSummary[]): Page<PurchaseOrderSummary> => ({ count: results.length, nextCursor: null, previousCursor: null, results });
const rawRow = (row: PurchaseOrderSummary) => ({
  id: row.id, po_no: row.poNo, status: row.status, supplier: { id: row.supplier.id, name: row.supplier.name, is_active: true },
  total_amount: row.totalAmount, line_count: row.lineCount, received_line_count: row.receivedLineCount, updated_at: row.updatedAt,
});
const rawPage = (page: Page<PurchaseOrderSummary>) => ({ count: page.count, next_cursor: null, previous_cursor: null, results: page.results.map(rawRow) });
const at = Date.UTC(2026, 11, 12, 0, 30, 0);
const initialOk = (page = pageOf(rows)): PurchaseOrdersInitialRead => ({ at, page, failure: null });

function screenFor({ initial = initialOk(), search = "", role = "WAREHOUSE" }: { initial?: PurchaseOrdersInitialRead; search?: string; role?: "ADMIN" | "SALES" | "WAREHOUSE" } = {}) {
  window.history.replaceState(null, "", `/o/${orgId}/purchase-orders${search}`);
  const initialState = parseListQuery(purchaseOrderListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId, displayName: "박도윤" };
  return render(
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <PurchaseOrdersScreen initialState={initialState} initial={initial} />
          </ToastProvider>
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>,
  );
}

let route: (path: string) => ApiResult;
beforeEach(() => {
  route = () => ok(rawPage(pageOf(rows)));
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => route(path));
});
afterEach(() => vi.unstubAllGlobals());

const rowOf = (poNo: string) => document.querySelector<HTMLElement>(`tr[data-po-no="${poNo}"]`)!;

describe("목록", () => {
  test("열: 번호 링크, 상태 배지(일부 입고는 발주됨), 공급처, 합계, 입고 진행 글자, 최종 변경. 서버가 보낸 첫 쪽은 마운트에서 다시 읽지 않는다", () => {
    screenFor();
    expect(api.apiFetch).not.toHaveBeenCalled();
    const head = screen.getAllByRole("columnheader").map((cell) => cell.textContent ?? "");
    for (const name of ["발주 번호", "상태", "공급처", "합계", "입고 진행", "최종 변경"]) expect(head.some((text) => text.includes(name))).toBe(true);
    const draft = rowOf("PO-2026-000038");
    expect(within(draft).getByRole("link", { name: "PO-2026-000038" }).getAttribute("href")).toBe(`/o/${orgId}/purchase-orders/po-38`);
    expect(within(draft).getByText("초안")).toBeTruthy();
    expect(within(draft).getAllByText("1,240,000원").length).toBeGreaterThan(0);
    expect(within(draft).getByText("입고 대상 아님")).toBeTruthy();
    expect(within(rowOf("PO-2026-000036")).getByText("0/3 품목 입고")).toBeTruthy();
    const partial = rowOf("PO-2026-000035");
    expect(within(partial).getByText("2/5 품목 입고")).toBeTruthy();
    expect(partial.querySelector("[data-status]")!.getAttribute("data-status")).toBe("ORDERED");
    expect(within(rowOf("PO-2026-000030")).getByText("취소됨")).toBeTruthy();
    // 2.0 I-8: 승인 대기와 반려는 배지가 있고 입고 대상이 아니라 입고 진행이 비어 있다.
    const pending = rowOf("PO-2026-000037");
    expect(pending.querySelector("[data-status]")!.getAttribute("data-status")).toBe("PENDING_APPROVAL");
    expect(within(pending).getByText("승인 대기")).toBeTruthy();
    expect(within(pending).getByText("입고 대상 아님")).toBeTruthy();
    expect(rowOf("PO-2026-000033").querySelector("[data-status]")!.getAttribute("data-status")).toBe("REJECTED");
    expect(document.querySelector("[role=status][aria-live=polite].ml-auto")!.textContent).toContain("6건 · 12-12 09:30 기준");
  });

  test("상태 필터는 여덟 값이고 「발주됨」은 ORDERED,PARTIALLY_RECEIVED를 함께 읽는다", async () => {
    const user = userEvent.setup();
    screenFor();
    const group = screen.getByRole("radiogroup", { name: "발주 상태" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.getAttribute("aria-label") ?? radio.textContent?.slice(0, radio.textContent.length / 2))).toEqual(["전체", "초안", "승인 대기", "발주됨", "입고 완료", "반려", "종결", "취소됨"]);
    route = () => ok(rawPage(pageOf([rows[1], rows[2]])));
    await user.click(within(group).getByRole("radio", { name: "발주됨" }));
    await waitFor(() => expect(api.apiFetch).toHaveBeenCalled());
    expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain("status=ORDERED%2CPARTIALLY_RECEIVED");
    expect(window.location.search).toContain("status=ORDERED%2CPARTIALLY_RECEIVED");
    expect(await screen.findByText(/발주됨 2건/)).toBeTruthy();
  });

  test("「승인 대기」 필터는 status=PENDING_APPROVAL로 읽는다(대시보드 「전체 보기」의 도착점)", async () => {
    const user = userEvent.setup();
    screenFor({ search: "?status=PENDING_APPROVAL", initial: initialOk(pageOf([rows[3]])) });
    expect(screen.getByRole("radio", { name: "승인 대기" }).getAttribute("aria-checked")).toBe("true");
    route = () => ok(rawPage(pageOf([rows[3]])));
    await user.click(screen.getByRole("radio", { name: "전체" }));
    await user.click(screen.getByRole("radio", { name: "승인 대기" }));
    await waitFor(() => expect(String(api.apiFetch.mock.calls.at(-1)![0])).toContain("status=PENDING_APPROVAL"));
  });

  test("[승인 기준]은 관리자에게만 있고 대화상자에서 값을 읽어 보인다(서버 값, 쉼표)", async () => {
    const user = userEvent.setup();
    api.apiFetch.mockImplementation(async (path: string) => (String(path).includes("settings/purchase-approval") ? ok({ purchase_approval_threshold: 5000000 }) : route(path)));
    for (const role of ["WAREHOUSE", "SALES"] as const) {
      const { unmount } = screenFor({ role });
      expect(screen.queryByRole("button", { name: "승인 기준" })).toBeNull();
      unmount();
    }
    screenFor({ role: "ADMIN" });
    const trigger = screen.getByRole("button", { name: "승인 기준" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "승인 기준" });
    expect(((await within(dialog).findByLabelText("승인이 필요한 금액")) as HTMLInputElement).value).toBe("5,000,000");
    expect(within(dialog).getByText("원 초과")).toBeTruthy();
    expect(within(dialog).getByText(/비워 두면 승인 없이 바로 발주됩니다/)).toBeTruthy();
  });

  test("쓰기 역할에는 [발주 만들기] 링크 하나가 있고 영업 담당에게는 없다", () => {
    const { unmount } = screenFor();
    expect(screen.getByRole("link", { name: "발주 만들기" }).getAttribute("href")).toBe(`/o/${orgId}/purchase-orders/new`);
    unmount();
    screenFor({ role: "SALES" });
    expect(screen.queryByRole("link", { name: "발주 만들기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "승인 기준" })).toBeNull();
  });

  test("빈 목록: 쓰기 역할은 안내와 [발주 만들기] 하나, 영업 담당은 문장만", () => {
    const { unmount } = screenFor({ initial: initialOk(pageOf([])) });
    expect(screen.getByText("아직 발주가 없습니다")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "발주 만들기" })).toHaveLength(1);
    unmount();
    screenFor({ role: "SALES", initial: initialOk(pageOf([])) });
    expect(screen.getByText("발주는 관리자나 창고 담당이 만듭니다.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "발주 만들기" })).toBeNull();
  });

  test("조건에 맞는 발주가 없으면 필터 초기화를 주고, 읽지 못하면 다시 시도를 준다", async () => {
    const user = userEvent.setup();
    screenFor({ search: "?status=CLOSED", initial: initialOk(pageOf([])) });
    expect(screen.getByText("조건에 맞는 발주가 없습니다")).toBeTruthy();
    expect(screen.getByRole("button", { name: "필터 초기화" })).toBeTruthy();
    const { unmount } = render(<></>);
    unmount();
    screenFor({ initial: { at, page: null, failure: { kind: "unavailable" } } });
    expect(screen.getAllByText("발주 목록을 불러오지 못했습니다").length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole("button", { name: "다시 시도" })[0]);
    expect(await screen.findAllByRole("link", { name: "PO-2026-000038" })).not.toHaveLength(0);
  });
});
