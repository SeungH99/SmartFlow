"use client";

import { useRef, useState } from "react";
import { logout, readSession } from "@/lib/auth";

export function LogoutButton() {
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
    <div className="logout-control">
      <button className="button secondary logout-button" type="button" disabled={loading} onClick={submit}>
        {loading ? "로그아웃 중" : "로그아웃"}
      </button>
      {error && <p className="notice error" role="alert">{error}</p>}
    </div>
  );
}
