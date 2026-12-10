import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccessState } from "@/components/access-state";
import { CustomersScreen, type CustomersInitialRead } from "@/components/customers/customers-screen";
import { canManageCustomers, ordersPath } from "@/lib/auth";
import { customerListSchema, customersListHref, customersListPath } from "@/lib/customers";
import { parseCustomerPage } from "@/lib/erp";
import { isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "거래처" };

// 거래처(ERP-S11, 화면정의서, SB-ERP-S11-*). 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// 관리자와 영업 담당이 아니면 403 ROLE_REQUIRED 접근 상태가 본문을 대신하고 주문 목록으로 돌아가는 링크를 준다(SB-09-3). 서버가 쓰기를 같은
// 역할로 막으므로 이 검사는 화면의 안내일 뿐이고 권한은 서버가 정한다.
// 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20). 주소의 q, cursor가 목록 상태이고, API가 주소의 cursor를 400으로 거절하면
// cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143).
export default async function CustomersPage({ params, searchParams }: PageProps<"/o/[orgId]/customers">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  if (!canManageCustomers(membership.organization.role)) {
    return (
      <AccessState
        kind="forbidden"
        href={ordersPath(membership.organization)}
        linkLabel="주문 목록으로 돌아가기"
        message="거래처 등록과 수정은 관리자와 영업 담당만 할 수 있습니다."
      />
    );
  }

  const query = await searchParams;
  const initialState = parseListQuery(customerListSchema, query);
  const result = await serverRead(customersListPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    const path = customersListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: CustomersInitialRead;
  if (result.kind === "success") {
    const page = parseCustomerPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <CustomersScreen initialState={initialState} initial={initial} />;
}
