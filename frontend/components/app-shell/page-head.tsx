"use client";

import type { ReactNode } from "react";
import { FocusHeading } from "@/components/navigation-focus";
import { useShell } from "./shell-context";

// 페이지 머리(DESIGN Layout): 조직 이름(caption), 그 아래 h1, 오른쪽에 그 화면의 주요 동작 하나(accent 버튼은 화면당 하나).
// h1에는 열릴 때 포커스가 간다(FocusHeading). 접근 상태가 본문을 대체할 때는 이 머리를 그리지 않는다(제목이 둘이 되지 않게).
export function PageHead({ title, actions }: { title: string; actions?: ReactNode }) {
  const { organization } = useShell();
  return (
    <div data-slot="page-head" className="flex items-end justify-between gap-4">
      <div className="min-w-0">
        <p className="mb-1 text-caption text-subtle">{organization.name}</p>
        <FocusHeading>{title}</FocusHeading>
      </div>
      {actions}
    </div>
  );
}
