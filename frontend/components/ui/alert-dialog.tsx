"use client";

import type { ComponentProps } from "react";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { contentClass, descriptionClass, focusTitle, overlayClass, titleClass, wrapFromTitle } from "./dialog";

// DESIGN Dialog "입력 폐기 확인": role="alertdialog"다. 바깥을 눌러도 닫히지 않고(Radix 기본), 취소나 Esc로 닫는다.
// 머리·본문·바닥 영역은 dialog.tsx의 DialogHeader, DialogBody, DialogFooter를 같이 쓴다.
function AlertDialog(props: ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}

function AlertDialogTrigger(props: ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />;
}

// Radix는 열릴 때 취소 버튼으로 포커스를 보낸다. DESIGN은 제목으로 보내라고 정했으므로 바꾼다.
function AlertDialogContent({ className, onOpenAutoFocus, onKeyDown, ...props }: ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay data-slot="alert-dialog-overlay" className={overlayClass} />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event);
          if (!event.defaultPrevented) focusTitle(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          wrapFromTitle(event);
        }}
        className={cn(contentClass, className)}
        {...props}
      />
    </AlertDialogPrimitive.Portal>
  );
}

function AlertDialogTitle({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return <AlertDialogPrimitive.Title data-slot="alert-dialog-title" tabIndex={-1} className={cn(titleClass, className)} {...props} />;
}

function AlertDialogDescription({ className, ...props }: ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description data-slot="alert-dialog-description" className={cn(descriptionClass, className)} {...props} />
  );
}

// 확인 동작. 입력 폐기는 variant="danger"로 쓴다.
function AlertDialogAction({ variant = "primary", ...props }: ComponentProps<typeof Button>) {
  return (
    <AlertDialogPrimitive.Action asChild>
      <Button variant={variant} {...props} />
    </AlertDialogPrimitive.Action>
  );
}

function AlertDialogCancel({ variant = "secondary", ...props }: ComponentProps<typeof Button>) {
  return (
    <AlertDialogPrimitive.Cancel asChild>
      <Button variant={variant} {...props} />
    </AlertDialogPrimitive.Cancel>
  );
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
};
