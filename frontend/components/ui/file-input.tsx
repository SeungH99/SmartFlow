"use client";

import type { ComponentProps, ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

// DESIGN 파일 선택(Decisions 184): 네이티브 input[type=file]을 Button(secondary)처럼 꾸민다. 끌어놓기 영역과 진행 막대는 없다.
// 네이티브 input이 버튼 면 전체를 덮고(투명) 그 밑에 버튼 모양의 면이 있다. 그래서 클릭, Enter, Space가 브라우저의 파일 선택창을 그대로 열고 포커스 링은
// 버튼 면에 보인다(peer-focus-visible). 글자를 바꿀 수 있어 「파일 선택」이 고른 뒤에는 「다른 파일 선택」이 된다.
// 이름은 input의 라벨(label for)이나 aria-label이 준다. 버튼 글자는 장식이라 aria-hidden이고, 고른 파일 이름과 읽기 결과는 호출한 쪽이 role="status"로 읽힌다.
// 버튼 높이는 36px, 터치와 390px 이하에서 44px다(Button과 같다).
type FileInputProps = Omit<ComponentProps<"input">, "type" | "children"> & {
  // 버튼 면의 글자.
  label: ReactNode;
  // 파일을 읽는 중. 면에 스피너가 돌고 aria-busy가 붙으며 다시 누를 수 없다.
  busy?: boolean;
};

function FileInput({ label, busy = false, disabled, className, onClick, ...props }: FileInputProps) {
  const blocked = disabled || busy;
  return (
    <span data-slot="file-input" className={cn("relative inline-flex max-w-full", className)}>
      <input
        type="file"
        disabled={disabled}
        aria-busy={busy || undefined}
        tabIndex={busy ? -1 : undefined}
        onClick={(event) => {
          if (busy) event.preventDefault();
          onClick?.(event);
        }}
        className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed aria-busy:cursor-progress"
        {...props}
      />
      <span
        data-slot="file-input-face"
        className={cn(
          buttonVariants({ variant: "secondary" }),
          "pointer-events-none peer-hover:bg-surface-4 peer-focus-visible:focus-ring",
          blocked && "peer-disabled:bg-surface-2 peer-disabled:text-disabled",
          busy && "bg-surface-3 text-muted peer-hover:bg-surface-3",
        )}
      >
        {busy && <Spinner />}
        {label}
      </span>
    </span>
  );
}

export { FileInput };
