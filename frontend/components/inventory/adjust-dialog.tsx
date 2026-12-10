"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";
import { CsrfAlert } from "@/components/access-state";
import { useShell } from "@/components/app-shell/shell-context";
import { Quantity } from "@/components/data/quantity";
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
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Radio, RadioGroup } from "@/components/ui/radio";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { NotSentAlert, RejectedAlert, RequestMeta, StorageBusyAlert, KeyConflictAlert } from "@/components/write-alerts";
import type { Instant } from "@/lib/format";
import { isAdjustReason, parseStockAdjustment, type AdjustReason, type StockAdjustment, type StockBalance } from "@/lib/erp";
import { formatCount, formatDelta } from "@/lib/format";
import { subjectParticle } from "@/lib/korean";
import {
  adjustInvalidMessage,
  adjustLeaveSummary,
  adjustNoteMaxLength,
  adjustReasonLabels,
  adjustReasonOptions,
  adjustRequiredMessages,
  belowReservedCode,
  confirmedOrdersOfSkuHref,
  readCountedInput,
  stockListPath,
} from "@/lib/inventory";
import { useWrite, type WriteOutcome } from "@/lib/use-write";

// ERP-S03 재고 조정 (SB-ERP-S03-1440-adjust, -390-adjust, SB-09-1 입력 폐기, SB-09-2·SB-09-4 쓰기 결과, Decisions 156, 159, 1.0 계획 3절, D6).
//
// 이력 패널 머리의 [재고 조정]이 연다. 768px 이상은 480px 대화상자, 그보다 좁으면 전체 화면 시트다(같은 칸과 같은 동작).
// 위에 서버가 확인한 현재값(현재 실재고, 예약, 기준 시각)을 읽기 전용으로 보인다. 이 실재고가 화면이 본 값이고 저장 요청에 expected_on_hand로 실린다.
// 실사 수량(조정 뒤 실재고)을 넣으면 아래 줄이 「현재 실재고 1,600 → 실사 1,594, 차이 −6」으로 바뀐다(aria-live polite, 숫자 애니메이션 없음).
// 사유는 필수 선택 4가지이고 「기타」를 고르면 메모가 필수다. 필수 입력이 비면(Decisions 145, 146) 서버에 보내지 않고 포커스는 누른 버튼에 둔다.
// 실사가 예약보다 적은지, 현재와 같은지는 서버가 정한다(화면이 본 값은 낡았을 수 있다). 서버의 400(code BELOW_RESERVED)이 오면 칸 아래 필드
// 오류와 그 SKU의 확정 주문 링크를 보인다. 화면이 값으로 막는 것은 비었거나 숫자가 아닌 칸뿐이다.
// 409 STOCK_CHANGED면 warning 알림 「그사이 수량이 바뀌었습니다」와 함께 현재값이 서버가 준 새 값으로 바뀌고 차이가 다시 계산된다. 입력은 그대로다.
// 목록과 이력 패널도 같은 새 값으로 맞추고(onStockChanged), 새 값을 읽지 못한 409는 다시 계산했다고 말하지 않고 저장을 막은 채 닫고 다시 열게 한다.
// 입력이 있는데 닫으면(Esc, [취소], 닫기) 입력 폐기 확인(alertdialog)을 거친다. 보내는 동안은 닫을 수 없다.

export type AdjustDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 이력 패널이 보이는 행. 숫자는 목록이 서버에서 읽은 값이다.
  row: StockBalance;
  // 목록을 서버에서 읽은 시각(기준 시각)
  baseAt: Instant;
  // 저장이 성공했다(서버가 확인한 결과. 읽을 수 없는 2xx면 null).
  onAdjusted: (adjustment: StockAdjustment | null) => void;
  // 409 STOCK_CHANGED: 서버가 준 현재값(읽을 수 없으면 null). 화면이 목록과 패널의 숫자를 같은 값으로 맞춘다.
  onStockChanged: (current: { onHand: number; reserved: number } | null) => void;
  onCloseAutoFocus: (event: Event) => void;
};

type Current = { onHand: number; reserved: number; asOf: Instant };
type ServerErrors = { counted?: string; countedCode?: string; reason?: string; note?: string; other: string[] };

function readServerErrors(outcome: WriteOutcome): ServerErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: ServerErrors = { other: [] };
  for (const error of problem.errors) {
    if (error.field === "/counted_quantity" && errors.counted === undefined) {
      errors.counted = error.message;
      errors.countedCode = error.code;
    }
    else if (error.field === "/reason" && errors.reason === undefined) errors.reason = error.message;
    else if (error.field === "/note" && errors.note === undefined) errors.note = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  if (errors.counted === undefined && errors.reason === undefined && errors.note === undefined && errors.other.length === 0) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      <span>{children}</span>
    </p>
  );
}

function Field({ id, label, mark, help, helpId, error, errorId, children, labelFor = true }: {
  id: string;
  label: string;
  // 라벨 옆의 「필수」 또는 「(선택)」
  mark: ReactNode;
  help?: ReactNode;
  helpId?: string;
  error?: ReactNode;
  errorId?: string;
  children: ReactNode;
  // 라디오 그룹은 라벨이 아니라 그룹의 이름이다(aria-labelledby).
  labelFor?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {labelFor ? (
        <label htmlFor={id} className="text-label text-muted">
          {label} {mark}
        </label>
      ) : (
        <span id={`${id}-label`} className="text-label text-muted">
          {label} {mark}
        </span>
      )}
      {children}
      {error && errorId && <FieldError id={errorId}>{error}</FieldError>}
      {help && <p id={helpId} className="text-caption text-subtle">{help}</p>}
    </div>
  );
}

const required = <span className="ml-1 font-normal text-subtle">필수</span>;

// 결과를 아직 모르는 쓰기(응답이 오지 않았다). 입력은 잠기고 [결과 확인]이 한 번 같은 키로 다시 확인한다(SB-09-4 2·3번과 같은 틀).
function PendingAdjustAlert({ sentAt, requestId, canRecheck, checking, notSent, onRecheck }: {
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
      data-slot="pending-adjust-alert"
      title="재고 조정 결과를 아직 확인하지 못했습니다"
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
      재고 조정이 반영됐는지 아직 모릅니다.{" "}
      {canRecheck
        ? "결과를 확인할 때까지 입력을 잠급니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
        : "결과 확인은 한 번 썼습니다. 요청 ID를 관리자에게 알려 주세요."}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}

export function AdjustDialog({ open, onOpenChange, row, baseAt, onAdjusted, onStockChanged, onCloseAutoFocus }: AdjustDialogProps) {
  const { organization } = useShell();
  const orgId = organization.id;
  const narrow = useNarrow();
  const { product } = row;
  const ids = {
    counted: useId(), countedHelp: useId(), countedError: useId(), diff: useId(),
    reason: useId(), reasonError: useId(), note: useId(), noteHelp: useId(), noteError: useId(), radioName: useId(),
  };

  // 열 때마다 새로 시작한다(부모가 key로 다시 만든다). 현재값은 목록이 읽은 서버 값이고, 409가 오면 서버가 준 새 값으로 바뀐다.
  const [current, setCurrent] = useState<Current>({ onHand: row.onHand, reserved: row.reserved, asOf: baseAt });
  const [countedText, setCountedText] = useState("");
  const [reason, setReason] = useState<AdjustReason | null>(null);
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  // 409 STOCK_CHANGED: 화면이 본 값과 서버 값. 다음 저장을 시도하면 사라진다.
  // to가 null이면 서버가 새 값을 주지 않았거나 읽을 수 없었다: 다시 계산했다고 말하지 않는다.
  const [changed, setChanged] = useState<{ from: number; to: number | null; requestId?: string } | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const validation = useValidationFeedback();

  const write = useWrite({ action: "stock-adjust", target: product.id });
  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const problem = outcome?.problem;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const checking = sending && state.phase === "recheck";
  const unconfirmed = state.status === "unconfirmed" || checking;
  const elsewhere = state.status === "elsewhere";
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

  // The 409 notice is drawn after the outcome (handle sets it once the write has settled), so it takes the focus on its own.
  useEffect(() => {
    if (changed) alertRef.current?.focus();
  }, [changed]);

  // ---- derived input ------------------------------------------------------------------------------------------------
  const countedInput = readCountedInput(countedText);
  const counted = countedInput.kind === "ok" ? countedInput.value : null;
  // 새 값을 모르는 409 뒤에는 화면의 현재값이 낡았다: 차이를 말하지 않고 저장을 막는다.
  const stale = changed !== null && changed.to === null;
  const delta = counted === null || stale ? null : counted - current.onHand;
  const noteBlank = note.trim() === "";

  const countedError: ReactNode = (() => {
    if (serverErrors?.counted !== undefined) return serverErrors.counted;
    if (!submitted) return null;
    if (countedInput.kind === "empty") return adjustRequiredMessages.counted;
    if (countedInput.kind === "invalid") return adjustInvalidMessage;
    return null;
  })();
  // 서버가 「예약보다 적다」(code BELOW_RESERVED)로 거절하면 그 SKU의 확정 주문 링크를 함께 보인다(1.0 계획 3-B).
  const showOrdersLink = serverErrors?.counted !== undefined && serverErrors.countedCode === belowReservedCode;
  const reasonError = serverErrors?.reason ?? (submitted && reason === null ? adjustRequiredMessages.reason : null);
  const noteError = serverErrors?.note ?? (submitted && reason === "OTHER" && noteBlank ? adjustRequiredMessages.note : null);

  const dirty = !unconfirmed && (countedText.trim() !== "" || reason !== null || note.trim() !== "");

  function requestClose() {
    if (sending) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function focusField(id: string) {
    document.getElementById(id)?.focus();
  }

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      onAdjusted(parseStockAdjustment(result.data));
      return;
    }
    if (resultKind === "invalid-input") {
      const errors = readServerErrors(result);
      setServerErrors(errors);
      if (errors?.counted !== undefined) focusField(ids.counted);
      else if (errors?.note !== undefined) focusField(ids.note);
      else if (errors?.reason !== undefined) focusField(ids.radioName);
      return;
    }
    if (resultKind === "business-conflict" && result.problem?.code === "STOCK_CHANGED") {
      const change = result.problem.stockChange;
      if (change) {
        // 새 현재값으로 차이를 다시 계산한다. 입력(실사 수량, 사유, 메모)은 그대로 둔다.
        setCurrent({ onHand: change.currentOnHand, reserved: change.currentReserved, asOf: change.asOf });
        setChanged({ from: change.expectedOnHand, to: change.currentOnHand, requestId: result.requestId });
        onStockChanged({ onHand: change.currentOnHand, reserved: change.currentReserved });
      } else {
        // 새 값을 읽지 못했다: 목록과 패널은 서버에서 다시 읽고, 이 창은 다시 계산했다고 말하지 않는다.
        setChanged({ from: current.onHand, to: null, requestId: result.requestId });
        onStockChanged(null);
      }
      setServerErrors(null);
    }
  }

  async function attempt() {
    if (write.locked || stale) return;
    setSubmitted(true);
    setServerErrors(null);
    setChanged(null);

    const emptyCounted = countedInput.kind === "empty";
    const emptyReason = reason === null;
    const emptyNote = reason === "OTHER" && noteBlank;
    if (emptyCounted || emptyReason || emptyNote) {
      // 비어 있는 필수 칸만 흔든다(Decisions 146). 포커스는 누른 버튼에 둔다.
      const empty = [emptyCounted && ids.counted, emptyReason && ids.reason, emptyNote && ids.note].filter((id): id is string => Boolean(id));
      const messages = [
        emptyCounted && `실사 수량: ${adjustRequiredMessages.counted}.`,
        emptyReason && `사유: ${adjustRequiredMessages.reason}.`,
        emptyNote && `메모: ${adjustRequiredMessages.note}.`,
      ].filter(Boolean);
      validation.fail(messages.join(" "), empty, messages.length);
      return;
    }
    if (counted === null) {
      // 숫자가 아닌 글자가 섞였다: 값이 있는데 틀린 칸이라 흔들지 않고 칸 오류와 알림만 보인다.
      validation.fail(`실사 수량: ${adjustInvalidMessage}.`, [], 1);
      return;
    }
    validation.clear();
    const trimmed = note.trim();
    handle(
      await write.submit({
        counted_quantity: counted,
        expected_on_hand: current.onHand,
        reason,
        ...(trimmed ? { note: trimmed } : {}),
      }),
    );
  }

  async function recheck() {
    handle(await write.recheck());
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  function openFocus(event: Event) {
    event.preventDefault();
    focusField(ids.counted);
  }

  // ---- drawing ---------------------------------------------------------------------------------------------------
  const description = (
    <>
      <span className="font-mono text-mono-sm">{product.sku}</span> · {product.name}
    </>
  );

  const alerts = (
    <>
      {changed && (
        <InlineAlert
          ref={alertRef}
          tone="warning"
          data-slot="stock-changed-alert"
          title="그사이 수량이 바뀌었습니다"
          meta={<RequestMeta requestId={changed.requestId} code="STOCK_CHANGED" status={409} />}
        >
          {changed.to === null
            ? "다른 작업으로 실재고가 바뀌었지만 새 현재값을 읽지 못했습니다. 이 창을 닫고 재고 목록에서 현재값을 확인한 뒤 다시 조정하세요."
            : `다른 작업으로 실재고가 ${formatCount(changed.from)}개에서 ${formatCount(changed.to)}개로 바뀌었습니다. 새 현재값으로 차이를 다시 계산했으니 확인하고 저장하세요.`}
        </InlineAlert>
      )}
      {state.status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void attempt()} loading={false} />}
      {state.status === "settled" && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label="재고 조정" requestId={outcome?.requestId} />}
      {state.status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label="재고 조정" />}
      {(state.status === "settled" || state.status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label="재고 조정"
          verb="저장"
          href={stockListPath(orgId)}
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {state.status === "settled" && (kind === "rejected" || (kind === "business-conflict" && problem?.code !== "STOCK_CHANGED")) && (
        <RejectedAlert alertRef={alertRef} detail={problem?.detail} requestId={outcome?.requestId} code={problem?.code} status={problem?.status} />
      )}
      {state.status === "settled" && kind === "invalid-input" && serverErrors && serverErrors.other.length > 0 && (
        <RejectedAlert alertRef={alertRef} detail={serverErrors.other.join(" ")} requestId={outcome?.requestId} code="INVALID_INPUT" status={400} />
      )}
      {state.status === "settled" && kind === "access-denied" && (
        <RejectedAlert
          alertRef={alertRef}
          detail={problem?.status === 404 ? "이 상품을 찾을 수 없습니다. 목록으로 돌아가 다시 확인하세요." : "재고 조정은 관리자와 창고 담당만 할 수 있습니다."}
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {unconfirmed && kind !== "key-conflict" && pendingInfo && (
        <PendingAdjustAlert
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

  const summary = (
    <dl data-slot="adjust-current" className="m-0 grid grid-cols-[1.4fr_1fr_1.4fr] rounded-md border border-hairline">
      <div className="border-r border-hairline p-3">
        <dt className="text-caption text-subtle">현재 실재고</dt>
        <dd className="m-0 text-right">
          {stale ? <span className="text-body text-muted">확인 필요</span> : <Quantity value={current.onHand} size="large" tone="strong" />}
        </dd>
      </div>
      <div className="border-r border-hairline p-3">
        <dt className="text-caption text-subtle">예약</dt>
        <dd className="m-0 text-right leading-7">
          {stale ? <span className="text-muted">확인 필요</span> : <Quantity value={current.reserved} tone="muted" />}
        </dd>
      </div>
      <div className="p-3">
        <dt className="text-caption text-subtle">기준 시각</dt>
        <dd className="m-0 text-right leading-7 text-muted">
          <KoreaTime value={current.asOf} style="list" />
        </dd>
      </div>
    </dl>
  );

  const fields = (
    <>
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.counted} className="text-label text-muted">
          실사 수량 {required}
        </label>
        <div data-shake className="relative flex items-center">
          <Input
            id={ids.counted}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="실사한 수량"
            readOnly={write.locked}
            aria-invalid={countedError ? true : undefined}
            aria-describedby={countedError ? `${ids.countedError} ${ids.diff}` : ids.diff}
            value={countedText}
            onChange={(event) => {
              setCountedText(event.target.value);
              setServerErrors((previous) => (previous ? { ...previous, counted: undefined } : previous));
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            개
          </span>
        </div>
        {countedError && <FieldError id={ids.countedError}>{countedError}</FieldError>}
        {showOrdersLink && (
          <a
            href={confirmedOrdersOfSkuHref(orgId, product.sku)}
            className="inline-flex min-h-5.5 items-center self-start text-link underline decoration-1 underline-offset-4 hover:text-link-hover pointer-coarse:min-h-11 max-md:min-h-11"
          >
            {`${product.sku}의 확정 주문 보기`}
          </a>
        )}
        <p id={ids.diff} role="status" aria-live="polite" data-slot="adjust-diff" className="min-h-5.5 text-caption text-default tabular-nums">
          {counted !== null && delta !== null && (
            <>
              {`현재 실재고 ${formatCount(current.onHand)} → 실사 ${formatCount(counted)}, 차이 `}
              <b className="font-medium text-strong">{formatDelta(delta)}</b>
            </>
          )}
        </p>
      </div>

      <Field id={ids.reason} label="사유" mark={required} labelFor={false} error={reasonError} errorId={ids.reasonError}>
        <RadioGroup
          id={ids.reason}
          data-shake
          aria-labelledby={`${ids.reason}-label`}
          aria-describedby={reasonError ? ids.reasonError : undefined}
        >
          {adjustReasonOptions.map((option, index) => (
            <Radio
              key={option}
              id={index === 0 ? ids.radioName : undefined}
              name={ids.radioName}
              value={option}
              checked={reason === option}
              disabled={write.locked}
              onChange={(event) => {
                if (isAdjustReason(event.target.value)) setReason(event.target.value);
                setServerErrors((previous) => (previous ? { ...previous, reason: undefined } : previous));
              }}
            >
              {adjustReasonLabels[option]}
            </Radio>
          ))}
        </RadioGroup>
      </Field>

      <Field
        id={ids.note}
        label="메모"
        mark={reason === "OTHER" ? required : <span className="ml-1 font-normal text-subtle">(선택)</span>}
        help={reason === "OTHER" ? "이력에 남습니다." : "이력에 남습니다. 사유가 「기타」이면 메모가 필요합니다."}
        helpId={ids.noteHelp}
        error={noteError}
        errorId={ids.noteError}
      >
        <div data-shake>
          <Input
            id={ids.note}
            type="text"
            autoComplete="off"
            maxLength={adjustNoteMaxLength + 16}
            placeholder="예: 창고 B구역 실사"
            readOnly={write.locked}
            aria-invalid={noteError ? true : undefined}
            aria-describedby={noteError ? `${ids.noteHelp} ${ids.noteError}` : ids.noteHelp}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setServerErrors((previous) => (previous ? { ...previous, note: undefined } : previous));
            }}
          />
        </div>
      </Field>
    </>
  );

  const cancelButton = (
    <Button type="button" onClick={requestClose} aria-disabled={sending || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      취소
    </Button>
  );
  const saveButton = (
    <Button
      type="submit"
      variant="primary"
      loading={sendingFirst}
      loadingLabel="저장 중"
      disabled={unconfirmed || elsewhere || stale}
      className={narrow ? "min-w-0 flex-1" : "min-w-28"}
    >
      조정 저장
    </Button>
  );

  const guard = (next: boolean) => {
    if (next) return;
    requestClose();
  };

  const discard = (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>
            {(() => {
              const what = adjustLeaveSummary({ counted: countedText, reason, note });
              return `이 창을 닫으면 ${what}${subjectParticle(what)} 사라집니다.`;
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
    <form noValidate onSubmit={submit} aria-busy={sendingFirst || undefined} className="contents">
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
            data-slot="adjust-dialog"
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
                    <SheetTitle>재고 조정</SheetTitle>
                    <SheetDescription className="mt-1 text-caption break-words">{description}</SheetDescription>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={requestClose}>
                    <Icon icon={X} />
                  </Button>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">
                  {alerts}
                  {summary}
                  {fields}
                </div>
                <div className="bottom-bar flex items-center gap-2">
                  {cancelButton}
                  {saveButton}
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
          data-slot="adjust-dialog"
          onOpenAutoFocus={openFocus}
          onEscapeKeyDown={(event) => {
            if (sending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {form(
            <>
              <DialogHeader>
                <DialogTitle>재고 조정</DialogTitle>
                <DialogDescription className="text-muted">{description}</DialogDescription>
              </DialogHeader>
              <DialogBody className="gap-4">
                {alerts}
                {summary}
                {fields}
              </DialogBody>
              <DialogFooter>
                {cancelButton}
                {saveButton}
              </DialogFooter>
            </>,
          )}
        </DialogContent>
      </Dialog>
      {discard}
    </>
  );
}
