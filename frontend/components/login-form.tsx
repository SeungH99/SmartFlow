"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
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
  const busy = useRef(false);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const loading = phase === "login" || phase === "session";

  useEffect(() => {
    if (error === "username") username.current?.focus();
    else if (error === "password" || error === "credentials") password.current?.focus();
    else if (error) feedback.current?.focus();
  }, [error]);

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
    setPhase("login");
    const result = await login(account, secret);
    if (result === "ok") {
      if (password.current) password.current.value = "";
      await finishSession();
    } else {
      const credentials = result === "signed-out" || result === "invalid";
      if (credentials && password.current) password.current.value = "";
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
      {error && (
        <p id="login-error" className="notice error" ref={feedback} role="alert" tabIndex={-1}>
          {messages[error]}
        </p>
      )}
      <p className="sr-only" role="status">
        {phase === "login" ? "로그인 중" : phase === "session" ? "소속을 불러오는 중" : ""}
      </p>
      {phase === "retry" || phase === "session" ? (
        <button type="button" className="button primary full-width" onClick={retry} disabled={loading}>
          {loading ? "소속을 불러오는 중" : "소속 다시 불러오기"}
        </button>
      ) : (
        <form className="login-form" method="post" noValidate onSubmit={submit} aria-busy={loading}>
          <div className="field">
            <label htmlFor="username">계정</label>
            <input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none"
              spellCheck={false} autoFocus required readOnly={loading} ref={username}
              aria-invalid={usernameInvalid || undefined} aria-describedby={usernameInvalid ? "login-error" : undefined} />
          </div>
          <div className="field">
            <label htmlFor="password">비밀번호</label>
            <input id="password" name="password" type="password" autoComplete="current-password"
              required readOnly={loading} ref={password}
              aria-invalid={passwordInvalid || undefined} aria-describedby={passwordInvalid ? "login-error" : undefined} />
          </div>
          <button className="button primary full-width" type="submit" disabled={loading}>
            {loading ? "로그인 중" : "로그인"}
          </button>
        </form>
      )}
    </>
  );
}
