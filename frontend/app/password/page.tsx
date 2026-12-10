import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogoutButton } from "@/components/logout-button";
import { PasswordForm } from "@/components/password-form";
import { PreventSessionSnapshot } from "@/components/navigation-focus";
import { AccountPage, SessionUnavailable } from "@/components/page-ui";
import { entryPath } from "@/lib/auth";
import { getServerSession } from "@/lib/server-session";

export const metadata: Metadata = { title: "비밀번호 변경" };

// 비밀번호 변경(ERP-S13, 화면정의서, SB-ERP-S13-1440·-390). 조직 주소 밖에 둔다: 임시 비밀번호 사용자는 조직을 고르기 전에도 온다.
// 임시 비밀번호 사용자만 이 화면을 쓴다. 평소 사용자가 주소로 들어오면 첫 화면으로 보낸다. 셸(SideNav)은 그리지 않고 머리의 [로그아웃]만 둔다
// (로그아웃은 서버가 허용한다, D7).
export default async function PasswordPage() {
  const session = await getServerSession();
  if (session.status === "signed-out") redirect("/login");
  if (session.status !== "active") return <SessionUnavailable />;
  if (!session.mustChangePassword) redirect(entryPath(session.organizations));

  return (
    <AccountPage title="비밀번호 변경" actions={<LogoutButton floatingAlert />}>
      <PreventSessionSnapshot />
      <PasswordForm />
    </AccountPage>
  );
}
