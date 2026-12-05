"use client";

import type { ComponentProps } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN: Popover는 콤보박스 목록의 위치와 포털에만 쓴다. 안쪽 모양(목록, 옵션)은 쓰는 쪽이 그린다.
// 층은 z-popover(30)다. 서랍·패널(z-panel 40)이나 대화상자(z-dialog 60) 안에서 열면 그 뒤에 가려진다.
// DESIGN의 z-index 단계에 그 조합이 없다. 필요해지면 단계를 먼저 정한다.
function Popover(props: ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger(props: ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

// 입력창처럼 여는 버튼이 아닌 요소에 목록을 붙일 때 쓴다.
function PopoverAnchor(props: ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

// Elevation 3: bg-surface-3 + border-panel + shadow-popover.
function PopoverContent({ className, align = "start", sideOffset = 4, ...props }: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn("z-popover rounded-md border border-panel bg-surface-3 text-default shadow-popover motion-popover", className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger };
