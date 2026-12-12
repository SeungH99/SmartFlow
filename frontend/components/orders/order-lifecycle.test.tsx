import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { ApiResult } from "@/lib/api";
import {
  arrivalToastKey,
  deleteToastMessage,
  rewriteToastMessage,
  rewriteWithoutCustomerToastMessage,
  rewriteWithoutExternalNoToastMessage,
  saveArrivalToast,
} from "@/lib/orders";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { OrderDetail } from "./order-detail";

// 1.0 기능 1: 확정 취소, 초안 삭제, 다시 작성 (SB-ERP-S07-1440-cancel / -cancelled / -delete, SB-ERP-S07-390-cancel).

const orgId = "org-1";
const userId = "user-1";
const orderUrl = `/api/v1/organizations/${orgId}/orders/o-1/`;
const cancelUrl = `${orderUrl}cancel/`;
const createUrl = `/api/v1/organizations/${orgId}/orders/`;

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
  cancelled_at: null,
  cancelled_by: null,
  cancel_note: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-1`,
  ...over,
});
const cancelledBody = (over: Record<string, unknown> = {}) =>
  orderBody({
    status: "CANCELLED",
    version: 6,
    updated_at: "2026-12-10T00:41:00Z",
    cancelled_at: "2026-12-10T00:41:00Z",
    cancelled_by: { user_id: "user-2", display_name: "이하준" },
    ...over,
  });
const draftBody = (over: Record<string, unknown> = {}) =>
  orderBody({ status: "DRAFT", version: 3, confirmed_at: null, updated_at: "2026-12-03T05:31:00Z", ...over });
const page = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, results });
const balance = (n: number, available: number) => ({
  product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
  on_hand: available,
  reserved: 0,
  available,
  updated_at: "2026-12-08T05:00:00Z",
});

let current: Record<string, unknown>;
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

const sent = () => api.apiWrite.mock.calls.map(([path, options]) => ({ path: String(path), ...(options as { body: unknown; idempotencyKey: string; method?: string }) }));
const slot = (name: string) => document.querySelector<HTMLElement>(`[data-slot=${name}]`);

function narrowScreen() {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  assign.mockReset();
  current = orderBody();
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
    if (path === orderUrl) return ok(current);
    if (path.includes("/stock-movements/")) return ok(page([]));
    if (path.includes("/stock-balances/")) return ok(page([balance(1, 1240), balance(3, 36), balance(4, 7)]));
    throw new Error(`unexpected read ${path}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

async function loaded() {
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(slot("order-lines") ?? slot("order-state-line")).not.toBeNull());
}

// The page behind an open dialog is hidden from the accessibility tree, so the page's button is found with `hidden`.
const pageButton = (name: string) => screen.getByRole("button", { name, hidden: true }) as HTMLButtonElement;
const dialogOf = () => screen.getByRole("dialog", { name: /확정을 취소할까요/ });

async function openCancel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "확정 취소" }));
  return screen.findByRole("dialog", { name: /확정을 취소할까요/ });
}

describe("the buttons by role and status", () => {
  test("CONFIRMED: ADMIN has [확정 취소] and [전체 출고], SALES only [확정 취소], WAREHOUSE only [전체 출고]", async () => {
    // The ship button holds its busy label too (it only shows while the request is in the air): the first label is the name.
    const names = () => screen.getAllByRole("button").map((button) => (button.querySelector("[data-slot=button-label]") ?? button).textContent);
    const admin = render(tree("ADMIN"));
    await loaded();
    expect(names()).toEqual(["확정 취소", "전체 출고"]);
    // [확정 취소] is a plain button with the danger ink; the one accent of the page is [전체 출고].
    expect(pageButton("확정 취소").className).toContain("text-danger-text");
    expect(pageButton("확정 취소").className).not.toContain("bg-accent");
    expect(pageButton("전체 출고").className).toContain("bg-accent");
    admin.unmount();

    const sales = render(tree("SALES"));
    await loaded();
    expect(names()).toEqual(["확정 취소"]);
    sales.unmount();

    render(tree("WAREHOUSE"));
    await loaded();
    expect(names()).toEqual(["전체 출고"]);
  });

  test("DRAFT: [초안 삭제] for ADMIN and SALES (danger ink, trash icon), nothing for WAREHOUSE", async () => {
    current = draftBody();
    const sales = render(tree("SALES"));
    await loaded();
    const button = screen.getByRole("button", { name: "초안 삭제" });
    expect(button.className).toContain("text-danger-text");
    expect(button.querySelector("svg")).not.toBeNull();
    sales.unmount();

    render(tree("WAREHOUSE"));
    await loaded();
    expect(screen.queryByRole("button", { name: "초안 삭제" })).toBeNull();
  });

  test("CANCELLED: the badge, the state line with the time and the person, the memo line, read-only lines, and [다시 작성] as the one accent for SALES", async () => {
    current = cancelledBody({ cancel_note: "거래처 요청으로 납기 변경" });
    render(tree("SALES"));
    await loaded();
    const title = screen.getByRole("heading", { level: 1 });
    expect(title.textContent).toBe("주문 SO-2026-001284 취소됨");
    expect(title.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("CANCELLED");
    expect(slot("order-state-line")!.textContent).toBe("버전 6 · 확정 취소 2026-12-10 09:41 · 이하준");
    expect(slot("cancel-note-line")!.textContent).toBe("사유 메모 거래처 요청으로 납기 변경");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(within(screen.getByRole("region", { name: "품목 목록" })).getByText("TWL-4001")).toBeTruthy();
    const rewrite = screen.getByRole("button", { name: "다시 작성" });
    expect(rewrite.className).toContain("bg-accent");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    // The success alert is only for the moment right after the cancel.
    expect(slot("cancel-success-alert")).toBeNull();
  });

  test("CANCELLED without a memo draws no memo line, and WAREHOUSE sees the order but no button", async () => {
    current = cancelledBody();
    render(tree("WAREHOUSE"));
    await loaded();
    expect(slot("cancel-note-line")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001284 취소됨");
  });
});

describe("확정 취소 대화상자", () => {
  test("it opens on the button with the title, the table of reservations to release, the memo field, and the focus on [돌아가기]", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    const dialog = await openCancel(user);
    expect(dialog.getAttribute("data-slot")).toBe("cancel-dialog");
    expect(within(dialog).getByRole("heading", { name: "주문 SO-2026-001284 확정을 취소할까요?" })).toBeTruthy();
    expect(dialog.textContent).toContain("취소하면 아래 예약 533개가 풀리고 판매 가능 수량이 늘어납니다. 취소한 주문은 되돌릴 수 없습니다. 같은 품목으로 다시 작성하면 새 초안이 만들어집니다.");
    const table = within(dialog).getByRole("region", { name: "풀릴 예약 품목" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["SKU", "상품", "풀릴 예약"]);
    expect(within(table).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent))).toEqual([
      ["TWL-4001", "수건 1호", "360"],
      ["TWL-4003", "수건 3호", "125"],
      ["TWL-4004", "수건 4호", "48"],
    ]);
    const note = within(dialog).getByRole("textbox", { name: /사유 메모/ }) as HTMLInputElement;
    expect(note.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(note.getAttribute("aria-describedby")!)!.textContent).toBe("주문 상세에 남습니다.");
    expect(dialog.textContent).toContain("(선택)");
    expect(note.required).toBe(false);
    // 「돌아가기」 · 「확정 취소」 danger, with the focus on the first (not the destructive one).
    const back = within(dialog).getByRole("button", { name: "돌아가기" });
    const confirm = within(dialog).getByRole("button", { name: "확정 취소" });
    expect(document.activeElement).toBe(back);
    expect(confirm.className).toContain("bg-danger-solid");
    expect(within(dialog).queryByRole("button", { name: /^(전체 출고|초안)/ })).toBeNull();
  });

  test("Esc and [돌아가기] close it without sending and return the focus to [확정 취소]", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await openCancel(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "확정 취소" }));

    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "돌아가기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "확정 취소" }));
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("Enter in the memo field does not send the cancel", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    const dialog = await openCancel(user);
    await user.type(within(dialog).getByRole("textbox", { name: /사유 메모/ }), "메모{Enter}");
    expect(api.apiWrite).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("the send: the version of the page, the trimmed memo, a UUID key; the dialog closes, the page shows 취소됨 with the success alert and the server's numbers", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = cancelledBody({ cancel_note: "거래처 요청으로 납기 변경" });
      return ok(current);
    });
    const dialog = await openCancel(user);
    await user.type(within(dialog).getByRole("textbox", { name: /사유 메모/ }), "  거래처 요청으로 납기 변경 ");
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));

    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    const [call] = sent();
    expect(call.path).toBe(`/api/v1/organizations/${orgId}/orders/o-1/cancel/`);
    expect(call.method ?? "POST").toBe("POST");
    expect(call.body).toEqual({ version: 5, note: "거래처 요청으로 납기 변경" });
    expect(call.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const alert = await waitFor(() => {
      const node = slot("cancel-success-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.getAttribute("role")).toBe("status");
    expect(alert.textContent).toContain("확정을 취소했습니다");
    expect(alert.textContent).toContain("예약 533개를 풀었습니다. 판매 가능 수량이 그만큼 늘었습니다.");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("주문 SO-2026-001284 취소됨");
    expect(slot("order-state-line")!.textContent).toBe("버전 6 · 확정 취소 2026-12-10 09:41 · 이하준");
    expect(slot("cancel-note-line")!.textContent).toContain("거래처 요청으로 납기 변경");
    // [확정 취소] and [전체 출고] are gone; [다시 작성] is there. The focus is on the alert.
    expect(screen.queryByRole("button", { name: "확정 취소" })).toBeNull();
    expect(screen.getByRole("button", { name: "다시 작성" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  test("an empty memo sends no memo at all", async () => {
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = cancelledBody();
      return ok(current);
    });
    const dialog = await openCancel(user);
    await user.type(within(dialog).getByRole("textbox", { name: /사유 메모/ }), "   ");
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toEqual({ version: 5 });
    await waitFor(() => expect(slot("cancel-success-alert")).not.toBeNull());
    expect(slot("cancel-note-line")).toBeNull();
  });

  test("while the request is in the air: 「취소 중」, aria-busy, the memo is read-only, and neither Esc nor [돌아가기] closes it", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: /취소 중/ }).getAttribute("aria-busy")).toBe("true"));
    expect(within(dialog).getByRole("textbox", { name: /사유 메모/ }).hasAttribute("readonly")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "돌아가기" }).getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "돌아가기" }));
    expect(screen.getByRole("dialog")).toBe(dialog);

    current = cancelledBody();
    release(ok(current));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("409 because someone shipped it first: the warning stays inside the dialog with the new state, the versions and [닫기] only; the page already shows the latest order", async () => {
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ status: "SHIPPED", version: 6, shipped_at: "2026-12-10T00:30:00Z" });
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "CONFIRMED", currentStatus: "SHIPPED", providedVersion: 5, currentVersion: 6 },
      });
    });
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));

    const panel = await waitFor(() => {
      const node = within(dialog).getByRole("alert");
      expect(node.getAttribute("data-slot")).toBe("dialog-state-conflict");
      return node;
    });
    expect(panel.textContent).toContain("주문 상태가 바뀌었습니다");
    expect(panel.textContent).toContain("다른 사용자가 이 주문을 먼저 출고했습니다. 최신 상세를 불러왔고 이미 출고된 주문은 취소할 수 없습니다. 현재 상태:");
    expect(panel.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("SHIPPED");
    expect(panel.textContent).toContain("버전 5 → 6");
    expect(panel.textContent).toContain("요청 ID req-4b81e0d2");
    expect(within(dialog).getAllByRole("button").map((button) => button.textContent).filter((text) => /닫기|돌아가기|확정 취소/.test(text ?? ""))).toEqual(["닫기"]);
    // The page behind it has read the order and shows the new state (and no cancel button).
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, hidden: true }).textContent).toBe("주문 SO-2026-001284 출고 완료"));
    expect(screen.queryByRole("button", { name: "확정 취소", hidden: true })).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(document.getElementById("page-title"));
  });

  test("409 because it was already cancelled elsewhere says so", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = cancelledBody();
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "CONFIRMED", currentStatus: "CANCELLED", providedVersion: 5, currentVersion: 6 },
      });
    });
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    const panel = await waitFor(() => within(dialog).getByRole("alert"));
    expect(panel.textContent).toContain("다른 사용자가 이 주문을 먼저 취소했습니다.");
    expect(panel.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("CANCELLED");
  });

  test("the answer is lost: the dialog closes and the page says the result is not known; [결과 확인] reads the order and finds it cancelled", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => lost);
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));

    const alert = await waitFor(() => {
      const node = slot("pending-order-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("확정 취소 결과를 아직 확인하지 못했습니다");
    // The server did cancel it: the check reads CANCELLED and does not send again.
    current = cancelledBody();
    await user.click(within(alert).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(slot("cancel-success-alert")).not.toBeNull());
    expect(api.apiWrite).toHaveBeenCalledTimes(1);
    expect(slot("pending-order-alert")).toBeNull();
  });

  test("503 STORAGE_BUSY: the dialog closes, the order is unchanged, and the alert has the focus", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => problem(503, "STORAGE_BUSY"));
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    const alert = await waitFor(() => {
      const node = slot("storage-busy-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(alert.textContent).toContain("확정 취소 요청이 처리되지 않았습니다");
    expect(alert.textContent).toContain("주문은 바뀌지 않았습니다.");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(screen.getByRole("button", { name: "확정 취소" })).toBeTruthy();
  });

  test("a server that says 403 turns the page into the access state with who may cancel", async () => {
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => problem(403, "ROLE_REQUIRED"));
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    await waitFor(() => expect(slot("access-state")).not.toBeNull());
    expect(slot("access-state")!.textContent).toContain("확정 취소는 관리자와 영업 담당만 할 수 있습니다.");
  });

  test("below 768px it is a full screen sheet: close button, two-line rows, the memo, and [돌아가기] · [확정 취소] in the bar; the focus is on [돌아가기]", async () => {
    narrowScreen();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    const dialog = await openCancel(user);
    expect(dialog.getAttribute("data-slot")).toBe("cancel-dialog");
    expect(dialog.getAttribute("data-side")).toBe("bottom");
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(dialog.textContent).not.toContain("같은 품목으로 다시 작성하면");
    const rows = within(within(dialog).getByRole("list", { name: "풀릴 예약 품목" })).getAllByRole("listitem");
    expect(rows[0].textContent).toBe("TWL-4001수건 1호360");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "돌아가기" }));
    const bar = dialog.querySelector(".bottom-bar")!;
    expect(within(bar as HTMLElement).getAllByRole("button").map((button) => (button.querySelector("[data-slot=button-label]") ?? button).textContent)).toEqual(["돌아가기", "확정 취소"]);
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("another write on the same order holds [확정 취소] and [초안 삭제], and the other way round", () => {
  test("a ship whose result is not known disables [확정 취소]", async () => {
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    api.apiWrite.mockResolvedValue(lost);
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    const dialog = await screen.findByRole("dialog", { name: "주문 전체 출고" });
    await user.click(await within(dialog).findByRole("button", { name: "전체 출고 기록" }));
    await waitFor(() => expect(slot("pending-order-alert")).not.toBeNull());
    expect((screen.getByRole("button", { name: "확정 취소" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a ship in the air disables [확정 취소]", async () => {
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    await user.click(screen.getByRole("button", { name: "전체 출고" }));
    const dialog = await screen.findByRole("dialog", { name: "주문 전체 출고" });
    await user.click(await within(dialog).findByRole("button", { name: "전체 출고 기록" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalled());
    expect(pageButton("확정 취소").disabled).toBe(true);
    release(lost);
  });

  test("a confirm in the air disables [초안 삭제] (and an unconfirmed one keeps it disabled)", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    await user.click(screen.getByRole("button", { name: "주문 확정" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "초안 삭제" }) as HTMLButtonElement).disabled).toBe(true);
    release(lost);
    await waitFor(() => expect(slot("pending-order-alert")).not.toBeNull());
    expect((screen.getByRole("button", { name: "초안 삭제" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a draft save in the air disables [초안 삭제]", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    const quantity = await screen.findByRole("textbox", { name: "1행 TWL-4001 수량" });
    await user.clear(quantity);
    await user.type(quantity, "7");
    await user.click(screen.getByRole("button", { name: "초안 저장" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalled());
    expect((screen.getByRole("button", { name: "초안 삭제" }) as HTMLButtonElement).disabled).toBe(true);
    release(lost);
  });

  test("a cancel in the air holds [전체 출고] (and its unknown result keeps it held)", async () => {
    const user = userEvent.setup();
    render(tree("ADMIN"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    const dialog = await openCancel(user);
    await user.click(within(dialog).getByRole("button", { name: "확정 취소" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalled());
    expect(pageButton("전체 출고").disabled).toBe(true);
    release(lost);
    await waitFor(() => expect(slot("pending-order-alert")).not.toBeNull());
    expect((screen.getByRole("button", { name: "전체 출고" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a delete in the air holds [주문 확정] and the editor", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    let release: (result: ApiResult) => void = () => {};
    api.apiWrite.mockImplementation(() => new Promise<ApiResult>((resolve) => (release = resolve)));
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));
    await waitFor(() => expect(api.apiWrite).toHaveBeenCalled());
    expect(pageButton("주문 확정").disabled).toBe(true);
    release(lost);
    await waitFor(() => expect(slot("pending-order-alert")).not.toBeNull());
    expect((screen.getByRole("button", { name: "주문 확정" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }) as HTMLInputElement).readOnly).toBe(true);
  });
});

describe("초안 삭제", () => {
  test("it opens an alert dialog with the numbers of the draft and the focus on [돌아가기]; [돌아가기] and Esc send nothing and return the focus to [초안 삭제]", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog", { name: "초안 SO-2026-001284를 삭제할까요?" });
    expect(dialog.textContent).toContain("삭제한 초안은 되살릴 수 없습니다. 입력한 품목 3개가 모두 사라집니다. 재고와 예약에는 영향이 없습니다.");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "돌아가기" }));
    expect(within(dialog).getByRole("button", { name: "초안 삭제" }).className).toContain("bg-danger-solid");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "초안 삭제" }));
    expect(api.apiWrite).not.toHaveBeenCalled();
  });

  test("the count in the dialog is the one on the screen: a line the person removed from the editor is not counted", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    await user.click(await screen.findByRole("button", { name: "3행 TWL-4004 삭제" }));
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("입력한 품목 2개가 모두 사라집니다.");
  });

  test("409 IDEMPOTENCY_KEY_CONFLICT on a delete leads to the order list (the deleted order has no detail)", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => problem(409, "IDEMPOTENCY_KEY_CONFLICT"));
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));
    const alert = await waitFor(() => {
      const node = slot("key-conflict-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("먼저 보낸 초안 삭제 요청과 내용이 다릅니다");
    expect(within(alert).getByRole("link", { name: "원래 요청 결과 보기" }).getAttribute("href")).toBe(`/o/${orgId}/orders`);
  });

  test("the send: DELETE with the version of the page and a UUID key; on success the toast is left for the list and the page goes to the list", async () => {
    current = draftBody({ version: 4 });
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => ok({ id: "o-1", order_no: "SO-2026-001284" }));
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const [call] = sent();
    expect(call.path).toBe(`/api/v1/organizations/${orgId}/orders/o-1/`);
    expect(call.method).toBe("DELETE");
    expect(call.body).toEqual({ version: 4 });
    expect(call.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(assign).toHaveBeenCalledWith(`/o/${orgId}/orders`);
    const note = JSON.parse(sessionStorage.getItem(arrivalToastKey)!);
    expect(note).toMatchObject({ userId, orgId, message: deleteToastMessage });
  });

  test("409 because someone confirmed it first: the warning stays in the dialog with [닫기] only and says only a cancel is possible now", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => {
      current = orderBody({ version: 4 });
      return problem(409, "ORDER_STATE_CONFLICT", {
        stateConflict: { expectedStatus: "DRAFT", currentStatus: "CONFIRMED", providedVersion: 3, currentVersion: 4 },
      });
    });
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));
    const panel = await waitFor(() => within(dialog).getByRole("alert"));
    expect(panel.textContent).toContain("다른 사용자가 이 주문을 먼저 확정했습니다. 확정된 주문은 삭제할 수 없고 확정 취소만 할 수 있습니다. 현재 상태:");
    expect(panel.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("CONFIRMED");
    expect(within(dialog).queryByRole("button", { name: "초안 삭제" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "닫기" })).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The page now shows the confirmed order with [확정 취소].
    expect(await screen.findByRole("button", { name: "확정 취소" })).toBeTruthy();
  });

  test("the answer is lost: the page says so; [결과 확인] sends the same key and body once more and a replayed 200 moves on to the list", async () => {
    current = draftBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementationOnce(async () => lost);
    await user.click(screen.getByRole("button", { name: "초안 삭제" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "초안 삭제" }));
    const alert = await waitFor(() => {
      const node = slot("pending-order-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("초안 삭제 결과를 아직 확인하지 못했습니다");
    api.apiWrite.mockImplementationOnce(async () => ok({ id: "o-1", order_no: "SO-2026-001284" }));
    await user.click(within(alert).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/orders`));
    const [first, second] = sent();
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toEqual(first.body);
    expect(second.method).toBe("DELETE");
  });
});

describe("다시 작성", () => {
  test("it creates a new draft from the lines of the cancelled order (same products and quantities, same order), leaves the toast and opens the new draft", async () => {
    current = cancelledBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    await user.click(screen.getByRole("button", { name: "다시 작성" }));

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const [call] = sent();
    expect(call.path).toBe(createUrl);
    expect(call.method ?? "POST").toBe("POST");
    expect(call.body).toEqual({
      lines: [
        { product_id: "p-1", quantity: 360 },
        { product_id: "p-3", quantity: 125 },
        { product_id: "p-4", quantity: 48 },
      ],
    });
    expect(call.idempotencyKey).toMatch(/^[0-9a-f]{8}-/);
    expect(assign).toHaveBeenCalledWith(`/o/${orgId}/orders/o-2`);
    expect(JSON.parse(sessionStorage.getItem(arrivalToastKey)!)).toMatchObject({ userId, orgId, message: rewriteToastMessage });
    // The cancelled order is not touched: no other write.
    expect(sent()).toHaveLength(1);
  });

  test("the customer of the cancelled order goes to the new draft, unless it was switched off since (then the draft has none)", async () => {
    const user = userEvent.setup();
    current = cancelledBody({ customer: { id: "c-1", name: "해든유통(가상)", is_active: true } });
    api.apiWrite.mockImplementation(async () => ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    const first = render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toMatchObject({ customer_id: "c-1" });
    first.unmount();

    sessionStorage.clear();
    api.apiWrite.mockClear();
    assign.mockClear();
    current = cancelledBody({ customer: { id: "c-3", name: "우리집 인테리어(가상)", is_active: false } });
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).not.toHaveProperty("customer_id");
  });

  test("a customer the server now refuses (400 /customer_id: switched off since the read) is dropped and the rewrite is sent once more without it, and the toast says so", async () => {
    current = cancelledBody({ customer: { id: "c-1", name: "해든유통(가상)", is_active: true } });
    const user = userEvent.setup();
    api.apiWrite
      .mockResolvedValueOnce({
        kind: "problem",
        problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/customer_id", message: "사용 안 함 거래처는 고를 수 없습니다." }] },
      } as ApiResult)
      .mockResolvedValueOnce(ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));

    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()).toHaveLength(2);
    expect(sent()[0].body).toMatchObject({ customer_id: "c-1" });
    expect(sent()[1].body).not.toHaveProperty("customer_id");
    expect(sent()[1].body).toEqual({ lines: (sent()[0].body as { lines: unknown }).lines });
    // The second request is a new request, not a replay of the refused one.
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
    expect(assign).toHaveBeenCalledWith(`/o/${orgId}/orders/o-2`);
    expect(JSON.parse(sessionStorage.getItem(arrivalToastKey)!).message).toBe(rewriteWithoutCustomerToastMessage);
  });

  test("a 400 that is not about the customer is not retried", async () => {
    current = cancelledBody({ customer: { id: "c-1", name: "해든유통(가상)", is_active: true } });
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue({
      kind: "problem",
      problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/lines/0/product_id", message: "x" }] },
    } as ApiResult);
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(assign).not.toHaveBeenCalled();
  });

  test("a failed create keeps the cancelled order as it is and tells the result (503: nothing was made)", async () => {
    current = cancelledBody();
    const user = userEvent.setup();
    render(tree("SALES"));
    await loaded();
    api.apiWrite.mockImplementation(async () => problem(503, "STORAGE_BUSY"));
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    const alert = await waitFor(() => {
      const node = slot("storage-busy-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.textContent).toContain("다시 작성 요청이 처리되지 않았습니다");
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "다시 작성" })).toBeTruthy();
  });

  test("2.0 I-1: the original order number of the cancelled order goes to the new draft (the cancel released it), with the customer", async () => {
    current = cancelledBody({ external_order_no: "ORD-20261201-0457", customer: { id: "c-1", name: "해든유통(가상)", is_active: true } });
    const user = userEvent.setup();
    api.apiWrite.mockImplementation(async () => ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()[0].body).toMatchObject({ external_order_no: "ORD-20261201-0457", customer_id: "c-1" });
    expect(JSON.parse(sessionStorage.getItem(arrivalToastKey)!).message).toBe(rewriteToastMessage);
  });

  test("the number stays on the retry that drops a customer the server refused", async () => {
    current = cancelledBody({ external_order_no: "ORD-1", customer: { id: "c-1", name: "해든유통(가상)", is_active: true } });
    const user = userEvent.setup();
    api.apiWrite
      .mockResolvedValueOnce({
        kind: "problem",
        problem: { status: 400, code: "INVALID_INPUT", requestId: "req-1", errors: [{ field: "/customer_id", message: "사용 안 함 거래처는 고를 수 없습니다." }] },
      } as ApiResult)
      .mockResolvedValueOnce(ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(sent()[1].body).toMatchObject({ external_order_no: "ORD-1" });
    expect(sent()[1].body).not.toHaveProperty("customer_id");
  });

  test("409 EXTERNAL_ORDER_NO_ALREADY_EXISTS (someone took the released number): a warning alert names the number and links to the order that has it, nothing is made", async () => {
    current = cancelledBody({ external_order_no: "ORD-20261201-0457" });
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));

    const alert = await waitFor(() => {
      const node = slot("rewrite-external-no-taken-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(alert.getAttribute("data-tone")).toBe("warning");
    expect(alert.textContent).toContain("이미 등록된 원본 주문번호입니다");
    expect(alert.textContent).toContain("ORD-20261201-0457");
    const link = within(alert).getByRole("link", { name: /기존 주문/ });
    expect(link.getAttribute("href")).toBe(`/o/${orgId}/orders/o-9`);
    expect(link.textContent).toContain("SO-2026-001279");
    expect(document.activeElement).toBe(alert);
    // No second alert for the same answer, no move, and the button is there for another try.
    expect(slot("rejected-alert")).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(sent()).toHaveLength(1);
    expect((screen.getByRole("button", { name: "다시 작성" }) as HTMLButtonElement).disabled).toBe(false);

    // [원본 주문번호 없이 다시 작성] is a new request without the number; the toast says it was left out.
    api.apiWrite.mockResolvedValue(ok(draftBody({ id: "o-2", order_no: "SO-2026-001290", version: 1 }), 201));
    await user.click(within(alert).getByRole("button", { name: "원본 주문번호 없이 다시 작성" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(`/o/${orgId}/orders/o-2`));
    expect(sent()).toHaveLength(2);
    expect(sent()[1].body).not.toHaveProperty("external_order_no");
    expect(sent()[1].idempotencyKey).not.toBe(sent()[0].idempotencyKey);
    expect(JSON.parse(sessionStorage.getItem(arrivalToastKey)!).message).toBe(rewriteWithoutExternalNoToastMessage);
  });

  test("a 409 without the existing order's id still says the number is taken, with no link", async () => {
    current = cancelledBody({ external_order_no: "ORD-1" });
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValue(problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS"));
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    const alert = await waitFor(() => {
      const node = slot("rewrite-external-no-taken-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    expect(within(alert).queryByRole("link")).toBeNull();
  });

  test("a lost answer, then [결과 확인] replays the stored 409: the same alert, no pending alert left", async () => {
    current = cancelledBody({ external_order_no: "ORD-1" });
    const user = userEvent.setup();
    api.apiWrite.mockResolvedValueOnce(lost);
    render(tree("SALES"));
    await loaded();
    await user.click(screen.getByRole("button", { name: "다시 작성" }));
    const pending = await waitFor(() => {
      const node = slot("pending-order-alert");
      expect(node).not.toBeNull();
      return node!;
    });
    api.apiWrite.mockResolvedValueOnce(
      problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-9", orderNo: "SO-2026-001279" } }),
    );
    await user.click(within(pending).getByRole("button", { name: "결과 확인" }));
    await waitFor(() => expect(slot("rewrite-external-no-taken-alert")).not.toBeNull());
    expect(slot("pending-order-alert")).toBeNull();
    expect(sent()[1].idempotencyKey).toBe(sent()[0].idempotencyKey);
  });
});

describe("the toast the next screen tells", () => {
  test("a note left for this person and organization is told once on the new draft", async () => {
    current = draftBody({ id: "o-1", version: 1 });
    saveArrivalToast(window.sessionStorage, { userId, orgId, message: rewriteToastMessage, savedAt: Date.now() });
    render(tree("SALES"));
    await loaded();
    await waitFor(() => expect(document.querySelector("[data-slot=toast]")?.textContent).toBe(rewriteToastMessage));
    expect(sessionStorage.getItem(arrivalToastKey)).toBeNull();
  });
});
