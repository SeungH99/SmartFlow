import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PurchaseOrdersScreen, type PurchaseOrdersInitialRead } from "@/components/purchasing/purchase-orders-screen";
import { parsePurchaseOrderPage } from "@/lib/erp";
import { isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { purchaseOrderListSchema, purchaseOrdersListHref, purchaseOrdersListPath } from "@/lib/purchasing";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "발주" };

// 발주 목록(ERP-S15, 화면정의서, SB-ERP-S15-*)의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20). 주소의 status, q, cursor가 목록 상태다(G12).
// API가 주소의 cursor를 400으로 거절하면 cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143). 읽기는 세 역할이다.
export default async function PurchaseOrdersPage({ params, searchParams }: PageProps<"/o/[orgId]/purchase-orders">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const query = await searchParams;
  const initialState = parseListQuery(purchaseOrderListSchema, query);
  const result = await serverRead(purchaseOrdersListPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    const path = purchaseOrdersListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: PurchaseOrdersInitialRead;
  if (result.kind === "success") {
    const page = parsePurchaseOrderPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <PurchaseOrdersScreen initialState={initialState} initial={initial} />;
}
