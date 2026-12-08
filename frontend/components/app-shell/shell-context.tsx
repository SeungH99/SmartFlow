"use client";

import { createContext, useContext } from "react";
import type { Organization } from "@/lib/auth";

// 셸이 그리는 사람과 조직. 레이아웃(서버)이 세션에서 읽어 WorkspaceShell에 넘기고, 하위 화면은 useShell()로 읽는다.
export type ShellValue = {
  organization: Organization;
  // 소속이 둘 이상일 때만 조직 전환 버튼이 있다(소속이 하나면 조직 선택이 바로 주문으로 되돌린다).
  canSwitch: boolean;
  userId: string;
  displayName: string;
};

export const ShellContext = createContext<ShellValue | null>(null);

export function useShell(): ShellValue {
  const value = useContext(ShellContext);
  if (!value) throw new Error("useShell must be used inside <WorkspaceShell>");
  return value;
}
