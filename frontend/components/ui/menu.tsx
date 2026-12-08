"use client";

import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import { Check } from "lucide-react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { Icon } from "@/components/icon";
import { cn } from "@/lib/utils";

// DESIGN UserMenu: 면은 bg-surface-2 + border-panel + radius-md + shadow-popover, 층은 z-popover(Decisions 84).
// 항목은 높이 36px(터치 44px)이고 hover와 활성 항목은 bg-surface-3다. 진입과 퇴장은 popover 모션이다.
// 바깥을 누르거나 Esc를 누르면 닫히고 포커스는 여는 버튼으로 돌아간다(Radix 기본).
// 열리면 포인터로 열었어도 첫 항목에 포커스를 둔다(Radix는 키보드로 열 때만 첫 항목으로 간다).
// 항목 목록은 쓰는 쪽이 정한다. 사용자 메뉴는 테마 세 가지와 로그아웃이고, 입력 없는 화면의 테마 버튼(T17)도 이 틀을 쓴다.
const itemClass = [
  "grid min-h-9 cursor-pointer grid-cols-[1rem_minmax(0,1fr)] items-center gap-2 rounded-xs px-2 text-body text-default",
  "pointer-coarse:min-h-11 max-md:min-h-11",
  "data-disabled:cursor-not-allowed data-disabled:text-disabled",
  "data-highlighted:bg-surface-3 data-highlighted:text-strong",
].join(" ");

function Menu(props: ComponentProps<typeof MenuPrimitive.Root>) {
  return <MenuPrimitive.Root data-slot="menu" {...props} />;
}

function MenuTrigger(props: ComponentProps<typeof MenuPrimitive.Trigger>) {
  return <MenuPrimitive.Trigger data-slot="menu-trigger" {...props} />;
}

function focusFirstItem(event: Event) {
  const content = event.currentTarget ?? event.target;
  if (!(content instanceof HTMLElement)) return;
  const first = content.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])');
  if (!first) return;
  event.preventDefault();
  first.focus();
}

// Radix의 DropdownMenu.Content는 onOpenAutoFocus를 타입에서 숨기지만 아래 Menu.Content까지 그대로 넘긴다(radix-ui 1.8.2 소스 확인).
type OpenAutoFocus = { onOpenAutoFocus?: (event: Event) => void };

// side와 align은 여는 쪽이 정한다: 240px 내비에서는 버튼 위(side="top"), 64px 레일에서는 버튼 오른쪽(side="right").
function MenuContent({ className, sideOffset = 4, onOpenAutoFocus, ...props }: ComponentProps<typeof MenuPrimitive.Content> & OpenAutoFocus) {
  const openFocus: OpenAutoFocus = {
    onOpenAutoFocus: (event) => {
      onOpenAutoFocus?.(event);
      if (!event.defaultPrevented) focusFirstItem(event);
    },
  };
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content
        data-slot="menu-content"
        sideOffset={sideOffset}
        collisionPadding={8}
        {...openFocus}
        className={cn(
          "z-popover min-w-50 rounded-md border border-panel bg-surface-2 p-1 text-default shadow-popover motion-popover",
          className,
        )}
        {...props}
      />
    </MenuPrimitive.Portal>
  );
}

// 앞의 16px 칸에 아이콘을 둔다. 아이콘이 없으면 칸만 비워 글자 줄이 맞는다.
function MenuItem({ icon, className, children, ...props }: ComponentProps<typeof MenuPrimitive.Item> & { icon?: LucideIcon }) {
  return (
    <MenuPrimitive.Item data-slot="menu-item" className={cn(itemClass, className)} {...props}>
      <span className="flex size-4 items-center justify-center text-strong">{icon && <Icon icon={icon} />}</span>
      <span className="min-w-0">{children}</span>
    </MenuPrimitive.Item>
  );
}

function MenuRadioGroup(props: ComponentProps<typeof MenuPrimitive.RadioGroup>) {
  return <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />;
}

// menuitemradio다. 고른 항목의 왼쪽에 text-strong 체크를 둔다(accent는 쓰지 않는다, Decisions 66).
function MenuRadioItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem data-slot="menu-radio-item" className={cn(itemClass, "data-[state=checked]:text-strong", className)} {...props}>
      <span className="flex size-4 items-center justify-center text-strong">
        <MenuPrimitive.ItemIndicator>
          <Icon icon={Check} />
        </MenuPrimitive.ItemIndicator>
      </span>
      <span className="min-w-0">{children}</span>
    </MenuPrimitive.RadioItem>
  );
}

function MenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label data-slot="menu-label" className={cn("px-2 pt-2 pb-1 text-caption text-subtle", className)} {...props} />;
}

function MenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator data-slot="menu-separator" className={cn("my-1 h-0 border-t border-hairline", className)} {...props} />;
}

export { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger };
