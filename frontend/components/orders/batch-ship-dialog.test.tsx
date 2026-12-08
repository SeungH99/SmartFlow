import { render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import { ShellContext } from "@/components/app-shell/shell-context";
import type { ApiResult } from "@/lib/api";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";
import { BatchShipDialog } from "./batch-ship-dialog";

// 일괄 출고 확인 대화상자(SB-ERP-S05-1440-batch-ship 3번): 고른 주문이 바뀌면 다시 읽고, 읽은 주문만 보이고 보낸다.

const orgId = "org-1";
const userId = "user-1";
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const detail = (n: number) => ({
  id: `o-${n}`,
  order_no: `SO-2026-00${1280 + n}`,
  status: "CONFIRMED",
  version: 2,
  lines: [{ id: `ol-${n}`, product: { id: `p-${n}`, sku: `SKU-${n}`, name: `상품 ${n}` }, quantity: 10 * n }],
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-01T07:40:00Z",
  confirmed_at: "2026-12-01T07:40:00Z",
  shipped_at: null,
  movements_url: `/api/v1/organizations/${orgId}/stock-movements/?order_id=o-${n}`,
});
const reads = () => api.apiFetch.mock.calls.map(([path]) => String(path).replace(/.*\/orders\/(o-\d+)\/$/, "$1"));

function tree(ids: string[], onConfirm = vi.fn()): ReactNode {
  const shell = { organization: { id: orgId, name: "한빛리빙(가상)", role: "WAREHOUSE" as const }, canSwitch: false, userId, displayName: "박도윤" };
  return (
    <AuthRequiredContext.Provider value={() => {}}>
      <ShellContext.Provider value={shell}>
        <QueryProvider userId={userId} orgId={orgId}>
          <BatchShipDialog
            open
            onOpenChange={() => {}}
            ids={ids}
            summary={{ lines: ids.length, quantity: 0 }}
            sending={false}
            blocked={false}
            onConfirm={onConfirm}
            onStale={() => {}}
            onLost={() => {}}
            onCloseAutoFocus={() => {}}
          />
        </QueryProvider>
      </ShellContext.Provider>
    </AuthRequiredContext.Provider>
  );
}

beforeEach(() => {
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    const match = /\/orders\/o-(\d+)\/$/.exec(path);
    return match ? ok(detail(Number(match[1]))) : ({ kind: "problem", problem: { status: 404, code: "NOT_FOUND" } } as ApiResult);
  });
});

describe("고른 주문이 바뀌는 동안 열려 있는 대화상자", () => {
  test("제목, 표, 버튼이 모두 같은 주문을 가리키고 새로 고른 주문을 다시 읽어 그 주문만 보낸다", async () => {
    const onConfirm = vi.fn();
    const { rerender } = render(tree(["o-1", "o-2", "o-3"], onConfirm));
    const dialog = await screen.findByRole("dialog", { name: "주문 3건 전체 출고" });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "3건 출고 기록" }).hasAttribute("disabled")).toBe(false));
    // 다시 읽는 동안을 붙잡아 둔다.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const read = api.apiFetch.getMockImplementation()!;
    api.apiFetch.mockImplementation(async (path: string) => {
      await gate;
      return read(path);
    });
    rerender(tree(["o-1", "o-3"], onConfirm));
    // 바뀐 직후부터 읽는 중이라 예전 주문으로 확인할 수 없다: 버튼은 새 건수이고 막혀 있다.
    const next = await screen.findByRole("dialog", { name: "주문 2건 전체 출고" });
    expect(within(next).getByRole("button", { name: "2건 출고 기록" }).hasAttribute("disabled")).toBe(true);
    expect(within(next).queryByRole("region", { name: "출고할 주문" })).toBeNull();
    release();
    await waitFor(() => expect(within(next).getByRole("button", { name: "2건 출고 기록" }).hasAttribute("disabled")).toBe(false));
    const rows = within(next).getAllByRole("row").slice(1).map((row) => row.querySelector("td")!.textContent);
    expect(rows).toEqual(["SO-2026-001281", "SO-2026-001283"]);
    expect(next.textContent).toContain("품목 2개 · 총 40개");
    within(next).getByRole("button", { name: "2건 출고 기록" }).click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].map((order: { id: string }) => order.id)).toEqual(["o-1", "o-3"]);
    // 처음 3건과 바뀐 뒤 2건을 각각 읽었다.
    expect(reads().filter((id) => id === "o-1")).toHaveLength(2);
  });

  test("고른 주문이 하나도 없으면 읽지 않고 기록 버튼은 막혀 있다", async () => {
    render(tree([]));
    const dialog = await screen.findByRole("dialog");
    expect(api.apiFetch).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "0건 출고 기록" }).hasAttribute("disabled")).toBe(true);
  });
});
