"use client";

import { useEffect, useState } from "react";

// The 300ms reading rule (DESIGN list states, Rulings G16): a request shows its busy look only after it has run for
// 300ms. A request that finishes sooner never flashes a skeleton.
export const skeletonDelayMs = 300;

// True once `active` has been true without a break for `ms`. It is false at once when `active` turns false, and a
// new run of `active` counts from zero. Split from the components so the boundary can be tested with fake timers.
export function useDelayedFlag(active: boolean, ms: number = skeletonDelayMs): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setElapsed(true), ms);
    return () => {
      clearTimeout(timer);
      setElapsed(false);
    };
  }, [active, ms]);

  // `active &&` makes the flag drop in the same render that `active` drops, before the effect cleanup has run.
  return active && elapsed;
}
