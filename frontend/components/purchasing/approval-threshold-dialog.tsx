"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, X } from "lucide-react";
import { CsrfAlert } from "@/components/access-state";
import { useShell } from "@/components/app-shell/shell-context";
import { Icon } from "@/components/icon";
import { PendingOrderAlert } from "@/components/orders/pending-order-alert";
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
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { KeyConflictAlert, NotSentAlert, RejectedAlert, StorageBusyAlert } from "@/components/write-alerts";
import { apiFetch } from "@/lib/api";
import { parsePurchaseApprovalSetting } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { cleanPriceInput } from "@/lib/money";
import { parseThresholdInput, purchaseApprovalPath, purchaseOrdersListHref, thresholdInputText, thresholdInvalidMessage } from "@/lib/purchasing";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { useWrite, type WriteOutcome } from "@/lib/use-write";

// ERP-S15 [승인 기준] 대화상자 (2.0 I-8, SB-ERP-S15-1440-dialog, SB-ERP-S15-390 시트, SB-09-1 입력 폐기, SB-09-2·SB-09-4 쓰기 결과).
// 관리자만 연다. 768px 이상은 대화상자, 그보다 좁으면 전체 화면 시트다(같은 칸과 같은 동작). 칸 하나: 「승인이 필요한 금액」(정수 원, 천 단위 쉼표, 단위 「원 초과」).
// 비우면 승인 없음이다(오류가 아니다). 숫자가 아니거나 음수이면 칸 아래 「숫자만 입력하세요(예: 5,000,000)」와 assertive 알림이고 포커스는 누른 버튼에 둔다(#56).
// 열면 포커스는 제목이고 첫 Tab이 금액 칸이다. 닫으면 [승인 기준] 버튼으로 돌아간다(부모가 onCloseAutoFocus로 한다). 고친 입력이 있으면 닫을 때 폐기 확인을 거친다.
// 저장은 PATCH settings/purchase-approval/이고 성공하면 닫고 토스트 「승인 기준을 바꿨습니다」다. 이미 승인을 요청한 발주는 요청 때 기준을 따른다(서버가 저장한다).

const help = "발주 합계가 이 금액을 넘으면 승인이 필요합니다. 비워 두면 승인 없이 바로 발주됩니다.";
const note = "이미 승인을 요청한 발주는 요청할 때의 기준을 따릅니다. 기준을 바꿔도 그 발주는 바뀌지 않습니다.";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
};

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

export function ApprovalThresholdDialog({ open, onOpenChange, onCloseAutoFocus }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const narrow = useNarrow();
  const toast = useToast();
  const ids = { field: useId(), error: useId(), help: useId() };

  const setting = useQuery({
    queryKey: queryKey(scope, "purchase-approval"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseApprovalPath(orgId), { signal }), parsePurchaseApprovalSetting),
    enabled: open,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
  const saved = setting.data?.threshold;

  const write = useWrite({ action: "po-threshold" });
  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const sending = state.status === "sending";
  const sendingFirst = sending && state.phase !== "recheck";
  const checking = sending && state.phase === "recheck";
  const unconfirmed = state.status === "unconfirmed" || checking;
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const pendingInfo = state.pending ?? lastPending.current;

  const [text, setText] = useState("");
  const [loadedFor, setLoadedFor] = useState<number | null | undefined>(undefined);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const validation = useValidationFeedback();
  const alertRef = useRef<HTMLDivElement>(null);

  // 서버 값이 읽히면 칸을 채운다(열 때마다 새로 시작한다). 한 번 채운 뒤에는 사용자가 고친 글자를 덮어쓰지 않는다.
  useEffect(() => {
    if (!open) {
      setLoadedFor(undefined);
      setFieldError(null);
      validation.clear();
      return;
    }
    if (saved !== undefined && loadedFor === undefined) {
      setText(thresholdInputText(saved));
      setLoadedFor(saved);
    }
  }, [open, saved, loadedFor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (outcome && ["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome]);

  const failure = setting.error instanceof ReadError ? setting.error : setting.isError ? new ReadError("unavailable") : null;
  const ready = open && loadedFor !== undefined;
  const dirty = ready && !unconfirmed && text.trim() !== thresholdInputText(loadedFor ?? null);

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
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      const parsed = parsePurchaseApprovalSetting(result.data);
      void setting.refetch();
      toast("승인 기준을 바꿨습니다");
      if (parsed) setLoadedFor(parsed.threshold);
      onOpenChange(false);
      return;
    }
    if (resultKind === "invalid-input") {
      const problem = result.problem;
      const first = problem && problem.code === "INVALID_INPUT" ? problem.errors[0]?.message : undefined;
      setFieldError(first || thresholdInvalidMessage);
      document.getElementById(ids.field)?.focus();
    }
  }

  async function attempt() {
    if (write.locked || !ready) return;
    const parsed = parseThresholdInput(text);
    if (!parsed.ok) {
      setFieldError(parsed.message);
      // 칸이 틀렸다: 서버에 보내지 않고 포커스는 누른 버튼에 둔다(#56). 칸만 흔든다.
      validation.fail(`승인이 필요한 금액: ${parsed.message}`, [ids.field], 1);
      return;
    }
    setFieldError(null);
    validation.clear();
    if (parsed.value === loadedFor) {
      // 바뀐 것이 없다: 눌러도 닫기만 한다.
      onOpenChange(false);
      return;
    }
    handle(await write.submit({ purchase_approval_threshold: parsed.value }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  const title = "승인 기준";
  const description = "발주 합계 기준 · 조직 전체에 적용";
  const label = "승인 기준 저장";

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
          href={purchaseOrdersListHref(orgId)}
          requestId={outcome?.requestId}
          code={outcome?.problem?.code}
          status={outcome?.problem?.status}
        />
      )}
      {state.status === "settled" && (kind === "rejected" || kind === "business-conflict" || kind === "access-denied") && (
        <RejectedAlert
          alertRef={alertRef}
          detail={kind === "access-denied" ? "승인 기준은 관리자만 바꿀 수 있습니다." : outcome?.problem?.detail}
          requestId={outcome?.requestId}
          code={outcome?.problem?.code}
          status={outcome?.problem?.status}
        />
      )}
      {unconfirmed && kind !== "key-conflict" && pendingInfo && (
        <PendingOrderAlert
          alertRef={alertRef}
          label={label}
          sentAt={pendingInfo.sentAt}
          requestId={pendingInfo.requestId}
          canRecheck={pendingInfo.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={async () => handle(await write.recheck())}
          locked={{
            open: "결과를 확인할 때까지 승인 기준은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.",
            used: "결과 확인은 한 번 썼고, 승인 기준은 계속 고칠 수 없습니다. 요청 ID를 관리자에게 알려 주세요.",
          }}
        />
      )}
    </>
  );

  const body = failure ? (
    <InlineAlert
      tone="danger"
      title="승인 기준을 불러오지 못했습니다"
      actions={
        <Button onClick={() => void setting.refetch()} loading={setting.isFetching} loadingLabel="불러오는 중">
          다시 시도
        </Button>
      }
    >
      잠시 뒤 다시 시도하세요.
    </InlineAlert>
  ) : !ready ? (
    <SkeletonGroup label="승인 기준을 불러오는 중입니다" className="grid gap-3">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-9 w-full" />
    </SkeletonGroup>
  ) : (
    <>
      {alerts}
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.field} className="text-label text-muted">
          승인이 필요한 금액
        </label>
        <div className="flex items-center gap-2" data-shake>
          <Input
            id={ids.field}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="비우면 승인 없음"
            readOnly={write.locked}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${ids.error} ${ids.help}` : ids.help}
            value={text}
            onChange={(event) => {
              setText(cleanPriceInput(event.target.value));
              setFieldError(null);
            }}
            className="num text-right"
          />
          <span className="shrink-0 text-body text-muted">원 초과</span>
        </div>
        {fieldError && <FieldError id={ids.error}>{fieldError}</FieldError>}
        <p id={ids.help} className="text-caption text-subtle">
          {help}
        </p>
        {loadedFor !== undefined && loadedFor !== null && (
          <p className="text-caption text-muted">{`지금 기준은 ${formatCount(loadedFor)}원입니다.`}</p>
        )}
      </div>
      <p className="text-caption text-muted">{note}</p>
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
      loadingLabel="저장 중"
      disabled={unconfirmed || !ready}
      className={narrow ? "min-w-0 flex-1" : "min-w-24"}
    >
      저장
    </Button>
  );

  // 열면 포커스는 제목이다(Dialog와 Sheet의 기본 규칙: 안전한 버튼이 없는 입력 대화상자라서다).

  const guard = (next: boolean) => {
    if (!next) requestClose();
  };

  const discard = (
    <AlertDialog open={discardOpen} onOpenChange={setDiscardOpen}>
      <AlertDialogContent>
        <DialogHeader>
          <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>이 창을 닫으면 고친 승인 기준이 사라집니다.</AlertDialogDescription>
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
            data-slot="approval-threshold-dialog"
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
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{body}</div>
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
          data-slot="approval-threshold-dialog"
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
              <DialogBody className="gap-4">{body}</DialogBody>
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
