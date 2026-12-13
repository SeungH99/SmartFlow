import type { Metadata } from "next";
import { PurchaseOrderDetailPage } from "@/components/purchasing/purchase-order-detail";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "발주 상세" };

// 발주 작성·상세(ERP-S16, 화면정의서). 셸은 ../../layout.tsx가 그린다. 발주는 브라우저가 읽는다. 없는 발주와 범위 밖의 발주는 404 접근 상태다.
// 모든 역할이 열 수 있고, 어떤 버튼이 있는지는 상태와 역할이 정한다(권한은 서버가 쓰기에서 다시 막는다).
export default async function PurchaseOrderPage({ params }: PageProps<"/o/[orgId]/purchase-orders/[poId]">) {
  const { orgId, poId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;
  return <PurchaseOrderDetailPage poId={poId} />;
}
