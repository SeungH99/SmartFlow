import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccessState } from "@/components/access-state";
import { MembersScreen, type MembersInitialRead } from "@/components/members/members-screen";
import { canManageMembers, ordersPath } from "@/lib/auth";
import { parseMemberPage } from "@/lib/erp";
import { isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { memberListSchema, membersListHref, membersListPath } from "@/lib/members";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "구성원" };

// 구성원(ERP-S12, 화면정의서, SB-ERP-S12-*). 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// 관리자가 아니면 403 ROLE_REQUIRED 접근 상태가 본문을 대신하고 주문 목록으로 돌아가는 링크를 준다(SB-09-3, SB-ERP-S12-1440 1번).
// 서버가 모든 요청을 같은 역할로 막으므로 이 검사는 화면의 안내일 뿐이다. 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20).
export default async function MembersPage({ params, searchParams }: PageProps<"/o/[orgId]/members">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  if (!canManageMembers(membership.organization.role)) {
    return (
      <AccessState
        kind="forbidden"
        href={ordersPath(membership.organization)}
        linkLabel="주문 목록으로 돌아가기"
        message="구성원 관리는 관리자만 할 수 있습니다."
      />
    );
  }

  const query = await searchParams;
  const initialState = parseListQuery(memberListSchema, query);
  const result = await serverRead(membersListPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    const path = membersListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: MembersInitialRead;
  if (result.kind === "success") {
    const page = parseMemberPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <MembersScreen initialState={initialState} initial={initial} />;
}
