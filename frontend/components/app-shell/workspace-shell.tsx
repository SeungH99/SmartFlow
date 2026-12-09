"use client";

import { useEffect, useState, type ReactNode } from "react";
import { PreventSessionSnapshot } from "@/components/navigation-focus";
import { SkipLink } from "@/components/page-ui";
import type { Organization } from "@/lib/auth";
import { MobileNavigation } from "./drawer";
import { SideNav } from "./navigation";
import { orgSwitchIds } from "./org-header";
import { Rail } from "./rail";
import { SessionBoundary } from "./session-boundary";
import { ShellContext, type ShellValue } from "./shell-context";

export type WorkspaceShellProps = {
  organization: Organization;
  canSwitch: boolean;
  userId: string;
  displayName: string;
  children: ReactNode;
};

// /o/[orgId]/* 전체가 쓰는 앱 셸(DESIGN Layout, SB-04). 서버 레이아웃이 세션에서 읽은 값을 받아 그린다.
//   1280px 이상 240px 내비, 768~1023px 64px 레일, 768px 미만 상단 띠와 280px 드로어. 1024~1279px에서 이력 패널이 열려
//   있으면 내비가 레일로 접힌다(패널 요소에 data-history-open을 달면 된다. CSS는 globals.css의 shell-nav와 shell-rail).
// 도킹 이력 패널이 열려 있으면(data-history-open) 본문은 content-max 상한 없이 창의 오른쪽 끝까지 뻗어, 패널이 창의 오른쪽 끝에
//   붙는다(1280px 이상. 그보다 좁으면 본문이 원래 content-max 미만이다). 이 속성을 다는 화면은 자기 내용 열을 content-max 안으로
//   스스로 묶어야 한다(inventory-screen, Decisions 144).
// 본문은 <main id="main">이고, 건너뛰기 링크가 DOM의 맨 앞이다(포커스를 받을 때만 보인다).
// 본문의 진입 모션은 template.tsx가 본문 안쪽 래퍼에만 건다. 내비와 머리글은 움직이지 않는다.
export function WorkspaceShell({ organization, canSwitch, userId, displayName, children }: WorkspaceShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [focusSwitch, setFocusSwitch] = useState(false);
  const value: ShellValue = { organization, canSwitch, userId, displayName };

  // 조직 선택에서 취소하고 돌아왔다(#switch-organization): 조직 전환 버튼으로 포커스를 돌려 준다.
  // 내비나 레일이 보이면 그 버튼에, 보이지 않으면(768px 미만) 드로어를 열어 그 안의 버튼에 둔다.
  useEffect(() => {
    if (window.location.hash !== "#switch-organization") return;
    const visible = [orgSwitchIds.nav, orgSwitchIds.rail]
      .map((id) => document.getElementById(id))
      .find((element) => element && element.getClientRects().length > 0);
    if (visible) {
      visible.focus();
    } else {
      setFocusSwitch(true);
      setDrawerOpen(true);
    }
  }, []);

  return (
    <ShellContext.Provider value={value}>
      <SessionBoundary userId={userId} orgId={organization.id}>
        <PreventSessionSnapshot />
        <div data-shell className="flex min-h-dvh flex-col bg-canvas md:flex-row">
          <SkipLink />
          <MobileNavigation open={drawerOpen} onOpenChange={(open) => { setDrawerOpen(open); if (!open) setFocusSwitch(false); }} focusSwitch={focusSwitch} />
          <SideNav />
          <Rail />
          {/* 도킹 이력 패널이 있는 동안만 가로 넘침을 자른다(이슈 #54). 패널은 main의 오른쪽 밖에서 미끄러져 들어오므로, 자르지
              않으면 그동안 문서가 넓어져 화면이 옆으로 밀린다. clip은 hidden과 달리 스크롤 컨테이너를 만들지 않아 sticky가 그대로다.
              다른 때는 자르지 않는다. 좁은 폭이나 200% 확대에서 넘치는 내용은 가로 스크롤로 닿을 수 있어야 한다. */}
          <main id="main" aria-labelledby="page-title" className="min-w-0 max-w-(--content-max) flex-1 p-6 has-[[data-history-open]]:max-w-none has-[[data-history-open]]:overflow-x-clip max-md:p-4">
            {children}
          </main>
        </div>
      </SessionBoundary>
    </ShellContext.Provider>
  );
}
