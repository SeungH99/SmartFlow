"use client";

import type { ComponentProps } from "react";
import { Dialog as SheetPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { descriptionClass, focusFirst, focusTitle, titleClass, wrapFromTitle } from "./dialog";

// DESIGN: 서랍은 화면을 덮고(scrim), 포커스를 가두고, Esc로 닫는다(Radix Dialog).
// - left: 내비게이션 서랍(768px 미만). 폭은 쓰는 쪽이 준다.
// - right: 이력 서랍(1024px 미만). 폭은 min(panel-width, 100%)다.
// - bottom: 390px 전체 화면 시트.
// 안쪽 여백과 배치는 쓰는 쪽이 준다. 이력 패널은 도킹할 때와 서랍일 때 같은 내용을 그대로 넣는다.
const sides = {
  left: { layer: "z-nav", box: "inset-y-0 left-0 max-w-full border-r motion-drawer-left" },
  right: { layer: "z-panel", box: "inset-y-0 right-0 w-full max-w-panel border-l motion-drawer-right" },
  bottom: { layer: "z-dialog", box: "inset-0 motion-sheet" },
} as const;

function Sheet(props: ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger(props: ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose(props: ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

type SheetContentProps = ComponentProps<typeof SheetPrimitive.Content> & {
  side?: keyof typeof sides;
  // 기본은 열릴 때 제목으로 포커스를 보낸다(이력 패널). false면 링크를 포함한 첫 포커스 가능 요소로 간다(내비게이션 서랍).
  focusTitleOnOpen?: boolean;
};

function SheetContent({ side = "right", focusTitleOnOpen = true, className, onOpenAutoFocus, onKeyDown, ...props }: SheetContentProps) {
  const { layer, box } = sides[side];
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay data-slot="sheet-overlay" className={cn("fixed inset-0 bg-scrim motion-scrim", layer)} />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
          if (event.defaultPrevented) return;
          if (focusTitleOnOpen) focusTitle(event);
          else focusFirst(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          wrapFromTitle(event);
        }}
        className={cn("fixed flex flex-col overflow-y-auto border-panel bg-surface-1 text-default shadow-overlay", layer, box, className)}
        {...props}
      />
    </SheetPrimitive.Portal>
  );
}

function SheetTitle({ className, ...props }: ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title data-slot="sheet-title" tabIndex={-1} className={cn(titleClass, className)} {...props} />;
}

function SheetDescription({ className, ...props }: ComponentProps<typeof SheetPrimitive.Description>) {
  return <SheetPrimitive.Description data-slot="sheet-description" className={cn(descriptionClass, className)} {...props} />;
}

export { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger };
