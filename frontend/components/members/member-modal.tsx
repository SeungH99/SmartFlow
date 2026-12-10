"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { CsrfAlert } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { InlineAlert } from "@/components/ui/alert";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { KeyConflictAlert, NotSentAlert, RejectedAlert, RequestMeta, StorageBusyAlert } from "@/components/write-alerts";
import type { UseWrite } from "@/lib/use-write";

// ERP-S12의 모든 대화상자가 같은 틀을 쓴다(SB-ERP-S12-1440, -1440-password, -1440-deactivate, -390). 768px 이상은 480px 대화상자이고
// 그보다 좁으면 전체 화면 시트다(Decisions 159, 같은 칸과 같은 동작). 확인 대화상자(비활성, 비밀번호 재설정, 사용으로 바꾸기)는 넓은 화면에서
// role="alertdialog"다(입력 폐기 확인과 같은 틀).
//   closable false: 임시 비밀번호 대화상자다. Esc, 배경 클릭, 머리의 X로 닫히지 않고 하단 [닫기]로만 닫힌다(실수로 닫아 비밀번호를 잃지 않게).
//   form: 입력이 있는 대화상자는 <form>이 머리, 본문, 바닥을 감싼다.

export type ModalFrameProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slot: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  // 없으면 바닥 줄이 없다(관리 시트: 머리의 X가 닫는 길이다).
  footer?: ReactNode;
  alert?: boolean;
  closable?: boolean;
  // 요청이 하늘에 떠 있다. Esc와 X가 닫지 않는다.
  sending?: boolean;
  onSubmit?: (event: FormEvent) => void;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

export function ModalFrame(props: ModalFrameProps) {
  const { open, onOpenChange, slot, title, description, children, footer, alert = false, closable = true, sending = false, onSubmit, onOpenAutoFocus, onCloseAutoFocus } = props;
  const narrow = useNarrow();

  // 닫는 길(Esc, 배경, X)은 요청 중이거나 닫을 수 없는 대화상자에서는 막는다.
  const guard = (next: boolean) => {
    if (next || sending || !closable) return;
    onOpenChange(false);
  };
  const blockEscape = (event: KeyboardEvent) => {
    if (sending || !closable) event.preventDefault();
  };
  const wrap = (content: ReactNode) =>
    onSubmit ? (
      <form noValidate onSubmit={onSubmit} aria-busy={sending || undefined} className="contents">
        {content}
      </form>
    ) : (
      <div aria-busy={sending || undefined} className="contents">{content}</div>
    );

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={guard}>
        <SheetContent
          side="bottom"
          data-slot={slot}
          onOpenAutoFocus={onOpenAutoFocus}
          onEscapeKeyDown={blockEscape}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {wrap(
            <>
              <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
                <div className="min-w-0 flex-1">
                  <SheetTitle>{title}</SheetTitle>
                  {description && <SheetDescription className="mt-1 text-caption">{description}</SheetDescription>}
                </div>
                {closable && (
                  <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={() => guard(false)}>
                    <Icon icon={X} />
                  </Button>
                )}
              </header>
              <div className={footer ? "flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]" : "flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 py-4"}>{children}</div>
              {footer && <div className="bottom-bar flex items-center gap-2">{footer}</div>}
            </>,
          )}
        </SheetContent>
      </Sheet>
    );
  }

  const body = (
    <>
      <DialogHeader>
        {alert ? <AlertDialogTitle>{title}</AlertDialogTitle> : <DialogTitle>{title}</DialogTitle>}
        {description && (alert ? <AlertDialogDescription>{description}</AlertDialogDescription> : <DialogDescription className="text-muted">{description}</DialogDescription>)}
      </DialogHeader>
      <DialogBody className="gap-4">{children}</DialogBody>
      {footer && <DialogFooter>{footer}</DialogFooter>}
    </>
  );
  if (alert) {
    return (
      <AlertDialog open={open} onOpenChange={guard}>
        <AlertDialogContent data-slot={slot} onOpenAutoFocus={onOpenAutoFocus} onEscapeKeyDown={blockEscape} onCloseAutoFocus={onCloseAutoFocus}>
          {wrap(body)}
        </AlertDialogContent>
      </AlertDialog>
    );
  }
  return (
    <Dialog open={open} onOpenChange={guard}>
      <DialogContent data-slot={slot} onOpenAutoFocus={onOpenAutoFocus} onEscapeKeyDown={blockEscape} onCloseAutoFocus={onCloseAutoFocus}>
        {wrap(body)}
      </DialogContent>
    </Dialog>
  );
}

// 버튼 틀: 좁은 화면에서는 [취소]가 고정 폭이고 주 버튼이 남는 폭을 채운다(거래처 시트와 같다).
export function footerClasses(narrow: boolean) {
  return { secondary: narrow ? "w-24 flex-none" : undefined, primary: narrow ? "min-w-0 flex-1" : "min-w-24" };
}

// 결과를 아직 모르는 쓰기(응답이 오지 않았다). 입력은 잠기고 [결과 확인]이 한 번 같은 키로 다시 확인한다(SB-09-4 2·3번과 같은 틀).
export function PendingAlert({ action, sentAt, requestId, canRecheck, checking, notSent, onRecheck }: {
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
      data-slot="pending-member-alert"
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

// 한 쓰기의 결과 알림 한 벌. 400의 칸 오류와 409 아이디 중복은 호출한 대화상자가 칸에 연결하므로 여기서 그리지 않는다.
// 포커스는 알림으로 간다(알림이 새로 생기면).
// 서버가 이 구성원은 바꿀 수 없다고 한 이유 셋. 알림은 서버의 제목과 문구를 그대로 보이고 대화상자는 주 버튼을 거둔다(돌아가기만 남는다).
export const blockedCodes = ["CANNOT_CHANGE_SELF", "MEMBER_SHARED_ACCOUNT", "DEMO_ACCOUNT_PROTECTED"];

export function WriteAlerts({ write, label, hrefToList, onRecheck, onResubmit, skip, selfProtect = false }: {
  write: UseWrite;
  label: string;
  hrefToList: string;
  onRecheck: () => void;
  onResubmit: () => void;
  // 대화상자가 따로 그리는 문제(칸 오류)
  skip?: (code: string | undefined) => boolean;
  selfProtect?: boolean;
}) {
  const alertRef = useRef<HTMLDivElement>(null);
  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const problem = outcome?.problem;
  const sending = state.status === "sending";
  const checking = sending && state.phase === "recheck";
  const unconfirmed = state.status === "unconfirmed" || checking;
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const pendingInfo = state.pending ?? lastPending.current;
  const skipped = skip?.(problem?.code) ?? false;

  useEffect(() => {
    if (!outcome || skipped) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed", "access-denied"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome, skipped]);

  const settled = state.status === "settled";
  return (
    <>
      {settled && kind === "csrf-failed" && <CsrfAlert onResubmit={onResubmit} loading={false} />}
      {settled && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />}
      {settled && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
      {(settled || state.status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label={label}
          verb="저장"
          href={hrefToList}
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {settled && (kind === "rejected" || kind === "business-conflict") && !skipped && (
        selfProtect && problem && blockedCodes.includes(problem.code) ? (
          <InlineAlert
            ref={alertRef}
            tone="danger"
            data-slot="member-blocked-alert"
            title={problem.title ?? "바꿀 수 없는 구성원입니다"}
            meta={<RequestMeta requestId={outcome?.requestId} code={problem.code} status={problem.status} />}
          >
            {problem.detail}
          </InlineAlert>
        ) : (
          <RejectedAlert alertRef={alertRef} detail={problem?.detail} requestId={outcome?.requestId} code={problem?.code} status={problem?.status} />
        )
      )}
      {settled && kind === "access-denied" && problem?.status !== 404 && (
        <RejectedAlert
          alertRef={alertRef}
          detail="구성원 관리는 관리자만 할 수 있습니다."
          requestId={outcome?.requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {unconfirmed && kind !== "key-conflict" && pendingInfo && (
        <PendingAlert
          action={label}
          sentAt={pendingInfo.sentAt}
          requestId={pendingInfo.requestId}
          canRecheck={pendingInfo.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={onRecheck}
        />
      )}
    </>
  );
}
