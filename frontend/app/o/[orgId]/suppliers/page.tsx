import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SuppliersScreen, type SuppliersInitialRead } from "@/components/purchasing/suppliers-screen";
import { parseSupplierPage } from "@/lib/erp";
import { isCursorRejected, parseListQuery, queryWithoutCursor } from "@/lib/list-query";
import { supplierListSchema, suppliersListHref, suppliersListPath } from "@/lib/purchasing";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "공급처" };

// 공급처(ERP-S14, 화면정의서, SB-ERP-S14-*). 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// 읽기는 세 역할이다. 쓰기(등록, 수정)는 관리자와 창고 담당이고 영업 담당에게는 쓰기 버튼이 없다(화면이 정하고, 서버가 403으로 한 번 더 막는다).
// 목록의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20). 주소의 q, cursor가 목록 상태이고, API가 주소의 cursor를 400으로 거절하면
// cursor를 뺀 주소로 보내 첫 쪽을 연다(Decisions 143).
export default async function SuppliersPage({ params, searchParams }: PageProps<"/o/[orgId]/suppliers">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const query = await searchParams;
  const initialState = parseListQuery(supplierListSchema, query);
  const result = await serverRead(suppliersListPath(orgId, initialState));
  if (result.kind === "problem" && initialState.cursor !== null && isCursorRejected(result.problem)) {
    const rest = queryWithoutCursor(query);
    const path = suppliersListHref(orgId);
    redirect(rest ? `${path}?${rest}` : path);
  }
  const at = Date.now();
  let initial: SuppliersInitialRead;
  if (result.kind === "success") {
    const page = parseSupplierPage(result.data);
    initial = page ? { at, page, failure: null } : { at, page: null, failure: { kind: "shape" } };
  } else if (result.kind === "problem") {
    initial = { at, page: null, failure: { kind: "problem", problem: result.problem } };
  } else {
    initial = { at, page: null, failure: { kind: "unavailable" } };
  }

  return <SuppliersScreen initialState={initialState} initial={initial} />;
}
