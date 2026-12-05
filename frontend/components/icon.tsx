import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

// DESIGN Shapes: 16px 선 아이콘, 선 굵기 1.5, currentColor로 고정한다. 크기와 굵기는 바꾸지 못한다.
// 아이콘은 장식이다. 뜻은 옆의 글자나 버튼의 aria-label이 전한다.
export function Icon({ icon: Glyph, className }: { icon: LucideIcon; className?: string }) {
  return (
    <Glyph
      data-slot="icon"
      size={16}
      strokeWidth={1.5}
      color="currentColor"
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    />
  );
}
