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
import type { Page, StockBalance } from "@/lib/erp";
import { inventoryListSchema, parseListQuery } from "@/lib/list-query";
import { QueryProvider } from "@/lib/query";
import { InventoryScreen } from "./inventory-screen";

// 2.0 I-10 on ERP-S03 (SB-ERP-S03-1440-lowstock 2번, -390-lowstock 2번): [엑셀로 내보내기] in the page head for every role, next to [입고 등록] (ADMIN, WAREHOUSE),
// the list's filters in the request, and below 768px two full-width buttons under the head.

const orgId = "org-1";
const row: StockBalance = {
  product: { id: "p-1", sku: "TWL-4001", name: "수건 1호" },
  onHand: 100,
  reserved: 10,
  available: 90,
  updatedAt: "2026-12-08T05:00:00Z",
  isActive: true,
  defaultPrice: null,
  defaultCost: null,
  safetyStock: 0,
  isLowStock: false,
};
const page: Page<StockBalance> = { count: 1, nextCursor: null, previousCursor: null, results: [row] };

function screenFor(role: Role, search = "") {
  window.history.replaceState(null, "", `/o/${orgId}/inventory${search}`);
  const initialState = parseListQuery(inventoryListSchema, Object.fromEntries(new URLSearchParams(search)));
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role }, canSwitch: false, userId: "u-1", displayName: "박도윤" };
  return render(
    <ShellContext.Provider value={shell}>
      <QueryProvider userId="u-1" orgId={orgId}>
        <ToastProvider>
          <InventoryScreen initialState={initialState} initial={{ at: Date.UTC(2026, 11, 8, 5, 0, 0), page, failure: null }} productId={null} />
        </ToastProvider>
      </QueryProvider>
    </ShellContext.Provider>,
  );
}

function narrow() {
  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  availableRoutes.receipts = true;
  localStorage.clear();
  sessionStorage.clear();
  api.apiFetch.mockReset();
  api.apiDownload.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:virtual");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const head = () => document.querySelector<HTMLElement>("[data-slot=page-head]")!;
// The accessible names of the head's buttons and links, left to right (the busy label sits in the button hidden, so the name is the resting label).
const names = () => Array.from(head().querySelectorAll("button, a")).map((node) => (node.querySelector("[data-slot=button-label]:not([aria-hidden])") ?? node).textContent?.trim());

describe("ERP-S03 export", () => {
  test.each<Role>(["ADMIN", "WAREHOUSE"])("%s: the head holds [엑셀로 내보내기] then the accent [입고 등록]", (role) => {
    screenFor(role);
    expect(names()).toEqual(["엑셀로 내보내기", "입고 등록"]);
  });

  test("SALES has [엑셀로 내보내기] only (no 입고 등록)", () => {
    screenFor("SALES");
    expect(names()).toEqual(["엑셀로 내보내기"]);
  });

  test("the request carries the list's filters as they are now and no cursor or page size", async () => {
    api.apiDownload.mockResolvedValue({ kind: "success", blob: new Blob(["x"]), fileName: "재고_1.xlsx" } satisfies DownloadResult);
    screenFor("ADMIN", "?sku=twl&stock_state=AVAILABLE&low_stock=1");

    await userEvent.click(screen.getByRole("button", { name: "엑셀로 내보내기" }));

    await waitFor(() => expect(api.apiDownload).toHaveBeenCalledTimes(1));
    expect(api.apiDownload.mock.calls[0][0]).toBe("/api/v1/organizations/org-1/stock-balances/export/?sku=twl&stock_state=AVAILABLE&low_stock=1");
  });

  test("a failure shows the S03 sentence under the page head and keeps the filter", async () => {
    api.apiDownload.mockResolvedValue({ kind: "unavailable" } satisfies DownloadResult);
    screenFor("ADMIN", "?sku=twl");

    await userEvent.click(screen.getByRole("button", { name: "엑셀로 내보내기" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("내보내기에 실패했습니다");
    expect(alert.textContent).toContain("파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.");
    expect(head().compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(window.location.search).toBe("?sku=twl");
  });

  test("below 768px: two full-width buttons under the head, the accent one first", () => {
    narrow();
    screenFor("ADMIN");
    expect(within(head()).queryByRole("button", { name: "엑셀로 내보내기" })).toBeNull();
    const exportButton = screen.getByRole("button", { name: "엑셀로 내보내기" });
    const receipt = screen.getByRole("link", { name: "입고 등록" });
    expect(exportButton.className).toContain("w-full");
    expect(receipt.className).toContain("w-full");
    expect(receipt.compareDocumentPosition(exportButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
