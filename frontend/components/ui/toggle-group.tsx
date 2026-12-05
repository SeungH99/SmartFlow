"use client";

import type { ComponentProps } from "react";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN FilterBar: 세그먼트는 Radix ToggleGroup type="single"이다. 묶음 전체가 Tab 한 번이고 화살표로 이동한다.
// 선택 상태의 role과 aria 값은 Radix가 붙인다(항목은 role="radio", aria-checked).
// 선택된 항목을 다시 누르면 Radix는 값을 ""로 바꾼다. "전체"가 있는 필터는 onValueChange에서 빈 값을 무시한다.
function ToggleGroup({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn("inline-flex overflow-hidden rounded-md border border-control", className)}
      {...props}
    />
  );
}

// 선택된 항목은 bg-surface-3 + text-strong + 아래 2px 막대다. 색만이 아니라 막대로도 보인다.
// 묶음이 모서리를 잘라 내므로 포커스 링은 항목 안쪽에 그린다.
function ToggleGroupItem({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        "min-h-8.5 cursor-pointer border-r border-control bg-transparent px-3 text-label whitespace-nowrap text-muted transition-colors last:border-r-0",
        "focus-visible:focus-ring focus-visible:-outline-offset-3",
        "data-[state=on]:bg-surface-3 data-[state=on]:text-strong data-[state=on]:shadow-[inset_0_-2px_0_currentColor]",
        // data-* 변형은 disabled: 뒤에 나와서 이긴다. 선택된 비활성 항목은 두 조건을 겹친 변형으로 다시 덮는다.
        "disabled:cursor-not-allowed disabled:text-disabled disabled:data-[state=on]:text-disabled",
        "pointer-coarse:min-h-10.5 max-md:min-h-10.5",
        className,
      )}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
