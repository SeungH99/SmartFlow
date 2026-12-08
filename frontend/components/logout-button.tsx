"use client";

import { useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { logout, readSession } from "@/lib/auth";
import { cn } from "@/lib/utils";

// floatingAlert: 머리글처럼 자리가 좁은 곳에서 오류 알림이 레이아웃을 밀지 않게, 버튼 아래에 띄운다(오른쪽 끝 정렬).
// 사이드바와 모바일 메뉴 안에서는 버튼 아래에 흐름대로 놓는다.
export function LogoutButton({ floatingAlert = false }: { floatingAlert?: boolean }) {
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    const result = await logout();
    if (result === "ok" || result === "signed-out" || (await readSession()).status === "signed-out") {
      document.documentElement.dataset.sessionStale = "true";
      window.location.replace("/login");
      return;
    }

    setError(result === "csrf"
      ? "로그아웃 요청을 확인하지 못했습니다. 다시 시도하면 보안 정보를 새로 받아옵니다."
      : "로그아웃 상태를 확인하지 못했습니다. 연결을 확인한 후 다시 시도하세요.");
    busy.current = false;
    setLoading(false);
  }

  return (
    <div className={cn("grid justify-items-start gap-2", floatingAlert && "relative justify-items-end")}>
      <Button type="button" loading={loading} loadingLabel="로그아웃 중" onClick={submit}>로그아웃</Button>
      {error && (
        <InlineAlert tone="danger" title={error}
          className={cn(floatingAlert && "absolute top-full right-0 z-popover mt-2 w-75 max-w-[80vw]")} />
      )}
    </div>
  );
}
