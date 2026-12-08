import type { Metadata } from "next";
import { AccessState } from "@/components/access-state";
import { ReceiptForm } from "@/components/inventory/receipt-form";
import { canRegisterReceipt } from "@/lib/auth";
import { stockListPath } from "@/lib/inventory";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "입고 등록" };

// 입고 등록(ERP-S04, 화면정의서). 셸(내비게이션, 세션과 소속 확인)은 ../../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// SALES가 주소로 직접 열면 403 ROLE_REQUIRED 접근 상태가 본문을 대신하고 재고 목록으로 돌아가는 링크를 준다(SB-09-3 1번).
// 서버가 쓰기를 같은 역할로 막으므로 이 검사는 화면의 안내일 뿐이고 권한은 서버가 정한다.
export default async function ReceiptNewPage({ params }: PageProps<"/o/[orgId]/receipts/new">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  if (!canRegisterReceipt(membership.organization.role)) {
    return (
      <AccessState
        kind="forbidden"
        href={stockListPath(orgId)}
        linkLabel="재고 목록으로 돌아가기"
        message="입고 등록은 관리자와 창고 담당만 할 수 있습니다."
      />
    );
  }
  return <ReceiptForm />;
}
