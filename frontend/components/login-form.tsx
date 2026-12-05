"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { entryPath, login, readSession } from "@/lib/auth";

type LoginError = "username" | "password" | "credentials" | "csrf" | "network" | "session" | null;

const messages = {
  username: "계정을 입력하세요.",
  password: "비밀번호를 입력하세요.",
  credentials: "계정과 비밀번호를 확인하세요.",
  csrf: "로그인 요청을 확인하지 못했습니다. 다시 시도하면 보안 정보를 새로 받아옵니다.",
  network: "연결 상태를 확인한 후 다시 시도하세요.",
  session: "로그인했습니다. 소속을 불러오지 못했습니다.",
};

export function LoginForm() {
  const [phase, setPhase] = useState<"form" | "login" | "session" | "retry">("form");
  const [error, setError] = useState<LoginError>(null);
  const [showPassword, setShowPassword] = useState(false);
  const busy = useRef(false);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  // 요청 중에도 입력은 잠그지 않는다. 같은 동작만 막으면 되므로 버튼만 막는다(DESIGN Decisions 35, 2026-12-06 사용자 결정).
  const loading = phase === "login" || phase === "session";

  useEffect(() => {
    if (error === "username") username.current?.focus();
    else if (error === "password" || error === "credentials") password.current?.focus();
    else if (error) feedback.current?.focus();
  }, [error]);

  // 비밀번호를 지울 때는 보기 상태도 함께 되돌린다(DESIGN Decisions 34). 요청 중에 다시 켰더라도 다음에 치는 비밀번호가 드러나지 않는다.
  function clearPassword() {
    if (password.current) password.current.value = "";
    setShowPassword(false);
  }

  async function finishSession() {
    setPhase("session");
    setError(null);
    const session = await readSession();
    if (session.status === "active") {
      window.location.replace(entryPath(session.organizations));
    } else if (session.status === "signed-out") {
      setPhase("form");
      setError("credentials");
      busy.current = false;
    } else {
      setPhase("retry");
      setError("session");
      busy.current = false;
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;

    const account = username.current?.value.trim();
    const secret = password.current?.value;
    if (!account || !secret) {
      const field = !account ? "username" : "password";
      setError(field);
      (field === "username" ? username : password).current?.focus();
      return;
    }

    busy.current = true;
    setError(null);
    // 보이게 해 둔 비밀번호가 응답을 기다리는 동안과 연결 실패 뒤에 평문으로 남지 않게 한다.
    setShowPassword(false);
    setPhase("login");
    const result = await login(account, secret);
    if (result === "ok") {
      clearPassword();
      await finishSession();
    } else {
      const credentials = result === "signed-out" || result === "invalid";
      if (credentials) clearPassword();
      setPhase("form");
      setError(credentials ? "credentials" : result === "csrf" ? "csrf" : "network");
      busy.current = false;
    }
  }

  function retry() {
    if (busy.current) return;
    busy.current = true;
    void finishSession();
  }

  const usernameInvalid = error === "username" || error === "credentials";
  const passwordInvalid = error === "password" || error === "credentials";

  return (
    <>
      {error && <InlineAlert tone="danger" id="login-error" ref={feedback} title={messages[error]} />}
      <p className="sr-only" role="status">
        {phase === "login" ? "로그인하는 중입니다" : phase === "session" ? "소속을 불러오는 중" : ""}
      </p>
      {phase === "retry" || phase === "session" ? (
        <Button type="button" variant="primary" className="w-full" onClick={retry} loading={loading}>
          {loading ? "소속을 불러오는 중" : "소속 다시 불러오기"}
        </Button>
      ) : (
        <form className="login-form" method="post" noValidate onSubmit={submit}>
          <div className="grid gap-2">
            <label htmlFor="username" className="text-label text-muted">계정</label>
            <Input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none"
              spellCheck={false} autoFocus required ref={username}
              aria-invalid={usernameInvalid || undefined} aria-describedby={usernameInvalid ? "login-error" : undefined} />
          </div>
          <div className="grid gap-2">
            <label htmlFor="password" className="text-label text-muted">비밀번호</label>
            <PasswordInput id="password" name="password" autoComplete="current-password"
              required ref={password} visible={showPassword} onVisibleChange={setShowPassword}
              aria-invalid={passwordInvalid || undefined} aria-describedby={passwordInvalid ? "login-error" : undefined} />
          </div>
          <Button type="submit" variant="primary" className="w-full" loading={loading}>
            {loading ? "로그인 중" : "로그인"}
          </Button>
        </form>
      )}
    </>
  );
}
