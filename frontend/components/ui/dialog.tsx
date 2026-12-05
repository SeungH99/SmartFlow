"use client";

import type { ComponentProps } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN Dialog: 폭 최대 480px, bg-surface-3, radius-lg, shadow-overlay, bg-scrim.
// 가운데 정렬은 translate 속성으로 하고, 진입·퇴장 모션은 transform을 쓰므로 서로 덮어쓰지 않는다.
const overlayClass = "fixed inset-0 z-dialog bg-scrim motion-scrim";
const contentClass =
  "fixed top-1/2 left-1/2 z-dialog flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-dialog -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border border-panel bg-surface-3 text-default shadow-overlay motion-dialog";
const titleClass = "text-panel-title text-strong";
const descriptionClass = "text-body text-muted";

// DESIGN Dialog 포커스: 열리면 제목으로 간다. 제목이 없으면 Radix의 기본 동작(첫 포커스 가능 요소)에 맡긴다.
function focusTitle(event: Event) {
  const content = event.currentTarget ?? event.target;
  const title = content instanceof HTMLElement ? content.querySelector<HTMLElement>("[data-slot$='-title']") : null;
  if (!title) return;
  event.preventDefault();
  title.focus();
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
  // false면 바깥(scrim)을 눌러도 닫히지 않는다. 출고 확인이 이렇게 쓴다. Esc와 취소 버튼은 그대로 닫는다.
  dismissOnOutside?: boolean;
};

function DialogContent({ className, dismissOnOutside = true, onOpenAutoFocus, onInteractOutside, ...props }: DialogContentProps) {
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
        className={cn(contentClass, className)}
        {...props}
      />
    </DialogPrimitive.Portal>
  );
}

function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("grid gap-1 px-5 pt-5 pb-2", className)} {...props} />;
}

function DialogBody({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("grid gap-3 px-5 pb-4", className)} {...props} />;
}

function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex flex-wrap justify-end gap-2 px-5 pt-3 pb-5", className)} {...props} />;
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
  focusTitle,
  overlayClass,
  titleClass,
};
