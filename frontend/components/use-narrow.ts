"use client";

import { useSyncExternalStore } from "react";

// Below 768px (the mobile layouts of the sheets). Read in the browser; the server render and the hydration pass say "wide", so a
// screen that draws something only when it is narrow draws it after hydration, never during the server render.
const narrowQuery = "(max-width: 767.98px)";

function subscribeNarrow(notify: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia(narrowQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

export function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => typeof window.matchMedia === "function" && window.matchMedia(narrowQuery).matches,
    () => false,
  );
}
