"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { StatusBadge } from "@/components/ui/badge";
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
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { RequestMeta } from "@/components/write-alerts";
import type { PurchaseOrderDetail } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { formatWon } from "@/lib/money";
import { purchaseOrderBadgeStatus, rejectNoteMaxLength, rejectNoteRequiredMessage } from "@/lib/purchasing";

// ERP-S16 [반려] 대화상자 (2.0 I-8, SB-ERP-S16-1440-reject, SB-ERP-S16-390-approval의 반려 시트, SB-09-1 입력 폐기).
// 관리자가 승인 대기 발주에서 연다. 사유(필수, 200자)를 입력하고 [반려]를 누르면 보낸다. 비어 있으면 서버에 보내지 않고 포커스는 누른 버튼에 둔다(#56):
// 칸 테두리와 문구 「반려 사유를 입력하세요」, assertive 알림, 빈 칸 흔들림(흔들림이 있고 포커스 이동은 없다).
// 입력이 있는데 닫으면(Esc, [돌아가기], 닫기) 입력 폐기 확인을 거친다. 열면 포커스는 제목이고 닫으면 [반려] 버튼으로 돌아간다(부모가 onCloseAutoFocus로 한다).
// 서버가 409 PO_STATE_CONFLICT를 주면(승인과 철회가 먼저 처리됐다) 대화상자 안에서 warning 알림과 지금 상태를 보이고 [반려]를 비활성으로 둔다. 닫으면 상세가 최신 값으로 다시 그려진다.
// 부모가 쓰기(useWrite 하나)를 쥐고, 이 컴포넌트는 입력과 알림만 그린다.

export type RejectConflict = { status: string; version: number; requestId?: string; code?: string; httpStatus?: number };

type Props = {
  open: boolean;
  po: PurchaseOrderDetail;
  sending: boolean;
  // 서버가 /note를 400으로 돌려준 문장(그대로 칸 아래에 쓴다).
  serverError: string | null;
  conflict: RejectConflict | null;
  onSubmit: (note: string) => void;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
};

const help = "작성자가 상세와 이력에서 읽습니다. 반려하면 이 발주는 고칠 수 없고, 작성자가 [다시 작성]으로 새 초안을 만듭니다.";

export function RejectDialog({ open, po, sending, serverError, conflict, onSubmit, onOpenChange, onCloseAutoFocus }: Props) {
  const narrow = useNarrow();
  const ids = { field: useId(), error: useId(), help: useId() };
  const [note, setNote] = useState("");
  const [empty, setEmpty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const validation = useValidationFeedback();

  // 열 때마다 새로 시작한다.
  useEffect(() => {
    if (open) return;
    setNote("");
    setEmpty(false);
    validation.clear();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = note.trim() !== "" && conflict === null;
  const error = empty ? rejectNoteRequiredMessage : serverError;

  function requestClose() {
    if (sending) return;
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onOpenChange(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (sending || conflict) return;
    if (note.trim() === "") {
      setEmpty(true);
      validation.fail(`반려 사유: ${rejectNoteRequiredMessage}`, [ids.field], 1);
      return;
    }
    setEmpty(false);
    validation.clear();
    onSubmit(note);
  }

  const summary = (
    <div className="flex flex-col gap-1" data-slot="reject-summary">
      <p className="flex items-baseline gap-3">
        <span className="text-label text-muted">합계</span>
        <span className="num text-body-strong text-strong">{formatWon(po.totalAmount)}</span>
      </p>
      <p className="text-caption text-muted">{`· ${po.supplier.name} · 품목 ${formatCount(po.lines.length)}개`}</p>
    </div>
  );

  const fields = (
    <>
      {conflict ? (
        <InlineAlert
          tone="warning"
          data-slot="reject-conflict-alert"
          title="이미 다른 사람이 처리한 발주입니다"
          meta={<RequestMeta requestId={conflict.requestId} code={conflict.code} status={conflict.httpStatus} />}
        >
          <span className="inline-flex flex-wrap items-center gap-x-2">
            <span>최신 상태를 다시 읽었습니다. 현재 상태:</span>
            {isKnownBadge(conflict.status) && <StatusBadge status={purchaseOrderBadgeStatus(conflict.status)} />}
            <span>{`· 버전 ${conflict.version}`}</span>
          </span>
        </InlineAlert>
      ) : null}
      {summary}
      <div className="flex flex-col gap-2">
        <label htmlFor={ids.field} className="text-label text-muted">
          반려 사유 <span className="ml-1 font-normal text-subtle">필수</span>
        </label>
        <div data-shake>
          <Input
            id={ids.field}
            type="text"
            autoComplete="off"
            maxLength={rejectNoteMaxLength + 16}
            placeholder="예: 단가가 지난 발주보다 높습니다"
            readOnly={sending || conflict !== null}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${ids.error} ${ids.help}` : ids.help}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setEmpty(false);
            }}
          />
        </div>
        {error && (
          <p id={ids.error} role="alert" className="flex items-start gap-2 text-caption text-danger-text">
            <span className="flex h-4.5 items-center">
              <Icon icon={CircleAlert} />
            </span>
            {error}
          </p>
        )}
        <p id={ids.help} className="text-caption text-subtle">
          {help}
        </p>
      </div>
    </>
  );

  const cancelButton = (
    <Button type="button" onClick={requestClose} aria-disabled={sending || undefined} className={narrow ? "w-28 flex-none" : undefined}>
      돌아가기
    </Button>
  );
  const rejectButton = (
    <Button
      type="submit"
      variant="danger"
      loading={sending}
      loadingLabel="반려 중"
      disabled={conflict !== null}
      className={narrow ? "min-w-0 flex-1" : "min-w-24"}
    >
      반려
    </Button>
  );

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
          <AlertDialogDescription>이 창을 닫으면 입력 중인 반려 사유가 사라집니다.</AlertDialogDescription>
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
    <form noValidate onSubmit={submit} aria-busy={sending || undefined} className="contents">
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
            data-slot="reject-dialog"
            onEscapeKeyDown={(event) => {
              if (sending) event.preventDefault();
            }}
            onCloseAutoFocus={onCloseAutoFocus}
          >
            {form(
              <>
                <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
                  <div className="min-w-0 flex-1">
                    <SheetTitle>발주 반려</SheetTitle>
                    <SheetDescription className="mt-1 text-caption font-mono">{po.poNo}</SheetDescription>
                  </div>
                  <Button type="button" variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={requestClose}>
                    <Icon icon={X} />
                  </Button>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{fields}</div>
                <div className="bottom-bar flex items-center gap-2">
                  {cancelButton}
                  {rejectButton}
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
          data-slot="reject-dialog"
          onEscapeKeyDown={(event) => {
            if (sending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {form(
            <>
              <DialogHeader>
                <DialogTitle>발주 반려</DialogTitle>
                <DialogDescription className="font-mono text-muted">{po.poNo}</DialogDescription>
              </DialogHeader>
              <DialogBody className="gap-4">{fields}</DialogBody>
              <DialogFooter>
                {cancelButton}
                {rejectButton}
              </DialogFooter>
            </>,
          )}
        </DialogContent>
      </Dialog>
      {discard}
    </>
  );
}

function isKnownBadge(status: string): status is PurchaseOrderDetail["status"] {
  return ["DRAFT", "PENDING_APPROVAL", "REJECTED", "ORDERED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED", "CANCELLED"].includes(status);
}
