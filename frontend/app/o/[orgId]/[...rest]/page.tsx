import { notFound } from "next/navigation";

// /o/{조직}/ 아래의 없는 주소. 이 파일이 없으면 셸 없는 전역 404로 간다. notFound()로 셸 안의 404 접근 상태를 그린다.
export default function UnknownWorkspacePath() {
  notFound();
}
