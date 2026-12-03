import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogoutButton } from "@/components/logout-button";
import { PreventSessionSnapshot } from "@/components/navigation-focus";
import { OrganizationForm } from "@/components/organization-form";
import { AccountPage, SessionUnavailable } from "@/components/page-ui";
import { ordersPath } from "@/lib/auth";
import { getServerSession } from "@/lib/server-session";

export const metadata: Metadata = { title: "조직 선택" };

export default async function OrganizationsPage({ searchParams }: PageProps<"/organizations">) {
  const session = await getServerSession();
  if (session.status === "signed-out") redirect("/login");
  if (session.status !== "active") return <SessionUnavailable />;
  const { organizations } = session;
  if (organizations.length === 1) redirect(ordersPath(organizations[0]));

  const { from, view } = await searchParams;
  const previous = organizations.find(({ id }) => id === from);
  const cancelPath = previous && (view === "inventory"
    ? `/o/${encodeURIComponent(previous.id)}/inventory`
    : ordersPath(previous));

  return (
    <AccountPage title="조직 선택" actions={<LogoutButton />}>
      <PreventSessionSnapshot />
      {organizations.length > 0 ? (
        <OrganizationForm organizations={organizations} cancelPath={cancelPath} />
      ) : (
        <p>이 계정으로 접근할 수 있는 조직이 없습니다. 소속이 필요하면 조직 관리자에게 문의하세요.</p>
      )}
    </AccountPage>
  );
}
