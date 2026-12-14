import type { Metadata } from "next";
import { PurchaseOrderNewPage } from "@/components/purchasing/purchase-order-detail";
import { parseUuidParam } from "@/lib/purchasing";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "발주 작성" };

// 발주 작성(ERP-S16, 화면정의서). 셸은 ../../layout.tsx가 그린다. 쓰기는 관리자와 창고 담당이고, 영업 담당이 주소로 열면 403 접근 상태가 본문을 대신한다
// (화면의 안내일 뿐이고 서버가 쓰기를 같은 역할로 막는다). `?from={발주 id}`는 취소된 발주의 [다시 작성]이다: 그 발주의 공급처와 품목으로 새 초안을 채운다(새 API 없음).
export default async function PurchaseOrderNew({ params, searchParams }: PageProps<"/o/[orgId]/purchase-orders/new">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;
  const query = await searchParams;
  const from = Array.isArray(query.from) ? query.from[0] : query.from;
  return <PurchaseOrderNewPage fromId={parseUuidParam(from)} />;
}
