import { WorkspaceShell } from "@/components/app-shell/workspace-shell";
import { SessionUnavailable } from "@/components/page-ui";
import { getWorkspaceMembership } from "@/lib/server-session";

// /o/[orgId]/* 전체의 앱 셸. 서버 컴포넌트가 쿠키를 넘겨 세션을 읽는다(lib/server-session.ts).
//   - 세션이 없으면 로그인으로 보낸다(getWorkspaceMembership의 redirect).
//   - 현재 조직의 소속이 아니면 404 접근 상태다(notFound, app/not-found.tsx). 조직이 있는지 없는지도 드러내지 않는다.
//   - 세션을 읽지 못하면 셸 없이 다시 불러오기 화면이다. 소속을 모르므로 내비게이션을 그릴 수 없다.
export default async function WorkspaceLayout({ children, params }: LayoutProps<"/o/[orgId]">) {
  const { orgId } = await params;
  const membership = await getWorkspaceMembership(orgId);
  if (!membership) return <SessionUnavailable />;

  return <WorkspaceShell {...membership}>{children}</WorkspaceShell>;
}
