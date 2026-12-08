import type { Metadata } from "next";
import { PageHead } from "@/components/app-shell/page-head";

export const metadata: Metadata = { title: "재고" };

// 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다.
export default function InventoryPage() {
  return (
    <>
      <PageHead title="재고" />
      <section className="work-panel" aria-labelledby="inventory-status-title">
        <div className="readiness">
          <h2 id="inventory-status-title">재고 조회 준비 중</h2>
          <p>재고 목록이 연결되면 이 화면에서 확인할 수 있습니다.</p>
        </div>
      </section>
    </>
  );
}
