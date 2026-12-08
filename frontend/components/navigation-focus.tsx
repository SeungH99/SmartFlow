"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function FocusHeading({ children }: { children: ReactNode }) {
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    // 조직 선택에서 돌아온 경우(#switch-organization)는 셸이 조직 전환 버튼으로 포커스를 돌려 준다(WorkspaceShell).
    if (document.activeElement !== document.body) return;
    title.current?.focus();
  }, []);

  return <h1 id="page-title" ref={title} tabIndex={-1} className="text-page-title text-strong">{children}</h1>;
}

export function PreventSessionSnapshot() {
  useEffect(() => {
    function hideSnapshot(event: PageTransitionEvent) {
      if (event.persisted) document.documentElement.dataset.sessionStale = "true";
    }
    function recheckSession(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }

    window.addEventListener("pagehide", hideSnapshot);
    window.addEventListener("pageshow", recheckSession);
    return () => {
      window.removeEventListener("pagehide", hideSnapshot);
      window.removeEventListener("pageshow", recheckSession);
    };
  }, []);

  return null;
}
