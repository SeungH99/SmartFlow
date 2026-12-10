import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DashboardScreen, type InitialRead } from "@/components/dashboard/dashboard-screen";
import { dashboardApiPath, isPeriodValue, parseDashboard, parsePeriod } from "@/lib/dashboard";
import { serverRead } from "@/lib/server-read";
import { getWorkspaceMembership } from "@/lib/server-session";

export const metadata: Metadata = { title: "대시보드" };

// 대시보드(ERP-S09)의 첫 읽기는 서버가 쿠키를 넘겨 한다(D20). 주소의 ?period=30|90이 기간이다. 없으면 30이고, 다른 값은 오류로 보이지 않고
// period 없는 주소로 보낸다(SB-ERP-S09 4번). 읽기가 실패하면 화면이 같은 요청을 한 번 더 해 보고, 그래도 안 되면 오류 상태로 시작한다.
// 셸(내비게이션, 세션과 소속 확인)은 ../layout.tsx가 그린다.
export default async function DashboardPage({ params, searchParams }: PageProps<"/o/[orgId]/dashboard">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return null;

  const { period: rawPeriod } = await searchParams;
  const raw = Array.isArray(rawPeriod) ? rawPeriod[0] : rawPeriod;
  if (raw !== undefined && !isPeriodValue(raw)) redirect(`/o/${encodeURIComponent(orgId)}/dashboard`);
  const period = parsePeriod(raw);

  const result = await serverRead(dashboardApiPath(orgId, period));
  const money = membership.organization.role !== "WAREHOUSE";
  const at = Date.now();
  const initial: InitialRead = {
    at,
    data: result.kind === "success" ? parseDashboard(result.data, money) : null,
  };
  return <DashboardScreen initialPeriod={period} initial={initial} />;
}
