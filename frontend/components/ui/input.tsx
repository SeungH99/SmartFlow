import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// DESIGN Field: 높이 36px(터치 44px), 좌우 12px, radius-sm, 면 bg-surface-1, 글자 body 14/22.
// 테두리 border-control, hover와 포커스 border-control-hover, 오류는 danger-text(D76, Decisions 84, 108),
// 읽기 전용 점선, disabled는 bg-canvas + text-disabled. 터치와 768px 미만에서 입력값은 16px다(Decisions 38).
// 16px는 panel-title의 크기를 빌리고 굵기만 400으로 되돌린다. 점선은 readonly 속성에만 건다.
// :read-only는 disabled 입력에도 맞아서 쓰지 않는다.
function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      data-slot="input"
      className={cn(
        "min-h-9 w-full rounded-sm border border-control bg-surface-1 px-3 text-body text-default",
        "transition-colors placeholder:text-subtle hover:border-control-hover",
        "focus-visible:border-control-hover focus-visible:focus-ring",
        "aria-invalid:border-invalid [&[readonly]]:border-dashed",
        "disabled:border-hairline disabled:bg-canvas disabled:text-disabled",
        "pointer-coarse:min-h-11 max-md:min-h-11",
        "pointer-coarse:text-panel-title pointer-coarse:font-normal max-md:text-panel-title max-md:font-normal",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
