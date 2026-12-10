"use client";

import { Fragment, useId, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { navigationGroups, useActiveNavKey, type NavGroup, type NavItem } from "./nav-model";
import { OrganizationSwitch } from "./org-header";
import { useShell } from "./shell-context";
import { UserMenu } from "./user-menu";
import { Brand } from "../page-ui";

// 항목 하나. 현재 항목은 aria-current="page", bg-surface-3, text-strong이다(forced-colors는 윤곽선으로 구분한다).
// 레일은 아이콘만 그리고 이름은 aria-label과 툴팁이 전한다.
export function NavLink({ item, active, rail = false }: { item: NavItem; active: boolean; rail?: boolean }) {
  const link = (
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      aria-label={rail ? item.label : undefined}
      className={cn(
        "flex min-h-9 items-center gap-3 rounded-sm text-body-strong text-muted no-underline hover:bg-surface-2 hover:text-default",
        "transition-colors pointer-coarse:min-h-11 max-md:min-h-11",
        rail ? "size-11 justify-center" : "px-3",
        active && "current-mark bg-surface-3 text-strong hover:bg-surface-3 hover:text-strong",
      )}
    >
      <Icon icon={item.icon} />
      {!rail && item.label}
    </a>
  );
  if (!rail) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{item.label}</TooltipContent>
    </Tooltip>
  );
}

// 묶음 하나(SB-09-6, Decisions 152). 제목은 caption이고 링크가 아니며 role="group" + aria-labelledby로 항목을 묶는다. 묶음 사이 간격은 12px이다.
function NavGroupSection({ group, active, rail }: { group: NavGroup; active: string | undefined; rail: boolean }) {
  const titleId = useId();
  if (rail) {
    // 64px 레일: 제목은 없고 묶음 사이의 가로 구분선(role="separator")만 둔다. 항목 이름은 aria-label과 툴팁이 전한다.
    return (
      <div role="group" aria-label={group.label} className="flex flex-col items-center gap-1">
        {group.items.map((item) => (
          <NavLink key={item.key} item={item} active={active === item.key} rail />
        ))}
      </div>
    );
  }
  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-1">
      <p id={titleId} className="m-0 px-3 pt-1 text-caption text-subtle">{group.label}</p>
      {group.items.map((item) => (
        <NavLink key={item.key} item={item} active={active === item.key} />
      ))}
    </div>
  );
}

export function NavLinks({ rail = false }: { rail?: boolean }) {
  const { organization } = useShell();
  const active = useActiveNavKey();
  const groups = navigationGroups(organization);
  return (
    <div className={cn("flex flex-col", rail ? "items-center gap-2" : "gap-3")}>
      {groups.map((group, index) => (
        <Fragment key={group.key}>
          {rail && index > 0 && <span role="separator" className="block w-6 border-t border-hairline" />}
          <NavGroupSection group={group} active={active} rail={rail} />
        </Fragment>
      ))}
    </div>
  );
}

export function Wordmark({ children }: { children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 pt-2 pb-4">
      <Brand />
      {children}
    </div>
  );
}

// 240px 내비게이션(1024px 이상). 위에서부터 워드마크, 조직 전환(현재 조직과 역할), 항목, 사용자 메뉴다.
// 1024~1279px에서 이력 패널이 열려 있으면 숨고 레일이 대신 보인다(shell-nav, globals.css).
export function SideNav() {
  return (
    <nav
      aria-label="업무 메뉴"
      data-slot="side-nav"
      className="shell-nav sticky top-0 h-dvh w-60 shrink-0 flex-col gap-1 overflow-y-auto border-r border-hairline bg-surface-1 px-2 py-3"
    >
      <Wordmark />
      <OrganizationSwitch variant="nav" />
      <NavLinks />
      <div className="flex-1" />
      <UserMenu variant="nav" />
    </nav>
  );
}
