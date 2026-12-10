"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { useShell } from "@/components/app-shell/shell-context";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { InlineAlert } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { parseMemberRow, parseMemberSecret, type MemberRow, type MemberRole, type MemberSecret } from "@/lib/erp";
import { subjectParticle } from "@/lib/korean";
import {
  departmentMaxLength,
  isBlank,
  isValidUsername,
  memberLabel,
  memberLeaveSummary,
  membersListHref,
  nameMaxLength,
  requiredMessages,
  roleOptions,
  usernameCharsMessage,
  usernameMaxLength,
  usernameTakenMessage,
} from "@/lib/members";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { blockedCodes, footerClasses, ModalFrame, WriteAlerts } from "./member-modal";

// ERP-S12의 대화상자들 (SB-ERP-S12-1440-password, -1440-deactivate, -390, SB-09-1 입력 폐기, SB-09-2·SB-09-4 쓰기 결과, Decisions 158, 159).
//   AddDialog      구성원 추가. 아이디, 이름, 역할(라디오), 부서(선택). 열면 포커스는 아이디 칸이다. 서버의 409 아이디 중복은 아이디 칸 오류다.
//   RoleDialog     역할 변경. 라디오 세 개와 「다음 요청부터 바로 반영됩니다. 지금 로그인해 있는 화면에도 바로 적용됩니다.」.
//   ConfirmDialog  비활성, 비밀번호 재설정, 사용으로 바꾸기 확인(alertdialog). 열면 포커스는 [돌아가기]다.
//   SecretDialog   임시 비밀번호 한 번. [복사], 경고, [닫기]뿐이고 Esc와 배경 클릭으로는 닫히지 않는다.
//   ManageSheet    390px에서 행을 누르면 열리는 관리 시트(역할 변경, 비밀번호 재설정, 비활성).
// 비밀번호는 쓰기 보관(localStorage)에 들어가지 않는다: 요청 본문에 비밀번호가 없고(서버가 만든다), 응답의 비밀번호는 이 화면의 상태에만 있다.

export type MemberResult =
  | { kind: "added"; secret: MemberSecret }
  | { kind: "changed"; member: MemberRow | null }
  | { kind: "reset"; secret: MemberSecret; member: MemberRow }
  // 404: 다른 곳에서 사라진 구성원이다. 화면이 목록을 다시 읽는다.
  | { kind: "missing"; member: MemberRow }
  // 2xx인데 본문을 읽을 수 없다: 처리됐을 수 있다. 대화상자가 알리고 화면이 목록을 다시 읽는다.
  | { kind: "unreadable" };

// 본문을 읽지 못한 성공(추가와 비밀번호 재설정). 임시 비밀번호는 다시 볼 수 없으므로 목록에서 확인하고 필요하면 새로 만든다.
function UnreadableAlert({ action }: { action: string }) {
  return (
    <InlineAlert tone="warning" data-slot="member-unreadable-alert" title="서버의 응답을 읽지 못했습니다">
      {action}이 처리됐는지 알 수 없어 목록을 다시 읽었습니다. 목록에서 확인하고, 임시 비밀번호가 필요하면 [비밀번호 재설정]으로 새로 만드세요.
    </InlineAlert>
  );
}

type CommonProps = { open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus: (event: Event) => void };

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

function Field({ id, label, required = false, help, helpId, error, errorId, children }: {
  id: string;
  label: string;
  required?: boolean;
  help?: ReactNode;
  helpId?: string;
  error?: string | null;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-label text-muted">
        {label} {required && <span className="ml-1 font-normal text-subtle">필수</span>}
      </label>
      {children}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
      {help && <p id={helpId} className="text-caption text-subtle">{help}</p>}
    </div>
  );
}

function focusById(id: string) {
  document.getElementById(id)?.focus();
}

// ---------------------------------------------------------------------------------------------------------------------
// 구성원 추가

type AddErrors = { username?: string; name?: string; role?: string; department?: string; other: string[] };

function readAddErrors(outcome: WriteOutcome): AddErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: AddErrors = { other: [] };
  const fields = { "/username": "username", "/name": "name", "/role": "role", "/department": "department" } as const;
  for (const error of problem.errors) {
    const key = fields[error.field as keyof typeof fields];
    if (key && errors[key] === undefined) errors[key] = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  if (!errors.username && !errors.name && !errors.role && !errors.department && errors.other.length === 0) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

export function AddDialog({ open, onOpenChange, onCloseAutoFocus, onResult }: CommonProps & { onResult: (result: MemberResult) => void }) {
  const { organization } = useShell();
  const narrow = useNarrow();
  const ids = {
    username: useId(), usernameError: useId(), name: useId(), nameError: useId(), role: useId(), roleError: useId(),
    department: useId(), departmentHelp: useId(), departmentError: useId(),
  };
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<MemberRole | "">("");
  const [department, setDepartment] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<AddErrors | null>(null);
  const [usernameTaken, setUsernameTaken] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const validation = useValidationFeedback();
  const write = useWrite({ action: "member-create" });
  const state = write.state;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const unconfirmed = state.status === "unconfirmed" || (sending && state.phase === "recheck");
  const elsewhere = state.status === "elsewhere";
  const locked = write.locked;
  const feet = footerClasses(narrow);

  const dirty = unconfirmed ? false : [username, name, department].some((value) => value.trim() !== "") || role !== "";

  const localErrors = {
    username: submitted ? (isBlank(username) ? requiredMessages.username : !isValidUsername(username) ? usernameCharsMessage : null) : null,
    name: submitted && isBlank(name) ? requiredMessages.name : null,
    role: submitted && role === "" ? requiredMessages.role : null,
  };
  const usernameError = serverErrors?.username ?? localErrors.username ?? (usernameTaken ? usernameTakenMessage : null);
  const nameError = serverErrors?.name ?? localErrors.name;
  const roleError = serverErrors?.role ?? localErrors.role;

  function requestClose() {
    if (sending) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      const secret = parseMemberSecret(result.data);
      if (secret) {
        onResult({ kind: "added", secret });
      } else {
        setUnreadable(true);
        onResult({ kind: "unreadable" });
      }
      return;
    }
    if (kind === "invalid-input") {
      const errors = readAddErrors(result);
      setServerErrors(errors);
      if (errors?.username !== undefined) focusById(ids.username);
      else if (errors?.name !== undefined) focusById(ids.name);
      else if (errors?.department !== undefined) focusById(ids.department);
      return;
    }
    if (kind === "rejected" && result.problem?.code === "USERNAME_ALREADY_EXISTS") {
      setUsernameTaken(true);
      focusById(ids.username);
    }
  }

  async function attempt() {
    if (locked) return;
    setSubmitted(true);
    setServerErrors(null);
    setUsernameTaken(false);
    const empty: string[] = [];
    const messages: string[] = [];
    if (isBlank(username)) { empty.push(ids.username); messages.push(`아이디: ${requiredMessages.username}`); }
    if (isBlank(name)) { empty.push(ids.name); messages.push(`이름: ${requiredMessages.name}`); }
    if (role === "") { empty.push(ids.role); messages.push(`역할: ${requiredMessages.role}`); }
    if (empty.length > 0) {
      // 비어 있는 필수 칸만 흔든다(Decisions 146). 포커스는 누른 버튼에 둔다.
      validation.fail(messages.join(". "), empty, empty.length);
      return;
    }
    if (!isValidUsername(username)) {
      validation.fail(`아이디: ${usernameCharsMessage}`, [], 1);
      return;
    }
    validation.clear();
    handle(await write.submit({ username: username.trim(), name: name.trim(), role, department: department.trim() }));
  }

  async function recheck() {
    handle(await write.recheck());
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  const alerts = (
    <WriteAlerts
      write={write}
      label="구성원 추가"
      hrefToList={membersListHref(organization.id)}
      onRecheck={() => void recheck()}
      onResubmit={() => void attempt()}
      skip={(code) => code === "USERNAME_ALREADY_EXISTS"}
    />
  );
  const otherErrors = state.status === "settled" && state.outcome?.classification.kind === "invalid-input" && serverErrors && serverErrors.other.length > 0;

  return (
    <>
      <ModalFrame
        open={open}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
        slot="member-add-dialog"
        title="구성원 추가"
        description="추가하면 임시 비밀번호를 한 번 보여 줍니다."
        sending={sending}
        onSubmit={submit}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusById(ids.username);
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        footer={
          <>
            <Button type="button" onClick={requestClose} aria-disabled={sending || undefined} className={feet.secondary}>취소</Button>
            <Button type="submit" variant="primary" loading={sendingFirst} loadingLabel="추가 중" disabled={unconfirmed || elsewhere || unreadable} className={feet.primary}>추가</Button>
          </>
        }
      >
        {alerts}
        {unreadable && <UnreadableAlert action="구성원 추가" />}
        {otherErrors && (
          <InlineAlert tone="danger" data-slot="member-input-alert" title="입력을 확인하세요">{serverErrors!.other.join(" ")}</InlineAlert>
        )}
        <Field id={ids.username} label="아이디" required error={usernameError} errorId={ids.usernameError}>
          <div data-shake>
            <Input
              id={ids.username}
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={usernameMaxLength + 16}
              readOnly={locked}
              aria-invalid={usernameError ? true : undefined}
              aria-describedby={usernameError ? ids.usernameError : undefined}
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                setUsernameTaken(false);
                setServerErrors((previous) => (previous ? { ...previous, username: undefined } : previous));
              }}
            />
          </div>
        </Field>
        <Field id={ids.name} label="이름" required error={nameError} errorId={ids.nameError}>
          <div data-shake>
            <Input
              id={ids.name}
              type="text"
              autoComplete="off"
              maxLength={nameMaxLength + 16}
              readOnly={locked}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? ids.nameError : undefined}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setServerErrors((previous) => (previous ? { ...previous, name: undefined } : previous));
              }}
            />
          </div>
        </Field>
        <div className="flex flex-col gap-2">
          <span id={ids.role} className="text-label text-muted">
            역할 <span className="ml-1 font-normal text-subtle">필수</span>
          </span>
          <div data-shake>
            <RadioGroup aria-labelledby={ids.role} aria-describedby={roleError ? ids.roleError : undefined} className="flex-col gap-0">
              {roleOptions.map((option) => (
                <Radio
                  key={option.value}
                  name="member-role"
                  value={option.value}
                  checked={role === option.value}
                  disabled={locked}
                  onChange={() => {
                    setRole(option.value);
                    setServerErrors((previous) => (previous ? { ...previous, role: undefined } : previous));
                  }}
                >
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
          </div>
          {roleError && <FieldError id={ids.roleError}>{roleError}</FieldError>}
        </div>
        <Field
          id={ids.department}
          label="부서"
          help="목록에 보이는 표시용입니다. 권한은 역할이 정합니다."
          helpId={ids.departmentHelp}
          error={serverErrors?.department}
          errorId={ids.departmentError}
        >
          <Input
            id={ids.department}
            type="text"
            autoComplete="off"
            maxLength={departmentMaxLength + 16}
            readOnly={locked}
            aria-invalid={serverErrors?.department ? true : undefined}
            aria-describedby={serverErrors?.department ? `${ids.departmentHelp} ${ids.departmentError}` : ids.departmentHelp}
            value={department}
            onChange={(event) => {
              setDepartment(event.target.value);
              setServerErrors((previous) => (previous ? { ...previous, department: undefined } : previous));
            }}
          />
        </Field>
        <ValidationLive announcement={validation.announcement} />
      </ModalFrame>
      <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <AlertDialogContent>
          <DialogHeader>
            <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
          </DialogHeader>
          <DialogBody>
            <AlertDialogDescription>
              {(() => {
                const summary = memberLeaveSummary({ username, name });
                return `이 창을 닫으면 ${summary}${subjectParticle(summary)} 사라집니다.`;
              })()}
            </AlertDialogDescription>
          </DialogBody>
          <DialogFooter>
            <AlertDialogCancel>계속 편집</AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              onClick={() => {
                setDiscardOpen(false);
                onOpenChange(false);
              }}
            >
              입력 버리고 닫기
            </AlertDialogAction>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 역할 변경

export function RoleDialog({ member, open, onOpenChange, onCloseAutoFocus, onResult }: CommonProps & {
  member: MemberRow;
  onResult: (result: MemberResult) => void;
}) {
  const { organization } = useShell();
  const narrow = useNarrow();
  const groupId = useId();
  const [role, setRole] = useState<MemberRole>(member.role);
  const [gone, setGone] = useState(false);
  const write = useWrite({ action: "member-update", target: member.userId });
  const state = write.state;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const unconfirmed = state.status === "unconfirmed" || (sending && state.phase === "recheck");
  const locked = write.locked || gone;
  const selfBlocked = blockedCodes.includes(state.outcome?.problem?.code ?? "") && state.status === "settled";
  const feet = footerClasses(narrow);

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      onResult({ kind: "changed", member: parseMemberRow(result.data) });
    } else if (kind === "access-denied" && result.problem?.status === 404) {
      setGone(true);
      onResult({ kind: "missing", member });
    }
  }

  async function attempt() {
    if (write.locked) return;
    if (role === member.role) {
      // 바뀐 것이 없다: 보내지 않고 닫는다.
      onOpenChange(false);
      return;
    }
    handle(await write.submit({ role }));
  }

  return (
    <ModalFrame
      open={open}
      onOpenChange={onOpenChange}
      slot="member-role-dialog"
      title={`${member.name} 님의 역할을 바꿉니다`}
      sending={sending}
      onSubmit={(event) => {
        event.preventDefault();
        void attempt();
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        document.querySelector<HTMLInputElement>(`[data-role-group="${groupId}"] input:checked`)?.focus();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      footer={
        <>
          <Button type="button" onClick={() => !sending && onOpenChange(false)} aria-disabled={sending || undefined} className={feet.secondary}>취소</Button>
          {!selfBlocked && (
            <Button type="submit" variant="primary" loading={sendingFirst} loadingLabel="바꾸는 중" disabled={unconfirmed || gone} className={feet.primary}>
              역할 바꾸기
            </Button>
          )}
        </>
      }
    >
      <WriteAlerts
        write={write}
        label="역할 변경"
        hrefToList={membersListHref(organization.id)}
        onRecheck={() => void write.recheck().then(handle)}
        onResubmit={() => void attempt()}
        selfProtect
      />
      {gone && (
        <InlineAlert tone="warning" data-slot="member-gone-alert" title="이 구성원을 찾을 수 없습니다.">
          다른 곳에서 바뀐 구성원입니다. 목록을 다시 불러왔습니다. 이 창을 닫으세요.
        </InlineAlert>
      )}
      <div className="flex flex-col gap-2" data-role-group={groupId}>
        <span id={groupId} className="text-label text-muted">
          역할 <span className="ml-1 font-normal text-subtle">필수</span>
        </span>
        <RadioGroup aria-labelledby={groupId} className="flex-col gap-0">
          {roleOptions.map((option) => (
            <Radio
              key={option.value}
              name="member-role-change"
              value={option.value}
              checked={role === option.value}
              disabled={locked}
              onChange={() => setRole(option.value)}
            >
              {option.label}
            </Radio>
          ))}
        </RadioGroup>
      </div>
      <p className="text-caption text-subtle">다음 요청부터 바로 반영됩니다. 지금 로그인해 있는 화면에도 바로 적용됩니다.</p>
    </ModalFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 확인: 비활성, 비밀번호 재설정, 사용으로 바꾸기

export type ConfirmAction = "deactivate" | "activate" | "reset";

const confirmCopy = {
  deactivate: {
    title: (label: string) => `${label} 님을 비활성으로 바꿀까요?`,
    body: "이 조직의 로그인만 막습니다. 이력은 그대로 남고 다른 조직의 접근은 바뀌지 않습니다. 지금 로그인해 있는 화면에도 바로 적용됩니다.",
    confirm: "비활성으로 바꾸기",
    busy: "바꾸는 중",
    label: "비활성 변경",
    danger: true,
  },
  activate: {
    title: (label: string) => `${label} 님을 사용으로 바꿀까요?`,
    body: "이 조직에 다시 로그인할 수 있습니다. 지금 로그인해 있는 화면에도 바로 적용됩니다.",
    confirm: "사용으로 바꾸기",
    busy: "바꾸는 중",
    label: "사용 변경",
    danger: false,
  },
  reset: {
    title: (label: string) => `${label} 님의 비밀번호를 다시 만들까요?`,
    body: "새 임시 비밀번호를 한 번 보여 줍니다. 지금의 비밀번호는 쓸 수 없게 되고, 로그인해 있는 그 사람은 로그아웃됩니다. 다음 로그인에서 비밀번호를 바꿔야 합니다.",
    confirm: "다시 만들기",
    busy: "만드는 중",
    label: "비밀번호 재설정",
    danger: true,
  },
} as const;

export function ConfirmDialog({ action, member, open, onOpenChange, onCloseAutoFocus, onResult }: CommonProps & {
  action: ConfirmAction;
  member: MemberRow;
  onResult: (result: MemberResult) => void;
}) {
  const { organization } = useShell();
  const narrow = useNarrow();
  const copy = confirmCopy[action];
  const [gone, setGone] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const update = useWrite({ action: "member-update", target: member.userId });
  const reset = useWrite({ action: "member-reset-password", target: member.userId });
  const write = action === "reset" ? reset : update;
  const state = write.state;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const unconfirmed = state.status === "unconfirmed" || (sending && state.phase === "recheck");
  const selfBlocked = blockedCodes.includes(state.outcome?.problem?.code ?? "") && state.status === "settled";
  const cancel = useRef<HTMLButtonElement>(null);
  const feet = footerClasses(narrow);
  const label = memberLabel(member);

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      if (action === "reset") {
        const secret = parseMemberSecret(result.data);
        if (secret) {
          onResult({ kind: "reset", secret, member });
        } else {
          setUnreadable(true);
          onResult({ kind: "unreadable" });
        }
      } else {
        onResult({ kind: "changed", member: parseMemberRow(result.data) });
      }
    } else if (kind === "access-denied" && result.problem?.status === 404) {
      setGone(true);
      onResult({ kind: "missing", member });
    }
  }

  async function attempt() {
    if (write.locked || gone || unreadable) return;
    handle(action === "reset" ? await reset.submit({}) : await update.submit({ is_active: action === "activate" }));
  }

  return (
    <ModalFrame
      open={open}
      onOpenChange={onOpenChange}
      slot="member-confirm-dialog"
      title={copy.title(label)}
      description={copy.body}
      alert
      sending={sending}
      onOpenAutoFocus={(event) => {
        // 열면 포커스는 [돌아가기]다(파괴적일 수 있는 동작이라 확인 쪽이 먼저 눌리지 않게).
        event.preventDefault();
        cancel.current?.focus();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      footer={
        <>
          <Button ref={cancel} type="button" onClick={() => !sending && onOpenChange(false)} aria-disabled={sending || undefined} className={feet.secondary}>
            돌아가기
          </Button>
          {!selfBlocked && (
            <Button
              type="button"
              variant={copy.danger ? "danger" : "primary"}
              loading={sendingFirst}
              loadingLabel={copy.busy}
              disabled={unconfirmed || gone || unreadable}
              onClick={() => void attempt()}
              className={feet.primary}
            >
              {copy.confirm}
            </Button>
          )}
        </>
      }
    >
      <WriteAlerts
        write={write}
        label={copy.label}
        hrefToList={membersListHref(organization.id)}
        onRecheck={() => void write.recheck().then(handle)}
        onResubmit={() => void attempt()}
        selfProtect
      />
      {gone && (
        <InlineAlert tone="warning" data-slot="member-gone-alert" title="이 구성원을 찾을 수 없습니다.">
          다른 곳에서 바뀐 구성원입니다. 목록을 다시 불러왔습니다. 이 창을 닫으세요.
        </InlineAlert>
      )}
      {unreadable && <UnreadableAlert action={copy.label} />}
    </ModalFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 임시 비밀번호

// 복사한 뒤 3초 동안 버튼 라벨이 「복사했습니다」로 바뀐다(aria-live polite).
const copiedHoldMs = 3000;

export function SecretDialog({ secret, mode, open, onClose, onCloseAutoFocus }: {
  secret: MemberSecret;
  mode: "added" | "reset";
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const password = secret.temporaryPassword;
  const who = `「${secret.member.name}」(${secret.member.username})님`;

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function copy() {
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
    } catch {
      setCopyFailed(true);
      return;
    }
    setCopyFailed(false);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), copiedHoldMs);
  }

  return (
    <ModalFrame
      open={open}
      onOpenChange={() => {}}
      slot="member-secret-dialog"
      title={password ? "임시 비밀번호가 만들어졌습니다" : mode === "added" ? "구성원을 추가했습니다" : "비밀번호를 다시 만들었습니다"}
      description={password ? (mode === "added" ? "구성원을 추가했습니다" : "비밀번호를 다시 만들었습니다") : undefined}
      closable={false}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        (copyButton.current ?? document.querySelector<HTMLElement>("[data-slot='member-secret-dialog'] button"))?.focus();
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      footer={
        <Button type="button" variant="primary" onClick={onClose} className="min-w-24 max-md:min-w-0 max-md:flex-1">닫기</Button>
      }
    >
      {password ? (
        <>
          <p className="text-body text-default">{who}의 임시 비밀번호입니다. 안전한 방법으로 직접 전달하세요.</p>
          <div className="flex items-center gap-2">
            <p
              data-slot="temporary-password"
              aria-label="임시 비밀번호"
              className="min-w-0 flex-1 rounded-sm border border-panel bg-surface-2 px-3 py-2 font-mono text-mono text-strong select-all"
            >
              {password}
            </p>
            <Button ref={copyButton} type="button" onClick={() => void copy()}>
              {copied ? "복사했습니다" : "복사"}
            </Button>
          </div>
          <p role="status" className="sr-only">{copied ? "임시 비밀번호를 복사했습니다" : ""}</p>
          {copyFailed && <p role="alert" className="text-caption text-danger-text">복사하지 못했습니다. 비밀번호를 선택해 직접 복사하세요.</p>}
          <InlineAlert tone="warning" data-slot="temporary-password-warning" title="이 비밀번호는 지금 한 번만 볼 수 있습니다">
            닫으면 다시 볼 수 없습니다. 잃어버리면 목록에서 [비밀번호 재설정]으로 새로 만드세요. 처음 로그인하면 비밀번호를 바꿔야 합니다.
          </InlineAlert>
        </>
      ) : (
        <InlineAlert tone="warning" data-slot="temporary-password-lost" title="임시 비밀번호를 보여 드리지 못합니다">
          {mode === "added"
            ? `${who}을(를) 추가했지만 응답을 받기 전에 처리돼 임시 비밀번호가 남아 있지 않습니다.`
            : `${who}의 비밀번호를 다시 만들었지만 응답을 받기 전에 처리돼 임시 비밀번호가 남아 있지 않습니다.`}{" "}
          목록에서 [비밀번호 재설정]으로 새로 만드세요.
        </InlineAlert>
      )}
    </ModalFrame>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// 390px 관리 시트

export function ManageSheet({ member, open, onOpenChange, onCloseAutoFocus, onPick }: CommonProps & {
  member: MemberRow;
  onPick: (action: "role" | ConfirmAction) => void;
}) {
  const entries: { action: "role" | ConfirmAction; label: string }[] = member.isActive
    ? [
        { action: "role", label: "역할 변경" },
        { action: "reset", label: "비밀번호 재설정" },
        { action: "deactivate", label: "비활성" },
      ]
    : [{ action: "activate", label: "사용으로 바꾸기" }];
  return (
    <ModalFrame
      open={open}
      onOpenChange={onOpenChange}
      slot="member-manage-sheet"
      title={memberLabel(member)}
      description={[roleOptions.find((option) => option.value === member.role)?.label, member.department].filter(Boolean).join(" · ")}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {member.isSelf ? (
        <p className="text-body text-muted">본인 계정은 역할과 상태를 바꿀 수 없습니다</p>
      ) : member.isProtected ? (
        <p className="text-body text-muted">공개 데모 계정은 바꿀 수 없습니다. 새 구성원을 추가해서 해 보세요.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => (
            <li key={entry.action}>
              <Button type="button" className="w-full justify-start" onClick={() => onPick(entry.action)}>{entry.label}</Button>
            </li>
          ))}
        </ul>
      )}
    </ModalFrame>
  );
}
