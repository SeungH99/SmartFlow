"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { CircleAlert, X } from "lucide-react";
import { CsrfAlert } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { InlineAlert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { NotSentAlert, RejectedAlert, RequestMeta, StorageBusyAlert, KeyConflictAlert } from "@/components/write-alerts";
import { useShell } from "@/components/app-shell/shell-context";
import {
  supplierChangedFields,
  supplierContactMemoMaxLength,
  supplierContactNameMaxLength,
  supplierCreateBody,
  supplierLeaveSummary,
  supplierNameMaxLength,
  suppliersListHref,
  isBlankName,
  supplierNameTakenMessage,
  supplierRequiredMessages,
} from "@/lib/purchasing";
import { parseSupplierRow, type SupplierRow } from "@/lib/erp";
import { subjectParticle } from "@/lib/korean";
import { useWrite, type WriteOutcome } from "@/lib/use-write";

// ERP-S11 공급처 등록·수정 (SB-ERP-S11-1440-dialog, -390, SB-09-1 입력 폐기, SB-09-2·SB-09-4 쓰기 결과, Decisions 157, 159).
//
// 768px 이상은 480px 대화상자, 그보다 좁으면 전체 화면 시트다(같은 칸과 같은 동작). 칸은 이름(필수), 담당자, 연락처 메모(선택)이고 수정에는
// 「사용 여부」 체크(사용 중)가 더해진다. 체크는 저장과 함께 보낸다(상품처럼 따로 바로 보내지 않는다. 공급처에는 예약 같은 끄기 조건이 없다).
//   등록   [등록]. 보내는 동안 입력과 [취소]가 잠기고 [등록]은 aria-busy, 라벨 「등록 중」. 열면 포커스는 이름 칸이다.
//   수정   [저장]. 바뀐 칸만 보내고 바뀐 것이 없으면 보내지 않고 닫는다. 열면 포커스는 이름 칸이다.
//   필수 입력이 비면(Decisions 145, 146) 서버에 보내지 않고 포커스는 누른 버튼에 둔다. 칸의 테두리와 문구, assertive 알림, 빈 칸 흔들림이다.
//   입력이 있는데 닫으면(Esc, [취소], 닫기) 입력 폐기 확인(alertdialog)을 거친다.
// 서버의 400은 칸에 연결하고 첫 오류 칸에 포커스를 둔다. 409 SUPPLIER_NAME_ALREADY_EXISTS는 danger 알림과 이름 칸 오류다(서버는 글자가 완전히
// 같은 이름만 막고 대소문자만 다른 이름은 받는다, 2026-12-11 사용자 결정). 그 밖의 쓰기 결과는 기존 알림이다(503, 보내지 못함, 키 충돌, 결과 미확인과 [결과 확인] 한 번).

export type SupplierResult =
  | { kind: "created"; supplier: SupplierRow | null }
  | { kind: "updated"; supplier: SupplierRow | null }
  // 404: the supplier is gone. The screen reads the list again.
  | { kind: "missing"; supplier: SupplierRow };

type Props = {
  mode: "create" | "edit";
  supplier: SupplierRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
  onResult: (result: SupplierResult) => void;
};

type ServerErrors = { name?: string; contactName?: string; contactMemo?: string; other: string[] };

const memoHelp = "발주 화면에는 보이지 않고 이 목록에서만 보입니다.";
const activeHelp = "끄면 발주의 공급처 선택에서 빠집니다. 이미 발주에 붙은 공급처는 그대로 남습니다.";

function readServerErrors(outcome: WriteOutcome): ServerErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: ServerErrors = { other: [] };
  for (const error of problem.errors) {
    if (error.field === "/name" && errors.name === undefined) errors.name = error.message;
    else if (error.field === "/contact_name" && errors.contactName === undefined) errors.contactName = error.message;
    else if (error.field === "/contact_memo" && errors.contactMemo === undefined) errors.contactMemo = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  if (errors.name === undefined && errors.contactName === undefined && errors.contactMemo === undefined && errors.other.length === 0) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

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

// 결과를 아직 모르는 쓰기(응답이 오지 않았다). 입력은 잠기고 [결과 확인]이 한 번 같은 키로 다시 확인한다(SB-09-4 2·3번과 같은 틀).
function PendingSupplierAlert({ action, sentAt, requestId, canRecheck, checking, notSent, onRecheck }: {
  action: string;
  sentAt: number;
  requestId?: string;
  canRecheck: boolean;
  checking: boolean;
  notSent: boolean;
  onRecheck: () => void;
}) {
  return (
    <InlineAlert
      tone="warning"
      data-slot="pending-supplier-alert"
      title={`${action} 결과를 아직 확인하지 못했습니다`}
      meta={
        <>
          {requestId && (
            <>
              <span>
                요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
              </span>
              {" · "}
            </>
          )}
          <KoreaTime value={sentAt} style="seconds" />
        </>
      }
      actions={
        canRecheck ? (
          <Button onClick={onRecheck} loading={checking} loadingLabel="확인 중">
            결과 확인
          </Button>
        ) : undefined
      }
    >
      {action}이 반영됐는지 아직 모릅니다.{" "}
      {canRecheck
        ? "결과를 확인할 때까지 입력을 잠급니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
        : "결과 확인은 한 번 썼습니다. 요청 ID를 관리자에게 알려 주세요."}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}

export function SupplierDialog({ mode, supplier, open, onOpenChange, onCloseAutoFocus, onResult }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const narrow = useNarrow();
  const ids = {
    name: useId(), nameError: useId(), contact: useId(), contactError: useId(),
    memo: useId(), memoHelp: useId(), memoError: useId(), active: useId(), activeHelp: useId(),
  };
  const editing = mode === "edit" && supplier !== null;

  // 열 때마다 새로 시작한다(부모가 key로 다시 만든다). 수정은 서버가 준 행이 시작값이고, 저장이 성공하면 돌려받은 행으로 바뀐다.
  const [current, setCurrent] = useState<SupplierRow | null>(supplier);
  const [name, setName] = useState(supplier?.name ?? "");
  const [contactName, setContactName] = useState(supplier?.contactName ?? "");
  const [contactMemo, setContactMemo] = useState(supplier?.contactMemo ?? "");
  const [isActive, setIsActive] = useState(supplier?.isActive ?? true);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  // 서버가 이 이름을 이미 쓰는 공급처가 있다고 했다(409). 이름 칸을 고치면 사라진다.
  const [nameTaken, setNameTaken] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const validation = useValidationFeedback();

  const create = useWrite({ action: "supplier-create" });
  const update = useWrite({ action: "supplier-update", target: supplier?.id ?? "none" });
  // 지금 화면이 말하는 쓰기: 수정 대화상자는 수정, 등록 대화상자는 등록이다.
  const write = mode === "create" ? create : update;
  const label = mode === "create" ? "공급처 등록" : "공급처 수정";

  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const problem = outcome?.problem;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const checking = sending && state.phase === "recheck";
  const unconfirmed = state.status === "unconfirmed" || checking;
  const elsewhere = state.status === "elsewhere";
  const locked = write.locked;
  // 서버가 이 공급처는 없다고 했다(다른 곳에서 사라졌다). 저장을 막는다.
  const [gone, setGone] = useState(false);
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const pendingInfo = state.pending ?? lastPending.current;

  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!outcome) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome]);

  const nameError = serverErrors?.name ?? (submitted && isBlankName(name) ? supplierRequiredMessages.name : null) ?? null;
  const nameFieldError = nameError ?? (nameTaken ? supplierNameTakenMessage : null);

  // 입력이 남아 있는지(닫기 전에 폐기 확인을 물을지): 등록은 무엇이든 적었으면, 수정은 저장하지 않은 바뀐 칸이 있으면.
  // 결과를 모르는 요청이 저장돼 있으면 입력은 그 요청이 쥐고 있어 잃을 것이 없다.
  const input = { name, contactName, contactMemo, isActive };
  const dirty = unconfirmed
    ? false
    : editing && current
      ? supplierChangedFields(current, input) !== null
      : name.trim() !== "" || contactName.trim() !== "" || contactMemo.trim() !== "";

  function focusField(id: string) {
    document.getElementById(id)?.focus();
  }

  function requestClose() {
    if (sending) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function handle(result: WriteOutcome | null, action: "created" | "updated") {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      const row = parseSupplierRow(result.data);
      if (action === "updated" && row) setCurrent(row);
      onResult({ kind: action, supplier: row });
      return;
    }
    if (resultKind === "access-denied" && result.problem?.status === 404 && current) {
      setGone(true);
      onResult({ kind: "missing", supplier: current });
      return;
    }
    if (resultKind === "invalid-input") {
      const errors = readServerErrors(result);
      setServerErrors(errors);
      if (errors?.name !== undefined) focusField(ids.name);
      else if (errors?.contactName !== undefined) focusField(ids.contact);
      else if (errors?.contactMemo !== undefined) focusField(ids.memo);
      return;
    }
    if (resultKind === "business-conflict" || resultKind === "rejected") {
      // 포커스는 알림이 받는다(위의 효과). 이름 칸에는 오류 문구만 건다.
      setNameTaken(result.problem?.code === "SUPPLIER_NAME_ALREADY_EXISTS");
    }
  }

  async function attempt() {
    if (locked) return;
    setSubmitted(true);
    setServerErrors(null);
    setNameTaken(false);
    if (isBlankName(name)) {
      // 비어 있는 필수 칸만 흔든다(Decisions 146). 포커스는 누른 버튼에 둔다.
      validation.fail(`공급처 이름: ${supplierRequiredMessages.name}`, [ids.name], 1);
      return;
    }
    validation.clear();
    if (mode === "create") {
      handle(await create.submit(supplierCreateBody(input)), "created");
      return;
    }
    if (!current) return;
    const body = supplierChangedFields(current, input);
    if (body === null) {
      // 바뀐 것이 없다: 눌러도 닫기만 한다(비활성이 아니다).
      onOpenChange(false);
      return;
    }
    handle(await update.submit(body), "updated");
  }

  async function recheck() {
    handle(await write.recheck(), mode === "create" ? "created" : "updated");
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  // 열면 포커스는 이름 칸이다.
  function openFocus(event: Event) {
    event.preventDefault();
    focusField(ids.name);
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------
  const title = mode === "create" ? "공급처 등록" : "공급처 수정";
  const description = mode === "create" ? "발주의 공급처로 고를 수 있게 됩니다." : (current?.name ?? "");
  const primaryLabel = mode === "create" ? "등록" : "저장";
  const primaryBusyLabel = mode === "create" ? "등록 중" : "저장 중";
  const inputsLocked = locked || gone;

  const alerts = (
    <>
      {state.status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void attempt()} loading={false} />}
      {state.status === "settled" && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />}
      {state.status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
      {(state.status === "settled" || state.status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label={label}
          verb="저장"
          href={suppliersListHref(orgId)}
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {state.status === "settled" && (kind === "rejected" || kind === "business-conflict") && (
        <ConflictAlert outcome={outcome!} mode={mode} alertRef={alertRef} />
      )}
      {state.status === "settled" && kind === "invalid-input" && serverErrors && serverErrors.other.length > 0 && (
        <RejectedAlert alertRef={alertRef} detail={serverErrors.other.join(" ")} requestId={outcome?.requestId} code="INVALID_INPUT" status={400} />
      )}
      {state.status === "settled" && kind === "access-denied" && problem?.status !== 404 && (
        <RejectedAlert
          alertRef={alertRef}
          detail="공급처 등록과 수정은 관리자와 창고 담당만 할 수 있습니다."
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {gone && (
        <InlineAlert
          ref={alertRef}
          tone="warning"
          data-slot="supplier-gone-alert"
          title="이 공급처를 찾을 수 없습니다."
          meta={<RequestMeta requestId={outcome?.requestId} code={problem?.code} status={problem?.status} />}
        >
          다른 곳에서 바뀐 공급처입니다. 목록을 다시 불러왔습니다. 이 창을 닫으세요.
        </InlineAlert>
      )}
      {unconfirmed && kind !== "key-conflict" && pendingInfo && (
        <PendingSupplierAlert
          action={label}
          sentAt={pendingInfo.sentAt}
          requestId={pendingInfo.requestId}
          canRecheck={pendingInfo.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={() => void recheck()}
        />
      )}
    </>
  );

  const fields = (
    <>
      <Field id={ids.name} label="이름" required error={nameFieldError} errorId={ids.nameError}>
        <div data-shake>
          <Input
            id={ids.name}
            type="text"
            autoComplete="off"
            maxLength={supplierNameMaxLength + 16}
            placeholder="예: 청명주방(가상)"
            readOnly={inputsLocked}
            aria-invalid={nameFieldError ? true : undefined}
            aria-describedby={nameFieldError ? ids.nameError : undefined}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameTaken(false);
              setServerErrors((previous) => (previous ? { ...previous, name: undefined } : previous));
            }}
          />
        </div>
      </Field>
      <Field id={ids.contact} label="담당자" error={serverErrors?.contactName} errorId={ids.contactError}>
        <Input
          id={ids.contact}
          type="text"
          autoComplete="off"
          maxLength={supplierContactNameMaxLength + 16}
          placeholder="담당자 이름"
          readOnly={inputsLocked}
          aria-invalid={serverErrors?.contactName ? true : undefined}
          aria-describedby={serverErrors?.contactName ? ids.contactError : undefined}
          value={contactName}
          onChange={(event) => {
            setContactName(event.target.value);
            setServerErrors((previous) => (previous ? { ...previous, contactName: undefined } : previous));
          }}
        />
      </Field>
      <Field id={ids.memo} label="연락처 메모" help={memoHelp} helpId={ids.memoHelp} error={serverErrors?.contactMemo} errorId={ids.memoError}>
        <Input
          id={ids.memo}
          type="text"
          autoComplete="off"
          maxLength={supplierContactMemoMaxLength + 16}
          placeholder="전화, 메일, 주의할 점을 자유롭게 적습니다"
          readOnly={inputsLocked}
          aria-invalid={serverErrors?.contactMemo ? true : undefined}
          aria-describedby={serverErrors?.contactMemo ? `${ids.memoHelp} ${ids.memoError}` : ids.memoHelp}
          value={contactMemo}
          onChange={(event) => {
            setContactMemo(event.target.value);
            setServerErrors((previous) => (previous ? { ...previous, contactMemo: undefined } : previous));
          }}
        />
      </Field>
      {editing && (
        <div className="flex flex-col gap-2" data-slot="supplier-active-row">
          <span className="text-label text-muted">사용 여부</span>
          <div className="flex items-center gap-1">
            <Checkbox
              id={ids.active}
              checked={isActive}
              disabled={inputsLocked}
              aria-describedby={ids.activeHelp}
              onChange={(event) => setIsActive(event.target.checked)}
              boxClassName="pointer-coarse:size-11 max-md:size-11"
            />
            <label htmlFor={ids.active} className="cursor-pointer text-body text-default">
              사용 중
            </label>
          </div>
          <p id={ids.activeHelp} className="text-caption text-subtle">{activeHelp}</p>
        </div>
      )}
    </>
  );

  const cancelButton = (
    <Button type="button" onClick={requestClose} aria-disabled={sending || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      취소
    </Button>
  );
  const primaryButton = (
    <Button
      type="submit"
      variant="primary"
      loading={sendingFirst}
      loadingLabel={primaryBusyLabel}
      disabled={unconfirmed || elsewhere || gone}
      className={narrow ? "min-w-0 flex-1" : "min-w-24"}
    >
      {primaryLabel}
    </Button>
  );

  const guard = (next: boolean) => {
    if (next) return;
    requestClose();
  };
  const busyAttr = sendingFirst || undefined;

  const discard = (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>
            {(() => {
              const summary = supplierLeaveSummary(mode, { name, contactName });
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
  );

  const form = (children: ReactNode) => (
    <form noValidate onSubmit={submit} aria-busy={busyAttr} className="contents">
      {children}
      <ValidationLive announcement={validation.announcement} />
    </form>
  );

  if (narrow) {
    return (
      <>
        <Sheet open={open} onOpenChange={guard}>
          <SheetContent
            side="bottom"
            data-slot="supplier-dialog"
            onOpenAutoFocus={openFocus}
            onEscapeKeyDown={(event) => {
              if (sending) event.preventDefault();
            }}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            {form(
              <>
                <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
                  <div className="min-w-0 flex-1">
                    <SheetTitle>{title}</SheetTitle>
                    <SheetDescription className="mt-1 text-caption">{description}</SheetDescription>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={requestClose}>
                    <Icon icon={X} />
                  </Button>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">
                  {alerts}
                  {fields}
                </div>
                <div className="bottom-bar flex items-center gap-2">
                  {cancelButton}
                  {primaryButton}
                </div>
              </>,
            )}
          </SheetContent>
        </Sheet>
        {discard}
      </>
    );
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard}>
        <DialogContent
          data-slot="supplier-dialog"
          onOpenAutoFocus={openFocus}
          onEscapeKeyDown={(event) => {
            if (sending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {form(
            <>
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription className="text-muted">{description}</DialogDescription>
              </DialogHeader>
              <DialogBody className="gap-4">
                {alerts}
                {fields}
              </DialogBody>
              <DialogFooter>
                {cancelButton}
                {primaryButton}
              </DialogFooter>
            </>,
          )}
        </DialogContent>
      </Dialog>
      {discard}
    </>
  );
}

// 409로 거절된 쓰기(이름 중복)와 그 밖의 4xx.
function ConflictAlert({ outcome, mode, alertRef }: { outcome: WriteOutcome; mode: "create" | "edit"; alertRef: Ref<HTMLDivElement> }) {
  const problem = outcome.problem;
  const meta = <RequestMeta requestId={outcome.requestId} code={problem?.code} status={problem?.status} />;
  if (problem?.code === "SUPPLIER_NAME_ALREADY_EXISTS") {
    return (
      <InlineAlert ref={alertRef} tone="danger" data-slot="supplier-name-exists-alert" title="이미 사용 중인 공급처 이름입니다" meta={meta}>
        {`이 조직에 같은 이름의 공급처가 있습니다. 이름을 바꿔 다시 ${mode === "create" ? "등록" : "저장"}하세요.`}
      </InlineAlert>
    );
  }
  return <RejectedAlert alertRef={alertRef} detail={problem?.detail} requestId={outcome.requestId} code={problem?.code} status={problem?.status} />;
}
