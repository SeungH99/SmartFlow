"use client";

import { useRef, useState } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { logout, readSession } from "@/lib/auth";
import { browserWriteStore } from "@/lib/write-store";
import { cn } from "@/lib/utils";

const csrfMessage = "로그아웃 요청을 확인하지 못했습니다. 다시 시도하면 보안 정보를 새로 받아옵니다.";
const unavailableMessage = "로그아웃 상태를 확인하지 못했습니다. 연결을 확인한 후 다시 시도하세요.";

// 로그아웃 요청과 그 뒤 처리. 로그아웃 버튼(조직 선택 화면)과 사용자 메뉴의 로그아웃 항목이 함께 쓴다.
// 성공하거나 이미 로그아웃 상태이면 화면 데이터를 지우고(cleanup) 로그인으로 이동한다.
// cleanup의 기본은 쓰기 보관을 지우는 것이다(입고와 초안 작성은 본문 없는 표시로 바뀐다, Rulings G18).
// 셸 안에서는 useLogoutCleanup()의 함수를 넘겨 조회 캐시까지 비운다. 세션 만료는 이 경로를 타지 않으므로 정리하지 않는다.
export function useLogout(cleanup: () => void = () => browserWriteStore().clearOnLogout()) {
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
      cleanup();
      document.documentElement.dataset.sessionStale = "true";
      window.location.replace("/login");
      return;
    }

    setError(result === "csrf" ? csrfMessage : unavailableMessage);
    busy.current = false;
    setLoading(false);
  }

  return { loading, error, submit };
}

// floatingAlert: 머리글처럼 자리가 좁은 곳에서 오류 알림이 레이아웃을 밀지 않게, 버튼 아래에 띄운다(오른쪽 끝 정렬).
// 사이드바와 모바일 메뉴 안에서는 버튼 아래에 흐름대로 놓는다.
export function LogoutButton({ floatingAlert = false }: { floatingAlert?: boolean }) {
  const { loading, error, submit } = useLogout();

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
