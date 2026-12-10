"use client";

import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

// DESIGN 라디오(DS .sf-radio): 네이티브 input이다. 화살표 키로 같은 name의 항목을 옮기고 이름은 라벨이 준다.
// 면과 표시는 globals.css의 radio-box가 그린다(강조색이 아니라 text-strong 점). 누르는 칸은 라벨까지 36px(터치와 768px 미만은 44px)다.
// 그룹은 role="radiogroup"이고 이름은 aria-labelledby로 준다. 포커스 링은 키보드 포커스에서만 보인다.
type RadioProps = Omit<ComponentProps<"input">, "type" | "children"> & { children: ReactNode };

function Radio({ className, children, ...props }: RadioProps) {
  return (
    <label
      data-slot="radio"
      className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-body text-default pointer-coarse:min-h-11 max-md:min-h-11"
    >
      <input type="radio" className={cn("radio-box focus-visible:focus-ring", className)} {...props} />
      {children}
    </label>
  );
}

function RadioGroup({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="radio-group" role="radiogroup" className={cn("flex flex-wrap gap-x-4 gap-y-1", className)} {...props} />;
}

export { Radio, RadioGroup };
