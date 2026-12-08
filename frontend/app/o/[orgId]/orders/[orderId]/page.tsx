import type { Metadata } from "next";
import { OrderDetail } from "@/components/orders/order-detail";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "주문 상세" };

// 주문 상세·수정(ERP-S07, 화면정의서). 셸(내비게이션, 세션과 소속 확인)은 ../../layout.tsx가 그린다. 조직 밖은 거기서 404다.
// 주문은 브라우저가 읽는다(주문과 이력은 따로 읽고, 둘 중 하나만 실패해도 다른 쪽은 그대로다). 없는 주문과 범위 밖의 주문은
// 404 접근 상태다. 모든 역할이 열 수 있고, 어떤 버튼이 있는지는 상태와 역할이 정한다(권한은 서버가 쓰기에서 다시 막는다).
// [전체 출고]는 같은 경로 위에 ERP-S08 대화상자를 연다(별도 주소 없음, 화면정의서 ERP-S08).
export default async function OrderDetailPage({ params }: PageProps<"/o/[orgId]/orders/[orderId]">) {
  const { orgId, orderId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;
  return <OrderDetail orderId={orderId} />;
}
