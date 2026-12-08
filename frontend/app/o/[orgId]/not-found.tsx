import { WorkspaceNotFound } from "@/components/workspace-not-found";

// 조직 안의 없는 주소나 볼 수 있는 범위 밖의 대상(notFound())은 셸 안에서 404 접근 상태로 그린다(SB-09-3 2번).
export default function NotFound() {
  return <WorkspaceNotFound />;
}
