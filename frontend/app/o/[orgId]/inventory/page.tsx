import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { InventoryScreen, type InitialRead } from "@/components/inventory/inventory-screen";
import { parseStockBalancePage } from "@/lib/erp";
import { stockBalancesPath, stockListPath } from "@/lib/inventory";
import { inventoryListSchema, isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "재고" };

// 재고 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20, G16). 주소의 sku, stock_state, cursor가 목록 상태다(G12).
// API가 주소의 cursor를 400으로 거절하면(오래된 링크, 바뀐 값) 오류 화면 대신 cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143).
// ?product= 는 입고 등록(S04)에서 돌아올 때의 행 선택이다(G11). 읽기가 실패하면 목록 오류 상태로 시작한다.
// 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 같은 요청의 세션 읽기는 한 번이다(getServerSession의 cache).
export default async function InventoryPage({ params, searchParams }: PageProps<"/o/[orgId]/inventory">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const query = await searchParams;
  const initialState = parseListQuery(inventoryListSchema, query);
  const product = typeof query.product === "string" ? query.product : Array.isArray(query.product) ? query.product[0] : undefined;

  const result = await serverRead(stockBalancesPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    redirect(rest ? `${stockListPath(orgId)}?${rest}` : stockListPath(orgId));
  }
  const at = Date.now();
  let initial: InitialRead;
  if (result.kind === "success") {
    const page = parseStockBalancePage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <InventoryScreen initialState={initialState} initial={initial} productId={product ?? null} />;
}
