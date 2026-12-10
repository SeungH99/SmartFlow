import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogoutButton } from "@/components/logout-button";
import { PreventSessionSnapshot } from "@/components/navigation-focus";
import { OrganizationForm } from "@/components/organization-form";
import { OrganizationsUnavailable } from "@/components/organizations-unavailable";
import { AccountPage } from "@/components/page-ui";
import { dashboardPath, ordersPath, passwordPath } from "@/lib/auth";
import { getServerSession } from "@/lib/server-session";

export const metadata: Metadata = { title: "조직 선택" };

export default async function OrganizationsPage({ searchParams }: PageProps<"/organizations">) {
  const session = await getServerSession();
  if (session.status === "signed-out") redirect("/login");
  if (session.status !== "active") return <OrganizationsUnavailable requestId={session.requestId} />;
  if (session.mustChangePassword) redirect(passwordPath);
  const { organizations } = session;
  if (organizations.length === 1) redirect(dashboardPath(organizations[0]));

  const { from, view } = await searchParams;
  const previous = organizations.find(({ id }) => id === from);
  const cancelPath = previous && (view === "inventory"
    ? `/o/${encodeURIComponent(previous.id)}/inventory`
    : view === "dashboard"
      ? dashboardPath(previous)
      : ordersPath(previous));

  return (
    <AccountPage title="조직 선택" actions={<LogoutButton floatingAlert />}
      backHref={cancelPath && `${cancelPath}#switch-organization`}>
      <PreventSessionSnapshot />
      {organizations.length > 0 ? (
        <OrganizationForm organizations={organizations} />
      ) : (
        <div className="grid gap-2">
          <p className="text-panel-title text-strong">접근할 수 있는 조직이 없습니다</p>
          <p className="text-muted">관리자에게 소속 추가를 요청하세요.</p>
        </div>
      )}
    </AccountPage>
  );
}
