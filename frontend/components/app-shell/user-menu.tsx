"use client";

import { ChevronUp, LogOut, User } from "lucide-react";
import { useLogout } from "@/components/logout-button";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { ThemeMenuItems, useLegacyThemeMigration } from "@/components/theme-menu";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLogoutCleanup } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useShell } from "./shell-context";

// 사용자 메뉴(DESIGN UserMenu, SB-09-5). 사용자 이름(user.display_name)이 메뉴 버튼이다.
// 메뉴는 테마(시스템, 다크, 라이트)와 로그아웃이다(Decisions 64, 112, 132). 고른 테마는 서버가 쿠키 theme에 저장한다(Decisions 63, open-items T17).
// 테마 항목은 로그인과 조직 선택의 테마 버튼 메뉴와 같은 컴포넌트다(components/theme-menu.tsx).
// 240px 내비와 드로어에서는 버튼 위로, 64px 레일에서는 버튼 오른쪽으로 열린다(Decisions 109).

type Variant = "nav" | "rail" | "drawer";

export function UserMenu({ variant }: { variant: Variant }) {
  const { displayName } = useShell();
  useLegacyThemeMigration();
  // 셸 안의 로그아웃은 조회 캐시까지 비운다(보관은 로그아웃이 지우고 세션 만료는 지우지 않는다, Rulings G18).
  const { error, submit } = useLogout(useLogoutCleanup());
  const rail = variant === "rail";
  const label = `사용자 메뉴, ${displayName}`;

  const trigger = (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "flex cursor-pointer items-center rounded-sm text-body text-default hover:bg-surface-2 hover:text-strong aria-expanded:bg-surface-2 aria-expanded:text-strong",
        "transition-colors pointer-coarse:min-h-11 max-md:min-h-11",
        rail ? "size-11 justify-center" : "min-h-9 w-full justify-between gap-2 px-3 text-left",
      )}
    >
      {rail ? <Icon icon={User} /> : (
        <>
          <span className="min-w-0">{displayName}</span>
          <Icon icon={ChevronUp} className="text-subtle" />
        </>
      )}
    </button>
  );

  return (
    <div data-slot="user-menu" className={cn(rail ? "relative" : "relative grid gap-2 border-t border-hairline pt-2")}>
      {error && (
        <InlineAlert
          tone="danger"
          title={error}
          // 레일에는 알림이 들어갈 자리가 없다. 레일 오른쪽 본문 위에 띄운다.
          className={cn(rail && "fixed bottom-4 left-20 z-popover w-75 max-w-[calc(100vw-6rem)]")}
        />
      )}
      <Menu>
        {rail ? (
          <Tooltip>
            <TooltipTrigger asChild><MenuTrigger asChild>{trigger}</MenuTrigger></TooltipTrigger>
            <TooltipContent side="right">{label}</TooltipContent>
          </Tooltip>
        ) : (
          <MenuTrigger asChild>{trigger}</MenuTrigger>
        )}
        <MenuContent
          side={rail ? "right" : "top"}
          align={rail ? "end" : "start"}
          className={rail ? undefined : "min-w-(--radix-dropdown-menu-trigger-width)"}
        >
          <ThemeMenuItems />
          <MenuSeparator />
          <MenuItem icon={LogOut} onSelect={() => void submit()}>로그아웃</MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
