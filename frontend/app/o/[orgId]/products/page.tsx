import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccessState } from "@/components/access-state";
import { ProductsScreen, type ProductsInitialRead } from "@/components/products/products-screen";
import { canManageProducts, ordersPath } from "@/lib/auth";
import { parseProductPage } from "@/lib/erp";
import { isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { productListSchema, productsListHref, productsListPath } from "@/lib/products";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "상품" };

// 상품(ERP-S10, 화면정의서, SB-ERP-S10-*). 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// 관리자가 아니면 403 ROLE_REQUIRED 접근 상태가 본문을 대신하고 주문 목록으로 돌아가는 링크를 준다(SB-09-3). 서버가 쓰기를 같은 역할로
// 막으므로 이 검사는 화면의 안내일 뿐이고 권한은 서버가 정한다.
// 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20). 주소의 q, status, cursor가 목록 상태이고, API가 주소의 cursor를 400으로 거절하면
// cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143).
export default async function ProductsPage({ params, searchParams }: PageProps<"/o/[orgId]/products">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  if (!canManageProducts(membership.organization.role)) {
    return (
      <AccessState
        kind="forbidden"
        href={ordersPath(membership.organization)}
        linkLabel="주문 목록으로 돌아가기"
        message="상품 등록과 수정은 관리자만 할 수 있습니다."
      />
    );
  }

  const query = await searchParams;
  const initialState = parseListQuery(productListSchema, query);
  const result = await serverRead(productsListPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    const path = productsListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: ProductsInitialRead;
  if (result.kind === "success") {
    const page = parseProductPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <ProductsScreen initialState={initialState} initial={initial} />;
}
