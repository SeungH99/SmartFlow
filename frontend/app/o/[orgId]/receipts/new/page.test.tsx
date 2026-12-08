import { isValidElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const session = vi.hoisted(() => ({ getWorkspaceMembership: vi.fn() }));
vi.mock("@/lib/server-session", () => session);
vi.mock("@/components/inventory/receipt-form", () => ({ ReceiptForm: () => null }));

import { AccessState } from "@/components/access-state";
import { ReceiptForm } from "@/components/inventory/receipt-form";
import ReceiptNewPage, { metadata } from "./page";

async function open(role: string | null) {
  session.getWorkspaceMembership.mockResolvedValue(role ? { organization: { id: "org-1", name: "조직", role } } : null);
  return ReceiptNewPage({ params: Promise.resolve({ orgId: "org-1" }) } as never);
}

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
