import type { ReactNode } from "react";

// 페이지 전환(DESIGN Motion, Decisions 88, 105): 들어오는 본문만 투명도 0에서 1로 들어온다(page-enter, dur-control, ease-enter).
// 레이아웃(셸)의 안쪽이므로 내비게이션과 머리글은 움직이지 않는다. 화면 이동이 전체 문서 이동이라
// 새로고침과 첫 진입에서도 재생한다. 이동은 없고, 나가는 화면은 한 번에 사라진다. reduced-motion에서는 0ms다.
export default function WorkspaceTemplate({ children }: { children: ReactNode }) {
  return <div className="page-enter flex flex-col gap-6 max-md:gap-4">{children}</div>;
}
