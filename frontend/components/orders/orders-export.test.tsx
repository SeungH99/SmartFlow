import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiWrite: vi.fn(), apiDownload: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { availableRoutes } from "@/components/app-shell/nav-model";
import { ShellContext } from "@/components/app-shell/shell-context";
import { ToastProvider } from "@/components/ui/toast";
import type { DownloadResult } from "@/lib/api";
import type { Role } from "@/lib/auth";
import type { OrderSummary, Page } from "@/lib/erp";
import { orderListSchema, parseListQuery } from "@/lib/list-query";
import { QueryProvider } from "@/lib/query";
import { OrdersScreen } from "./orders-screen";

// 2.0 I-10 on ERP-S05 (SB-ERP-S05-1440-external 2번, -390-external 2번): [엑셀로 내보내기] in the page head for every role, next to [주문 초안 작성] (ADMIN, SALES),
// the search and the status of the list in the request (WAREHOUSE's 출고 대기 too), and below 768px two full-width buttons under the head.

const orgId = "org-1";
const order: OrderSummary = {
  id: "o-1",
  orderNo: "SO-2026-001281",
  status: "CONFIRMED",
  updatedAt: "2026-12-03T05:31:00Z",
  customer: null,
  externalOrderNo: null,
  lineCount: 1,
  firstProductName: "무광 접시 26cm 화이트",
  totalQuantity: 12,
};
const page: Page<OrderSummary> = { count: 1, nextCursor: null, previousCursor: null, results: [order] };

function screenFor(role: Role, search = "") {
  window.history.replaceState(null, "", `/o/${orgId}/orders${search}`);
  const initialState = parseListQuery(orderListSchema(role), Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId: "u-1", displayName: "박도윤" };
  return render(
    <ShellContext.Provider value={shell}>
      <QueryProvider userId="u-1" orgId={orgId}>
        <ToastProvider>
          <OrdersScreen initialState={initialState} initial={{ at: Date.UTC(2026, 11, 3, 5, 31, 0), page, failure: null }} />
        </ToastProvider>
      </QueryProvider>
    </ShellContext.Provider>,
  );
}

function narrow() {
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  availableRoutes.ordersNew = true;
  availableRoutes.orderDetail = true;
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiDownload.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:virtual");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  availableRoutes.orderDetail = false;
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const head = () => document.querySelector<HTMLElement>("[data-slot=page-head]")!;
// The accessible names of the head's buttons and links, left to right (the busy label sits in the button hidden, so the name is the resting label).
const names = () => Array.from(head().querySelectorAll("button, a")).map((node) => (node.querySelector("[data-slot=button-label]:not([aria-hidden])") ?? node).textContent?.trim());

describe("ERP-S05 export", () => {
  test.each<Role>(["ADMIN", "SALES"])("%s: the head holds [엑셀로 내보내기] then the accent [주문 초안 작성]", (role) => {
    screenFor(role);
    expect(names()).toEqual(["엑셀로 내보내기", "주문 초안 작성"]);
  });

  test("WAREHOUSE has [엑셀로 내보내기] only", () => {
    screenFor("WAREHOUSE", "?status=CONFIRMED%2CPARTIALLY_SHIPPED");
    expect(names()).toEqual(["엑셀로 내보내기"]);
  });

  test("the request carries the search and the status as they are now, no cursor or page size", async () => {
    api.apiDownload.mockResolvedValue({ kind: "success", blob: new Blob(["x"]), fileName: "주문_1.xlsx" } satisfies DownloadResult);
    screenFor("SALES", "?q=so-12&status=SHIPPED&cursor=abc");

    await userEvent.click(screen.getByRole("button", { name: "엑셀로 내보내기" }));

    await waitFor(() => expect(api.apiDownload).toHaveBeenCalledTimes(1));
    expect(api.apiDownload.mock.calls[0][0]).toBe("/api/v1/organizations/org-1/orders/export/?q=so-12&status=SHIPPED");
  });

  test("a failure shows the S05 sentence under the page head", async () => {
    api.apiDownload.mockResolvedValue({ kind: "unavailable" } satisfies DownloadResult);
    screenFor("ADMIN");

    await userEvent.click(screen.getByRole("button", { name: "엑셀로 내보내기" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("내보내기에 실패했습니다");
    expect(alert.textContent).toContain("파일을 만들지 못했습니다. 필터는 그대로입니다.");
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
  });

  test("below 768px: two full-width buttons under the head, the accent one first", () => {
    narrow();
    screenFor("ADMIN");
    const exportButton = screen.getByRole("button", { name: "엑셀로 내보내기" });
    const create = screen.getByRole("link", { name: "주문 초안 작성" });
    expect(exportButton.className).toContain("w-full");
    expect(create.className).toContain("w-full");
    expect(create.compareDocumentPosition(exportButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(head()).queryByRole("button", { name: "엑셀로 내보내기" })).toBeNull();
  });
});
