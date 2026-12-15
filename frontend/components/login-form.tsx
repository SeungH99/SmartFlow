"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { entryPath, login, passwordPath, readSession } from "@/lib/auth";

type LoginError = "username" | "password" | "credentials" | "csrf" | "network" | "session" | "rate-limited" | null;

// 인증 실패의 제목과 본문은 시안(SB ERP-S01 7번)의 문구다. 나머지는 시안이 그리지 않는 상태라 기존 문구를 둔다.
const messages = {
  username: "계정을 입력하세요.",
  password: "비밀번호를 입력하세요.",
  credentials: "계정 또는 비밀번호가 맞지 않습니다",
  csrf: "로그인 요청을 확인하지 못했습니다. 다시 시도하면 보안 정보를 새로 받아옵니다.",
  network: "연결 상태를 확인한 후 다시 시도하세요.",
  session: "로그인했습니다. 소속을 불러오지 못했습니다.",
  // 요청 제한(429 RATE_LIMITED)은 서버 문구를 그대로 보인다. 아래는 본문이 문구를 싣지 않았을 때만 쓴다.
  "rate-limited": "요청이 너무 많습니다",
};

const credentialsBody = "비밀번호를 다시 입력하세요.";
const rateLimitedBody = "잠시 뒤 다시 시도하세요.";

// 서버가 요청 제한을 알린 문구(제목, 설명, 안내). 없으면 위의 기본 문구를 쓴다.
type RateLimitText = { title?: string; detail?: string; recovery?: string };

// 라벨 뒤의 "필수"는 눈으로 보는 표시다. 입력에 required가 있어 보조 기술은 이미 필수로 읽으므로 이름에서 뺀다.
function Label({ htmlFor, children }: { htmlFor: string; children: string }) {
  return (
    <label htmlFor={htmlFor} className="text-label text-muted">
      {children}{" "}
      <span aria-hidden="true" className="ml-1 font-normal text-subtle">필수</span>
    </label>
  );
}

export function LoginForm() {
  const [phase, setPhase] = useState<"form" | "login" | "session" | "retry">("form");
  const [error, setError] = useState<LoginError>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [limitText, setLimitText] = useState<RateLimitText>({});
  const busy = useRef(false);
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  // 빈 칸 검증이 실패하면 포커스를 옮기지 않고(누른 버튼에 둔다) assertive 영역이 한 번 읽고 그 칸이 흔들린다(DESIGN Decisions 145, 146).
  const validation = useValidationFeedback();
  // 요청 중에도 입력은 잠그지 않는다. 같은 동작만 막으면 되므로 버튼만 막는다(DESIGN Decisions 35, 2026-12-06 사용자 결정).
  const loading = phase === "login" || phase === "session";

  useEffect(() => {
    // 빈 칸 오류는 포커스를 옮기지 않는다. 인증 실패와 서버 쪽 실패는 알림이 포커스를 받는다(DESIGN InlineAlert, 시안 ERP-S01 7번).
    if (error && error !== "username" && error !== "password") feedback.current?.focus();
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
      // 임시 비밀번호로 들어왔으면 비밀번호를 바꾸기 전에는 다른 화면이 없다(서버가 다른 API를 막는다).
      window.location.replace(session.mustChangePassword ? passwordPath : entryPath(session.organizations));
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
      validation.fail(messages[field], [field]);
      return;
    }
    validation.clear();

    busy.current = true;
    setError(null);
    // 보이게 해 둔 비밀번호가 응답을 기다리는 동안과 연결 실패 뒤에 평문으로 남지 않게 한다.
    setShowPassword(false);
    setPhase("login");
    const result = await login(account, secret);
    if (result === "ok") {
      clearPassword();
      await finishSession();
    } else if (typeof result === "object") {
      // 429 RATE_LIMITED: 비밀번호가 틀린 것이 아니므로 입력은 지우지 않는다(가린 채로 남는다).
      setLimitText({ title: result.title, detail: result.detail, recovery: result.recovery });
      setPhase("form");
      setError("rate-limited");
      busy.current = false;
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

  // 필드 검증(빈 값)만 입력을 오류로 표시한다. 인증 실패는 알림이 전하고 입력 테두리는 중립이다(시안 7번).
  const usernameInvalid = error === "username";
  const passwordInvalid = error === "password";
  // 인증에 실패해 비밀번호를 지웠을 때만 도움말을 보인다(시안 8번).
  const wiped = error === "credentials";

  return (
    <>
      {error && (
        <InlineAlert tone="danger" id="login-error" ref={feedback} title={error === "rate-limited" ? limitText.title ?? messages[error] : messages[error]}
          announcedElsewhere={error === "username" || error === "password"}>
          {error === "credentials" && credentialsBody}
          {error === "rate-limited" && ([limitText.detail, limitText.recovery].filter(Boolean).join(" ") || rateLimitedBody)}
        </InlineAlert>
      )}
      <ValidationLive announcement={validation.announcement} />
      <p className="sr-only" role="status">
        {phase === "login" ? "로그인하는 중입니다" : phase === "session" ? "소속을 불러오는 중" : ""}
      </p>
      {phase === "retry" || phase === "session" ? (
        <Button type="button" variant="primary" className="min-h-11 w-full" onClick={retry} loading={loading}>
          {loading ? "소속을 불러오는 중" : "소속 다시 불러오기"}
        </Button>
      ) : (
        <form className="grid gap-4" method="post" noValidate onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor="username">계정</Label>
            <Input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none"
              spellCheck={false} autoFocus required ref={username}
              aria-invalid={usernameInvalid || undefined} aria-describedby={usernameInvalid ? "login-error" : undefined} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">비밀번호</Label>
            <PasswordInput id="password" name="password" autoComplete="current-password"
              required ref={password} visible={showPassword} onVisibleChange={setShowPassword}
              aria-invalid={passwordInvalid || undefined}
              aria-describedby={[passwordInvalid && "login-error", wiped && "password-help"].filter(Boolean).join(" ") || undefined} />
            {wiped && <p id="password-help" className="text-caption text-subtle">보안을 위해 비밀번호를 지웠습니다.</p>}
          </div>
          <Button type="submit" variant="primary" className="min-h-11 w-full" loading={loading}>
            {loading ? "로그인 중" : "로그인"}
          </Button>
          <p className="mt-2 text-caption text-muted max-md:mt-3">비밀번호를 잊었으면 관리자에게 초기화를 요청하세요.</p>
        </form>
      )}
    </>
  );
}
