import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { OrdersScreen, type OrdersInitialRead } from "@/components/orders/orders-screen";
import { ordersPath } from "@/lib/auth";
import { parseOrderPage } from "@/lib/erp";
import { isCursorRejected, orderListSchema, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { ordersListHref, ordersListPath } from "@/lib/orders";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "주문" };

// 주문 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20, G16). 주소의 status, q, cursor가 목록 상태다(G12).
// API가 주소의 cursor를 400으로 거절하면(오래된 링크, 바뀐 값) 오류 화면 대신 cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143).
// 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 같은 요청의 세션 읽기는 한 번이다(getServerSession의 cache).
export default async function OrdersPage({ params, searchParams }: PageProps<"/o/[orgId]/orders">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const role = membership.organization.role;
  const query = await searchParams;
  // The address is the source of truth (G12): a reload keeps whatever status it names (ALL, DRAFT, SHIPPED, CONFIRMED,PARTIALLY_SHIPPED, ...). Only a
  // bare address gets the role's first filter. A name that is not a status falls back in the list schema, not here.
  // WAREHOUSE's first filter is 출고 대기, CONFIRMED,PARTIALLY_SHIPPED (G13, 2.0 I-4), and the schema's fallback gives it to a status the list does not know too.
  // The other parameters of the address (q, cursor) go with the redirect, so a reload of a bare address keeps them.
  if (role === "WAREHOUSE" && query.status === undefined) {
    const rest = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      const first = Array.isArray(value) ? value[0] : value;
      if (first !== undefined) rest.set(name, first);
    }
    const base = ordersPath(membership.organization);
    const others = rest.toString();
    redirect(others ? `${base}&${others}` : base);
  }

  const initialState = parseListQuery(orderListSchema(role), query);
  const result = await serverRead(ordersListPath(orgId, role, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    // A WAREHOUSE address always has its status here (the redirect above), so it is in `rest`.
    const path = ordersListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: OrdersInitialRead;
  if (result.kind === "success") {
    const page = parseOrderPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <OrdersScreen initialState={initialState} initial={initial} />;
}
