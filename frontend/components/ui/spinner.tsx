import { cn } from "@/lib/utils";

// DESIGN Motion: 한 바퀴 800ms, linear. reduced-motion이면 돌지 않는 점선 원이 된다.
// 진행 상태는 옆의 라벨이 전하므로 스피너는 장식이다.
// thin: the 1.5px stroke of the small spinner in a PendingValue tag (the default is 2px).
export function Spinner({ className, thin = false }: { className?: string; thin?: boolean }) {
  return (
    <span
      data-slot="spinner"
      aria-hidden="true"
      className={cn(
        "inline-block size-3.5 shrink-0 rounded-full border-current border-r-transparent",
        thin ? "spinner-stroke-thin" : "border-2",
        "motion-safe:animate-spin motion-reduce:border-dashed motion-reduce:border-r-current",
        className,
      )}
    />
  );
}
