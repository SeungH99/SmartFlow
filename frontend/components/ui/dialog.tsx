"use client";

import type { ComponentProps, KeyboardEvent } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN Dialog: 폭 최대 480px, bg-surface-1(겹쳐 뜨는 면, Decisions 84), radius-lg, shadow-overlay, bg-scrim.
// 가운데 정렬은 translate 속성으로 하고, 진입·퇴장 모션은 transform을 쓰므로 서로 덮어쓰지 않는다.
const overlayClass = "fixed inset-0 z-dialog bg-scrim motion-scrim";
const contentClass =
  "fixed top-1/2 left-1/2 z-dialog flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-dialog -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border border-panel bg-surface-1 text-default shadow-overlay motion-dialog";
const titleClass = "text-panel-title text-strong";
const descriptionClass = "text-body text-muted";

const tabbable = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// DESIGN Dialog 포커스: 열리면 제목으로 간다. 제목이 없으면 Radix의 기본 동작에 맡긴다(링크가 아닌 첫 포커스 가능 요소).
function focusTitle(event: Event) {
  const content = event.currentTarget ?? event.target;
  const title = content instanceof HTMLElement ? content.querySelector<HTMLElement>("[data-slot$='-title']") : null;
  if (!title) return;
  event.preventDefault();
  title.focus();
}

// 열릴 때 링크를 포함한 첫 포커스 가능 요소로 보낸다. Radix의 기본 동작은 링크를 건너뛰어서,
// 링크가 앞에 오는 내비게이션 서랍에서는 첫 버튼(로그아웃)에 포커스가 놓인다.
function focusFirst(event: Event) {
  const content = event.currentTarget ?? event.target;
  const first = content instanceof HTMLElement ? content.querySelector<HTMLElement>(tabbable) : null;
  if (!first) return;
  event.preventDefault();
  first.focus();
}

// DESIGN: 포커스는 안에서 순환한다. 열린 직후 포커스는 제목(tabindex="-1")에 있고, Radix는 첫 요소에서만
// 뒤로 순환시킨다. 제목에서 Shift+Tab을 누르면 마지막 요소로 보낸다.
function wrapFromTitle(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || !event.shiftKey || event.defaultPrevented) return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches("[data-slot$='-title']")) return;
  const items = event.currentTarget.querySelectorAll<HTMLElement>(tabbable);
  const last = items[items.length - 1];
  if (!last) return;
  event.preventDefault();
  last.focus();
}

function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogClose(props: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

type DialogContentProps = ComponentProps<typeof DialogPrimitive.Content> & {
  // 기본은 바깥(scrim)을 눌러도 닫히지 않는다(DESIGN: 출고 확인). Esc와 취소 버튼은 그대로 닫는다.
  // 잘못 닫혀도 잃을 것이 없는 대화상자만 true로 켠다.
  dismissOnOutside?: boolean;
};

function DialogContent({ className, dismissOnOutside = false, onOpenAutoFocus, onInteractOutside, onKeyDown, ...props }: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-slot="dialog-overlay" className={overlayClass} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
          if (!event.defaultPrevented) focusTitle(event);
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event);
          if (!dismissOnOutside) event.preventDefault();
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          wrapFromTitle(event);
        }}
        className={cn(contentClass, className)}
        {...props}
      />
    </DialogPrimitive.Portal>
  );
}

function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("grid gap-1 px-6 pt-6 pb-2", className)} {...props} />;
}

function DialogBody({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("grid gap-3 px-6 pb-4", className)} {...props} />;
}

function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex flex-wrap justify-end gap-2 px-6 pt-2 pb-6", className)} {...props} />;
}

function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" tabIndex={-1} className={cn(titleClass, className)} {...props} />;
}

function DialogDescription({ className, ...props }: ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" className={cn(descriptionClass, className)} {...props} />;
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  contentClass,
  descriptionClass,
  focusFirst,
  focusTitle,
  overlayClass,
  titleClass,
  wrapFromTitle,
};
