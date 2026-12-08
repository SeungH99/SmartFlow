"use client";

import type { ComponentProps, ReactNode } from "react";
import { skeletonDelayMs, useDelayedFlag } from "@/lib/use-delayed-flag";

// The 300ms reading rule for a list (DESIGN list states, Rulings G16).
// - While a request runs (`busy`) the region carries aria-busy="true", and it keeps it for the whole request. That holds
//   when the request was answered from a cache and the old rows stay on screen: stale rows must not look settled.
// - For the first 300ms the old content stays. After 300ms of the same request the content is replaced by `fallback`
//   (the Skeleton). A request that ends sooner never shows it. The skeleton pulse itself is motion-safe only.
// - The first load of a list that has no rows yet is shown by the screen as the table head alone (ListLoading with
//   rows={0}) until 300ms, then as the skeleton: pass that as `children` while there is no data.
//
// `busy` should be the query's isFetching, not isPending: a cached list that is being read again is busy too.
// Keep the pager outside the region (as a sibling) so a focused button is not unmounted when the skeleton comes.
type BusyRegionProps = Omit<ComponentProps<"div">, "aria-busy"> & {
  busy: boolean;
  fallback: ReactNode;
  delayMs?: number;
};

export function BusyRegion({ busy, fallback, delayMs = skeletonDelayMs, children, ...props }: BusyRegionProps) {
  const showFallback = useDelayedFlag(busy, delayMs);
  return (
    <div
      data-slot="busy-region"
      data-skeleton={showFallback ? "" : undefined}
      aria-busy={busy ? true : undefined}
      {...props}
    >
      {showFallback ? fallback : children}
    </div>
  );
}
