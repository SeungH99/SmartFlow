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
  // 임시 비밀번호 사용자는 서버가 다른 API를 막는다. 화면도 비밀번호 변경 화면(ERP-S13)으로 보낸다.
  if (session.mustChangePassword) redirect("/password");

  const organization = session.organizations.find((membership) => membership.id === id);
  if (!organization) {
    // 소속이 비활성인 조직은 404가 아니다. 레이아웃이 「이 조직에 접근할 수 없습니다」를 그리므로 페이지는 아무것도 그리지 않는다.
    if (session.inactiveOrganizationIds.includes(id)) return null;
    notFound();
  }
  return {
    organization,
    canSwitch: session.organizations.length > 1,
    userId: session.userId,
    displayName: session.displayName,
  };
}
