"use client";

import { useCallback, useState, type ReactNode } from "react";
import { SessionExpired } from "@/components/access-state";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";

// 셸 전체를 감싼다. 조회나 쓰기가 403 AUTH_REQUIRED를 받으면(AuthRequiredContext) 셸과 업무 데이터를 모두 지우고
// 세션 만료 화면으로 바꾼다(SB-09-3 3번). 자식을 그리지 않으므로 QueryClient의 조회 캐시와 화면 상태도 함께 사라진다.
// 세션 만료는 쓰기 보관을 지우지 않는다(다시 로그인한 뒤 결과 확인을 이어 할 수 있다, Rulings G18).
export function SessionBoundary({ userId, orgId, children }: { userId: string; orgId: string; children: ReactNode }) {
  const [expired, setExpired] = useState(false);
  const expire = useCallback(() => setExpired(true), []);

  return (
    <AuthRequiredContext.Provider value={expire}>
      {expired ? (
        <SessionExpired />
      ) : (
        <QueryProvider userId={userId} orgId={orgId}>
          <ToastProvider>
            <TooltipProvider>{children}</TooltipProvider>
          </ToastProvider>
        </QueryProvider>
      )}
    </AuthRequiredContext.Provider>
  );
}
