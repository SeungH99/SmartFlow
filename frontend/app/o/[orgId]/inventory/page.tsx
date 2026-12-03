import type { Metadata } from "next";
import { SessionUnavailable } from "@/components/page-ui";
import { Workspace } from "@/components/workspace";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "재고" };

export default async function InventoryPage({ params }: PageProps<"/o/[orgId]/inventory">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return <SessionUnavailable />;

  return (
    <Workspace {...membership} active="inventory" title="재고">
      <section className="work-panel" aria-labelledby="inventory-status-title">
        <div className="readiness">
          <h2 id="inventory-status-title">재고 조회 준비 중</h2>
          <p>재고 목록이 연결되면 이 화면에서 확인할 수 있습니다.</p>
        </div>
      </section>
    </Workspace>
  );
}
