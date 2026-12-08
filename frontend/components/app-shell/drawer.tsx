"use client";

import { Menu, X } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Brand } from "../page-ui";
import { NavLinks } from "./navigation";
import { OrganizationSwitch, orgSwitchIds } from "./org-header";
import { UserMenu } from "./user-menu";

// 768px 미만의 내비게이션(DESIGN AppShell, Decisions 44). 상단 띠의 메뉴 버튼(aria-expanded)이 280px 드로어를 연다.
// 드로어는 포커스를 가두고 Esc나 scrim으로 닫으며, 닫으면 포커스는 메뉴 버튼으로 돌아간다. 열리면 현재 항목(aria-current)에,
// 없으면 첫 항목에 포커스를 둔다. 폭은 min(280px, 화면 폭 - 56px)이다. 머리에는 44px 닫기 버튼(「메뉴 닫기」)을 둔다.
// 조직 선택에서 취소하고 돌아오면 드로어를 열어 그 안의 조직 전환 버튼에 포커스를 둔다(focusSwitch).
export function MobileNavigation({ open, onOpenChange, focusSwitch }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  focusSwitch: boolean;
}) {
  return (
    <header data-slot="top-bar" className="shell-topbar items-center gap-2 border-b border-hairline bg-surface-1 px-3 py-2">
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="메뉴 열기">
            <Icon icon={Menu} />
          </Button>
        </SheetTrigger>
        <SheetContent
          side="left"
          focusTitleOnOpen={false}
          aria-describedby={undefined}
          className="w-70 max-w-[calc(100%-3.5rem)] gap-1 px-2 py-3"
          onOpenAutoFocus={(event) => {
            const content = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
            const target = (focusSwitch ? content?.querySelector<HTMLElement>(`#${orgSwitchIds.drawer}`) : null)
              ?? content?.querySelector<HTMLElement>('a[aria-current="page"]')
              ?? content?.querySelector<HTMLElement>("nav a");
            if (!target) return;
            event.preventDefault();
            target.focus();
          }}
        >
          <div className="flex items-center justify-between gap-2 pl-3">
            <SheetTitle className="text-panel-title text-strong">SmartFlow ERP</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost" size="icon" aria-label="메뉴 닫기">
                <Icon icon={X} />
              </Button>
            </SheetClose>
          </div>
          <OrganizationSwitch variant="drawer" />
          <nav aria-label="업무 메뉴">
            <NavLinks />
          </nav>
          <div className="flex-1" />
          <UserMenu variant="drawer" />
        </SheetContent>
      </Sheet>
      <Brand />
    </header>
  );
}
