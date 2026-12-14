import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
vi.mock("@/components/inventory/receipt-form", () => ({ ReceiptForm: () => null }));
vi.mock("@/components/inventory/po-receipt-form", () => ({ PoReceiptForm: () => null }));

import { AccessState } from "@/components/access-state";
import { PoReceiptForm } from "@/components/inventory/po-receipt-form";
import { ReceiptForm } from "@/components/inventory/receipt-form";
import ReceiptNewPage, { metadata } from "./page";

async function open(role: string | null, query: Record<string, string | string[]> = {}) {
  session.getWorkspaceMembership.mockResolvedValue(role ? { organization: { id: "org-1", name: "조직", role } } : null);
  return ReceiptNewPage({ params: Promise.resolve({ orgId: "org-1" }), searchParams: Promise.resolve(query) } as never);
}

const poId = "b2c4e8a0-1f3d-4a5b-8c7d-9e0f1a2b3c4d";

beforeEach(() => session.getWorkspaceMembership.mockReset());

describe("입고 등록 페이지", () => {
  test("제목은 입고 등록이다", () => {
    expect(metadata.title).toBe("입고 등록");
  });

  test.each(["ADMIN", "WAREHOUSE"])("%s는 입력 화면을 본다", async (role) => {
    const element = await open(role);
    expect(isValidElement(element)).toBe(true);
    expect((element as { type: unknown }).type).toBe(ReceiptForm);
  });

  test("발주 id가 쿼리에 있으면(?purchase_order=) 발주 품목을 고르는 입고 화면을 본다(2.0 I-7)", async () => {
    const element = (await open("WAREHOUSE", { purchase_order: poId })) as { type: unknown; props: { purchaseOrderId: string } };
    expect(element.type).toBe(PoReceiptForm);
    expect(element.props.purchaseOrderId).toBe(poId);
  });

  test.each([["UUID가 아니다", { purchase_order: "x" }], ["여러 값이다", { purchase_order: [poId, poId] }], ["비어 있다", { purchase_order: "" }]])(
    "발주 id가 %s: 발주 없는 1.0 화면이다",
    async (_name, query) => {
      expect(((await open("ADMIN", query as never)) as { type: unknown }).type).toBe(ReceiptForm);
    },
  );

  test("SALES가 주소로 열면 403 접근 상태가 본문을 대신하고 재고 목록으로 돌아가는 링크를 준다", async () => {
    const element = (await open("SALES")) as { type: unknown; props: Record<string, string> };
    expect(element.type).toBe(AccessState);
    expect(element.props).toMatchObject({
      kind: "forbidden",
      href: "/o/org-1/inventory",
      linkLabel: "재고 목록으로 돌아가기",
      message: "입고 등록은 관리자와 창고 담당만 할 수 있습니다.",
    });
  });

  test("소속을 확인하지 못하면 아무것도 그리지 않는다(조직 밖 404는 레이아웃이 한다)", async () => {
    expect(await open(null)).toBeNull();
  });
});
