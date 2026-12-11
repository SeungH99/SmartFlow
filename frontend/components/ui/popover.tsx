"use client";

import type { ComponentProps } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

// DESIGN: Popover는 콤보박스 목록의 위치와 포털에만 쓴다. 안쪽 모양(목록, 옵션)은 쓰는 쪽이 그린다.
// 층은 z-popover(65)다. 대화상자(z-dialog 60)와 서랍·패널(z-panel 40) 안에서 열어도 그 위에 뜬다(Decisions 41).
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

// listbox와 메뉴의 면: bg-surface-2 + border-panel + shadow-popover(DESIGN Elevation 3, Decisions 84).
// 화면 가장자리에서 16px 띄운다(collisionPadding, 이슈 #88). 320px 같은 좁은 화면에서 용어 도움말(최대 폭 280px)이 x=0에 붙던 것을 막는다.
function PopoverContent({ className, align = "start", sideOffset = 4, collisionPadding = 16, ...props }: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn("z-popover rounded-md border border-panel bg-surface-2 text-default shadow-popover motion-popover", className)}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverAnchor, PopoverContent, PopoverTrigger };
