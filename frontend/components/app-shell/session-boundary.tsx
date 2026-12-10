"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SessionExpired } from "@/components/access-state";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setProblemListener } from "@/lib/api";
import { passwordPath } from "@/lib/auth";
import { AuthRequiredContext, QueryProvider } from "@/lib/query";

// 셸 전체를 감싼다. 조회나 쓰기가 403 AUTH_REQUIRED를 받으면(AuthRequiredContext) 셸과 업무 데이터를 모두 지우고
// 세션 만료 화면으로 바꾼다(SB-09-3 3번). 자식을 그리지 않으므로 QueryClient의 조회 캐시와 화면 상태도 함께 사라진다.
// 세션 만료는 쓰기 보관을 지우지 않는다(다시 로그인한 뒤 결과 확인을 이어 할 수 있다, Rulings G18).
export function SessionBoundary({ userId, orgId, children }: { userId: string; orgId: string; children: ReactNode }) {
  const [expired, setExpired] = useState(false);
  const expire = useCallback(() => setExpired(true), []);

  // 어느 조회나 쓰기든 서버가 403 PASSWORD_CHANGE_REQUIRED로 답하면 비밀번호 변경 화면으로, 403 MEMBERSHIP_INACTIVE로 답하면
  // 같은 주소를 다시 연다(서버가 「이 조직에 접근할 수 없습니다」를 그린다). 쓰기 보관은 지우지 않는다(결과 확인은 다른 조직에서도 이어 간다).
  useEffect(() => {
    let moving = false;
    setProblemListener((problem) => {
      if (moving) return;
      moving = true;
      if (problem.code === "PASSWORD_CHANGE_REQUIRED") window.location.assign(passwordPath);
      else window.location.reload();
    });
    return () => setProblemListener(null);
  }, []);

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
