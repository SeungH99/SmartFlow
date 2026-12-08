"use client";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NavLinks } from "./navigation";
import { OrganizationSwitch } from "./org-header";
import { UserMenu } from "./user-menu";

// 64px 아이콘 레일(768~1023px, 1024~1279px에서 이력 패널이 열려 있을 때). 맨 위는 텍스트 모노그램 「SF」(accent 면 없음)이고
// aria-label과 툴팁이 「SmartFlow ERP」다. 항목은 44px 아이콘 버튼 + aria-label + 툴팁이다. 사용자 아이콘 버튼이 같은 메뉴를 연다.
export function Rail() {
  return (
    <nav
      aria-label="업무 메뉴"
      data-slot="rail"
      className="shell-rail sticky top-0 h-dvh w-16 shrink-0 flex-col items-center gap-1 border-r border-hairline bg-surface-1 px-2 py-3"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span role="img" aria-label="SmartFlow ERP" className="mb-2 flex h-9 w-11 items-center justify-center text-panel-title text-strong">SF</span>
        </TooltipTrigger>
        <TooltipContent side="right">SmartFlow ERP</TooltipContent>
      </Tooltip>
      <OrganizationSwitch variant="rail" />
      <NavLinks rail />
      <div className="flex-1" />
      <UserMenu variant="rail" />
    </nav>
  );
}
