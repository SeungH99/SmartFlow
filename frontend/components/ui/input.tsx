import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// DESIGN Field: 테두리 border-control, hover·포커스 border-control-hover, 오류 danger-border,
// 읽기 전용 점선, disabled는 bg-canvas + text-disabled. 높이 36px(터치 44px).
// 점선은 readonly 속성에만 건다. :read-only는 disabled 입력에도 맞아서 쓰지 않는다.
function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      data-slot="input"
      className={cn(
        "min-h-9 w-full rounded-md border border-control bg-surface-1 px-3 text-body text-default",
        "transition-colors placeholder:text-subtle hover:border-control-hover",
        "focus-visible:border-control-hover focus-visible:focus-ring",
        "aria-invalid:border-danger-border [&[readonly]]:border-dashed",
        "disabled:border-hairline disabled:bg-canvas disabled:text-disabled",
        "pointer-coarse:min-h-11 max-md:min-h-11",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
