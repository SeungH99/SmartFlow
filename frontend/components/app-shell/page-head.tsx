"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { FocusHeading } from "@/components/navigation-focus";
import { cn } from "@/lib/utils";
import { useShell } from "./shell-context";

// 페이지 머리(DESIGN Layout): 조직 이름(caption), 그 아래 h1, 오른쪽에 그 화면의 주요 동작 하나(accent 버튼은 화면당 하나).
// h1에는 열릴 때 포커스가 간다(FocusHeading). 접근 상태가 본문을 대체할 때는 이 머리를 그리지 않는다(제목이 둘이 되지 않게).
//
// sticky(주문 초안 작성, 주문 상세 DRAFT; Decisions 116): 768px 이상에서 스크롤해도 본문 위에 붙어 있다(top 0, bg-canvas, z-sticky).
// 붙어 있는 동안에는 아래에 border-hairline 한 줄을 둔다. 붙었는지는 머리가 화면 맨 위(top 0)에서 1px 잘렸는지로 안다.
// 머리의 위아래 안쪽 여백은 같은 크기의 음수 바깥 여백으로 상쇄해, 붙지 않은 모양은 평소 머리와 같다. 768px 미만은
// 붙지 않는다(하단 고정 바가 같은 일을 한다).
export function PageHead({ title, actions, sticky = false }: { title: ReactNode; actions?: ReactNode; sticky?: boolean }) {
  const { organization } = useShell();
  const head = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const target = head.current;
    if (!sticky || !target || typeof IntersectionObserver === "undefined") return;
    // The root is shrunk by 1px at the top: a head resting at top 0 is cut by that 1px and so is never fully visible.
    const observer = new IntersectionObserver(([entry]) => setStuck(entry.intersectionRatio < 1), {
      rootMargin: "-1px 0px 0px 0px",
      threshold: [1],
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [sticky]);

  return (
    <div
      ref={head}
      data-slot="page-head"
      data-stuck={stuck ? "" : undefined}
      className={cn(
        "flex items-end justify-between gap-4",
        sticky &&
          "md:sticky md:top-0 md:z-sticky md:-mx-6 md:-my-3 md:border-b md:border-transparent md:bg-canvas md:px-6 md:py-3 md:data-stuck:border-hairline",
      )}
    >
      <div className="min-w-0">
        <p className="mb-1 text-caption text-subtle">{organization.name}</p>
        <FocusHeading>{title}</FocusHeading>
      </div>
      {actions}
    </div>
  );
}
