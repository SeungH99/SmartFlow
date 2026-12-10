"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PasswordInput } from "@/components/ui/password-input";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { changePassword, entryPath, passwordPath, readSession } from "@/lib/auth";

// ERP-S13 비밀번호 변경 (SB-ERP-S13-1440, -390, Decisions 158, D7). 임시 비밀번호로 로그인한 사용자가 바꾸기 전까지 쓰는 유일한 화면이다.
//   열면 포커스는 현재 비밀번호 칸이다. 칸 세 개(현재 · 새 · 새 확인), 보기 토글, 전폭 [비밀번호 변경] 하나가 이 화면의 accent다.
//   필수 입력이 비면(Decisions 145, 146) 포커스를 옮기지 않고 칸 오류와 assertive 알림, 빈 칸 흔들림으로 알린다. 확인이 다르면
//   서버에 보내지 않고 확인 칸 오류다. 현재 비밀번호가 틀리면(400 INVALID_CURRENT_PASSWORD) danger 알림과 칸 오류이고 입력은 그대로다.
//   새 비밀번호가 규칙에 맞지 않으면(400 INVALID_INPUT) 서버의 문구가 새 비밀번호 칸 오류다(규칙 문구는 장에 없어 서버가 알려 준다).
//   보내는 동안 버튼은 aria-busy이고 라벨은 「변경 중」, 입력은 잠긴다. 성공하면 토스트 없이 첫 화면으로 간다(첫 화면이 곧 확인이다).
//   비밀번호는 쓰기 보관(useWrite, localStorage)에 넣지 않는다. 이 폼이 요청을 직접 보내고 응답이 없으면 같은 입력으로 다시 누르게 한다.

type FieldKey = "current" | "next" | "confirm";
type Phase = "form" | "sending" | "done";
type Failure = "wrong-current" | "csrf" | "not-sent" | "unavailable" | "signed-out" | "protected" | null;

// 이미 바뀐 것을 알았을 때 안내 문구를 읽을 시간을 주고 첫 화면으로 간다.
const alreadyChangedHoldMs = 1500;

const requiredMessages: Record<FieldKey, string> = {
  current: "현재 비밀번호를 입력하세요",
  next: "새 비밀번호를 입력하세요",
  confirm: "새 비밀번호를 한 번 더 입력하세요",
};
const mismatchMessage = "새 비밀번호가 서로 다릅니다";
const wrongCurrentField = "현재 비밀번호를 다시 입력하세요";

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

function Field({ id, label, error, errorId, children }: { id: string; label: string; error?: string | null; errorId: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-label text-muted">
        {label} <span aria-hidden="true" className="ml-1 font-normal text-subtle">필수</span>
      </label>
      {children}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </div>
  );
}

export function PasswordForm() {
  const ids = { current: useId(), next: useId(), confirm: useId(), currentError: useId(), nextError: useId(), confirmError: useId() };
  const [values, setValues] = useState<Record<FieldKey, string>>({ current: "", next: "", confirm: "" });
  const [shown, setShown] = useState<Record<FieldKey, boolean>>({ current: false, next: false, confirm: false });
  const [submitted, setSubmitted] = useState(false);
  const [phase, setPhase] = useState<Phase>("form");
  const [failure, setFailure] = useState<Failure>(null);
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | undefined>(undefined);
  const [protectedMessage, setProtectedMessage] = useState("");
  // 비밀번호는 이미 바뀌었다(응답을 받기 전에 처리됐다). 첫 화면으로 가기 전의 안내다.
  const [alreadyChanged, setAlreadyChanged] = useState(false);
  const busy = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const validation = useValidationFeedback();
  const sending = phase === "sending" || phase === "done";

  useEffect(() => {
    if (failure) alertRef.current?.focus();
  }, [failure]);

  function set(key: FieldKey, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
    // 고치는 칸의 서버 오류는 사라진다.
    if (key === "next") setServerMessage(null);
    if (key === "current" && failure === "wrong-current") setFailure(null);
  }

  const errors: Record<FieldKey, string | null> = {
    current: submitted && values.current === "" ? requiredMessages.current : failure === "wrong-current" ? wrongCurrentField : null,
    next: submitted && values.next === "" ? requiredMessages.next : serverMessage,
    confirm:
      submitted && values.confirm === ""
        ? requiredMessages.confirm
        : submitted && values.next !== "" && values.confirm !== values.next
          ? mismatchMessage
          : null,
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    setSubmitted(true);
    setFailure(null);
    setServerMessage(null);

    const empty = (["current", "next", "confirm"] as const).filter((key) => values[key] === "");
    if (empty.length > 0) {
      // 비어 있는 필수 칸만 흔든다. 포커스는 누른 버튼에 둔다(Decisions 145, 146).
      validation.fail(empty.map((key) => requiredMessages[key]).join(". "), empty.map((key) => ids[key]), empty.length);
      return;
    }
    if (values.next !== values.confirm) {
      validation.fail(mismatchMessage, []);
      return;
    }
    validation.clear();

    busy.current = true;
    setPhase("sending");
    setShown({ current: false, next: false, confirm: false });
    const result = await changePassword(values.current, values.next);

    if (result.kind === "ok") {
      setPhase("done");
      setValues({ current: "", next: "", confirm: "" });
      const session = await readSession();
      window.location.replace(
        session.status === "active" ? (session.mustChangePassword ? passwordPath : entryPath(session.organizations)) : "/login",
      );
      return;
    }
    setPhase("form");
    busy.current = false;
    setRequestId("requestId" in result ? result.requestId : undefined);
    if (result.kind === "wrong-current") {
      // 이전 요청의 응답이 오지 않았지만 서버에서는 바뀌었을 수 있다. 그러면 지금 보낸 옛 임시 비밀번호가 틀린 것이 당연하다.
      // 세션이 더 이상 변경 대기가 아니면 이미 바뀐 것이므로 틀렸다고 알리지 않고 첫 화면으로 보낸다.
      const session = await readSession();
      if (session.status === "active" && !session.mustChangePassword) {
        busy.current = true;
        setPhase("done");
        setAlreadyChanged(true);
        setTimeout(() => window.location.replace(entryPath(session.organizations)), alreadyChangedHoldMs);
        return;
      }
      // 포커스는 알림으로 간다(위의 효과). 칸에는 오류 문구와 aria-invalid만 건다.
      setFailure("wrong-current");
    } else if (result.kind === "invalid") {
      setServerMessage(result.message);
      document.getElementById(ids.next)?.focus();
    } else if (result.kind === "protected") {
      setProtectedMessage(result.message);
      setFailure("protected");
    } else {
      setFailure(result.kind);
    }
  }

  const alert =
    failure === "wrong-current" ? (
      <InlineAlert
        ref={alertRef}
        tone="danger"
        data-slot="wrong-current-alert"
        title="현재 비밀번호가 맞지 않습니다"
        meta={<>{requestId && <span>요청 ID <span className="font-mono text-mono-sm">{requestId}</span> · </span>}<SupportInfo code="INVALID_CURRENT_PASSWORD" status={400} /></>}
      >
        임시 비밀번호를 다시 확인해 입력하세요. 잃어버렸다면 관리자에게 재설정을 요청하세요.
      </InlineAlert>
    ) : failure === "csrf" ? (
      <InlineAlert ref={alertRef} tone="warning" title="요청을 확인하지 못했습니다">
        세션 정보를 다시 준비했습니다. 입력은 그대로이니 한 번 더 누르세요.
      </InlineAlert>
    ) : failure === "not-sent" ? (
      <InlineAlert ref={alertRef} tone="danger" title="비밀번호 변경 요청을 보내지 못했습니다">
        바뀐 것은 없습니다. 연결 상태를 확인한 후 다시 시도하세요.
      </InlineAlert>
    ) : failure === "unavailable" ? (
      <InlineAlert
        ref={alertRef}
        tone="warning"
        title="변경 결과를 확인하지 못했습니다"
        meta={requestId ? <span>요청 ID <span className="font-mono text-mono-sm">{requestId}</span></span> : undefined}
      >
        연결 상태를 확인한 후 다시 시도하세요. 이미 바뀌었다면 새 비밀번호로 다시 로그인하세요.
      </InlineAlert>
    ) : failure === "protected" ? (
      <InlineAlert
        ref={alertRef}
        tone="danger"
        data-slot="demo-account-alert"
        title="공개 데모 계정은 바꿀 수 없습니다"
        meta={<SupportInfo code="DEMO_ACCOUNT_PROTECTED" status={403} />}
      >
        {protectedMessage}
      </InlineAlert>
    ) : failure === "signed-out" ? (
      <InlineAlert
        ref={alertRef}
        tone="danger"
        title="로그인이 만료됐습니다"
        actions={<Button asChild size="sm"><a href="/login">로그인</a></Button>}
        meta={<SupportInfo code="AUTH_REQUIRED" status={403} />}
      >
        다시 로그인한 뒤 비밀번호를 바꾸세요.
      </InlineAlert>
    ) : null;

  const describedBy = (key: FieldKey, error: string | null) => (error ? ids[`${key}Error` as const] : undefined);

  return (
    <form noValidate onSubmit={submit} aria-busy={phase === "sending" || undefined} className="grid gap-4">
      <InlineAlert tone="info" data-slot="temporary-password-notice" title="임시 비밀번호로 로그인했습니다">
        새 비밀번호를 정하면 업무 화면으로 이동합니다. 그전에는 이 화면만 쓸 수 있습니다.
      </InlineAlert>
      {alert}
      {alreadyChanged && (
        <InlineAlert tone="success" data-slot="already-changed-notice" title="비밀번호는 이미 바뀌었습니다">
          앞서 보낸 요청이 처리됐습니다. 업무 화면으로 이동합니다.
        </InlineAlert>
      )}
      <Field id={ids.current} label="현재 비밀번호(임시)" error={errors.current} errorId={ids.currentError}>
        <PasswordInput
          id={ids.current}
          name="current-password"
          autoComplete="current-password"
          autoFocus
          readOnly={sending}
          value={values.current}
          visible={shown.current}
          onVisibleChange={(visible) => setShown((previous) => ({ ...previous, current: visible }))}
          onChange={(event) => set("current", event.target.value)}
          aria-invalid={errors.current ? true : undefined}
          aria-describedby={describedBy("current", errors.current)}
        />
      </Field>
      <Field id={ids.next} label="새 비밀번호" error={errors.next} errorId={ids.nextError}>
        <PasswordInput
          id={ids.next}
          name="new-password"
          autoComplete="new-password"
          readOnly={sending}
          value={values.next}
          visible={shown.next}
          onVisibleChange={(visible) => setShown((previous) => ({ ...previous, next: visible }))}
          onChange={(event) => set("next", event.target.value)}
          aria-invalid={errors.next ? true : undefined}
          aria-describedby={describedBy("next", errors.next)}
        />
      </Field>
      <Field id={ids.confirm} label="새 비밀번호 확인" error={errors.confirm} errorId={ids.confirmError}>
        <PasswordInput
          id={ids.confirm}
          name="new-password-confirm"
          autoComplete="new-password"
          readOnly={sending}
          value={values.confirm}
          visible={shown.confirm}
          onVisibleChange={(visible) => setShown((previous) => ({ ...previous, confirm: visible }))}
          onChange={(event) => set("confirm", event.target.value)}
          aria-invalid={errors.confirm ? true : undefined}
          aria-describedby={describedBy("confirm", errors.confirm)}
        />
      </Field>
      <Button type="submit" variant="primary" className="min-h-11 w-full" loading={sending} loadingLabel="변경 중">
        비밀번호 변경
      </Button>
      <ValidationLive announcement={validation.announcement} />
    </form>
  );
}
