import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { AccountPage } from "@/components/page-ui";
import { entryPath } from "@/lib/auth";
import { getServerSession } from "@/lib/server-session";

export const metadata: Metadata = { title: "로그인" };

export default async function LoginPage() {
  const session = await getServerSession();
  if (session.status === "active") redirect(entryPath(session.organizations));

  return (
    <AccountPage title="로그인">
      <LoginForm />
    </AccountPage>
  );
}
