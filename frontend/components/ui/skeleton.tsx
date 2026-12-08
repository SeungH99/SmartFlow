import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// DESIGN Skeleton: bg-surface-3 막대(radius-xs, 높이 12px)를 실제 열 폭에 맞춰 그린다. 폭은 쓰는 쪽이 className으로 준다.
// 깜빡임은 motion-safe에서만 켠다. 맥박은 loop-pulse 1600ms, 투명도 1과 opacity-pulse-min 사이다(globals.css의 pulse).
function Skeleton({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("block h-3 rounded-xs bg-surface-3 motion-safe:animate-pulse", className)}
      {...props}
    />
  );
}

// 막대들을 감싸고, 화면에 보이지 않는 진행 문구를 함께 둔다.
// aria-busy는 걸지 않는다. busy인 live region은 보조 기술이 읽기를 미루는데, 이 문구는 바로 읽혀야 한다.
function SkeletonGroup({ label = "목록을 불러오는 중입니다", className, children, ...props }: ComponentProps<"div"> & { label?: string }) {
  return (
    <div data-slot="skeleton-group" role="status" className={className} {...props}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

export { Skeleton, SkeletonGroup };
