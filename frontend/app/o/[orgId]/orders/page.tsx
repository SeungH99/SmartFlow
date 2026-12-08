import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHead } from "@/components/app-shell/page-head";
import { ordersPath } from "@/lib/auth";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "주문" };

// 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다. 같은 요청의 세션 읽기는 한 번이다(getServerSession의 cache).
export default async function OrdersPage({ params, searchParams }: PageProps<"/o/[orgId]/orders">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const warehouse = membership.organization.role === "WAREHOUSE";
  // The address is the source of truth (G12): a reload keeps whatever status it names (ALL, DRAFT, SHIPPED, ...). Only a
  // bare address gets the role's first filter. A name that is not a status falls back in the list schema, not here.
  const { status } = await searchParams;
  if (warehouse && status === undefined) redirect(ordersPath(membership.organization));

  return (
    <>
      <PageHead title="주문" />
      <section className="work-panel" aria-labelledby="order-list-title">
        <div className="work-panel-header">
          <h2 id="order-list-title">주문 목록</h2>
          {warehouse && status === "CONFIRMED" && <p className="status-filter">상태 <span>확정</span></p>}
        </div>
        <div className="readiness">
          <p>주문 조회 준비 중</p>
          <p>주문 목록이 연결되면 이 화면에서 확인할 수 있습니다.</p>
        </div>
      </section>
    </>
  );
}
