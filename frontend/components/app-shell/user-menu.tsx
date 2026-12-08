"use client";

import { useEffect, useState } from "react";
import { ChevronUp, LogOut, User } from "lucide-react";
import { useLogout } from "@/components/logout-button";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useLogoutCleanup } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useShell } from "./shell-context";

// 사용자 메뉴(DESIGN UserMenu, SB-09-5). 사용자 이름(user.display_name)이 메뉴 버튼이다.
// 메뉴는 테마(시스템, 다크)와 로그아웃이다. 라이트 값이 디자인 시스템에 들어오기 전까지 「라이트」 항목은 두지 않고,
// 「시스템」은 기기가 밝은 모드여도 다크로 그린다(Decisions 112). 고른 값은 이 브라우저에만 저장한다(Decisions 63).
// 라이트 값을 적용하는 일은 T17의 몫이라, 지금은 고른 값을 저장하고 체크 표시만 바꾼다. 화면은 어느 쪽이든 다크다.
// 240px 내비와 드로어에서는 버튼 위로, 64px 레일에서는 버튼 오른쪽으로 열린다(Decisions 109).
export const themeStorageKey = "smartflow-theme";
export const themeChoices = [
  { value: "system", label: "시스템" },
  { value: "dark", label: "다크" },
] as const;
type Theme = (typeof themeChoices)[number]["value"];

function readTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(themeStorageKey);
    return themeChoices.some(({ value }) => value === stored) ? (stored as Theme) : "system";
  } catch {
    return "system";
  }
}

function useThemeChoice(): [Theme, (value: string) => void] {
  // 서버와 첫 그리기는 「시스템」이다(하이드레이션이 맞는다). 저장된 값은 마운트 뒤에 읽는다.
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => setTheme(readTheme()), []);
  function choose(value: string) {
    const next = themeChoices.find((choice) => choice.value === value)?.value;
    if (!next) return;
    setTheme(next);
    try {
      window.localStorage.setItem(themeStorageKey, next);
    } catch {
      // 저장하지 못해도 이 화면에서는 고른 값이 체크로 보인다.
    }
  }
  return [theme, choose];
}

type Variant = "nav" | "rail" | "drawer";

export function UserMenu({ variant }: { variant: Variant }) {
  const { displayName } = useShell();
  // 셸 안의 로그아웃은 조회 캐시까지 비운다(보관은 로그아웃이 지우고 세션 만료는 지우지 않는다, Rulings G18).
  const { error, submit } = useLogout(useLogoutCleanup());
  const [theme, chooseTheme] = useThemeChoice();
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
          <MenuLabel>테마</MenuLabel>
          <MenuRadioGroup value={theme} onValueChange={chooseTheme}>
            {themeChoices.map(({ value, label: text }) => (
              <MenuRadioItem key={value} value={value}>{text}</MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem icon={LogOut} onSelect={() => void submit()}>로그아웃</MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
