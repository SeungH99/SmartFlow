import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SessionUnavailable } from "@/components/page-ui";
import { Workspace } from "@/components/workspace";
import { ordersPath } from "@/lib/auth";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "주문" };

export default async function OrdersPage({ params, searchParams }: PageProps<"/o/[orgId]/orders">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return <SessionUnavailable />;

  const warehouse = membership.organization.role === "WAREHOUSE";
  if (warehouse && (await searchParams).status !== "CONFIRMED") redirect(ordersPath(membership.organization));

  return (
    <Workspace {...membership} active="orders" title="주문">
      <section className="work-panel" aria-labelledby="order-list-title">
        <div className="work-panel-header">
          <h2 id="order-list-title">주문 목록</h2>
          {warehouse && <p className="status-filter">상태 <span>확정</span></p>}
        </div>
        <div className="readiness">
          <p>주문 조회 준비 중</p>
          <p>주문 목록이 연결되면 이 화면에서 확인할 수 있습니다.</p>
        </div>
      </section>
    </Workspace>
  );
}
