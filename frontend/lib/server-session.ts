import { cache } from "react";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/auth";

// 레이아웃(셸)과 페이지가 같은 요청 안에서 세션을 두 번 읽지 않도록 한 번만 읽는다.
export const getServerSession = cache(async () => {
  const origin = process.env.BACKEND_INTERNAL_URL ?? "http://127.0.0.1:8000";
  const session = (await cookies()).get("sessionid");
  const cookie = session ? `sessionid=${encodeURIComponent(session.value)}` : undefined;
  return readSession({ origin, cookie });
});

export async function getWorkspaceMembership(id: string) {
  const session = await getServerSession();
  if (session.status === "signed-out") redirect("/login");
  if (session.status !== "active") return null;

  const organization = session.organizations.find((membership) => membership.id === id);
  if (!organization) notFound();
  return {
    organization,
    canSwitch: session.organizations.length > 1,
    userId: session.userId,
    displayName: session.displayName,
  };
}
