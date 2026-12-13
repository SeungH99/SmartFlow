"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { objectParticle } from "@/lib/korean";
import { InlineAlert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RequestMeta } from "@/components/write-alerts";
import type { OrderStatus } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// ERP-S07 확정 취소 확인(SB-ERP-S07-1440-cancel, -390-cancel, Decisions 154, 159)과 초안 삭제 확인(SB-ERP-S07-1440-delete).
//
// 확정 취소: ERP-S08 출고 확인과 같은 틀이다. 768px 이상은 대화상자(최대 480px), 그보다 좁으면 전체 화면 시트다(Decisions 159).
// 본문은 안내 한 문장, 「SKU · 풀릴 예약 n개」 표, 사유 메모(선택, 주문 상세에 남는다)이고 바닥은 [돌아가기] · [확정 취소](danger)다.
// 열면 포커스는 [돌아가기]에 있다. Esc와 [돌아가기]는 닫고 포커스를 [확정 취소] 버튼으로 돌려준다(페이지가 정한다: onCloseAutoFocus).
// 요청이 날아가는 동안(sending)은 입력과 [돌아가기]가 잠기고 [확정 취소]는 aria-busy, 라벨 「취소 중」이다. Esc도 닫지 않는다.
// 상태가 바뀌어 거절된 요청(409)은 이 대화상자 안에 warning 알림으로 보이고 바닥에는 [닫기] 하나만 남는다(SB-09-2 142와 같다).
// 그 밖의 결과(결과 미확인, 서버 바쁨, 보내지 못함)는 페이지가 대화상자를 닫고 그린다(SB-09-2 4번대 패턴).
//
// 초안 삭제: AlertDialog(role=alertdialog)다. 390px도 시트가 아니라 같은 알림 대화상자다(작은 확인). 포커스는 [돌아가기]다.

export type CancelLine = { id: string; product: { sku: string; name: string }; quantity: number };

export type StateConflictView = {
  currentStatus: OrderStatus;
  fromVersion: number;
  toVersion: number;
  requestId?: string;
};

const noteHelpId = "cancel-note-help";

// 「풀릴 예약」 표. 취소하면 품목마다 RELEASE 이력이 남고 이 수량만큼 판매 가능이 늘어난다. 수량은 서버가 확정한 주문의 수량이다.
function ReleaseLines({ lines, narrow }: { lines: readonly CancelLine[]; narrow: boolean }) {
  if (narrow) {
    return (
      <ul aria-label="풀릴 예약 품목" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
        <li aria-hidden="true" className="flex items-baseline justify-between gap-2 bg-surface-2 px-3 py-2 text-label text-muted">
          <span>SKU · 상품</span>
          <span>풀릴 예약</span>
        </li>
        {lines.map((line) => (
          <li key={line.id} className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
            <span className="grid min-w-0 gap-1">
              <span className="font-mono text-mono text-default">{line.product.sku}</span>
              <span className="text-caption text-muted">{line.product.name}</span>
            </span>
            <Quantity value={line.quantity} tone="strong" className="font-medium" />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Table label="풀릴 예약 품목" className="min-w-0">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>SKU</TableHead>
          <TableHead>상품</TableHead>
          <TableHead className="num">풀릴 예약</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line) => (
          <TableRow key={line.id} className="hover:bg-transparent">
            <TableCell className="h-9 font-mono text-mono text-default">{line.product.sku}</TableCell>
            <TableCell className="h-9 w-full max-w-0 truncate text-default" title={line.product.name}>
              {line.product.name}
            </TableCell>
            <TableCell className="num h-9">
              <Quantity value={line.quantity} tone="strong" className="font-medium" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// 현재 상태를 문장에 쓰는 말(「출고된」, 「일부 출고된」). 알 수 없는 상태는 「바뀐」이다.
const stateAdjectives: Partial<Record<OrderStatus, string>> = {
  SHIPPED: "출고된",
  PARTIALLY_SHIPPED: "일부 출고된",
  CLOSED: "종결된",
  CANCELLED: "취소된",
};

export function StateConflictPanel({ conflict, action }: { conflict: StateConflictView; action: "cancel" | "delete" | "close" | "return" }) {
  const { currentStatus } = conflict;
  const sentence =
    action === "return"
      ? "다른 곳에서 이 주문이 바뀌어 지금은 반품할 수 없는 상태입니다. 최신 상태를 다시 읽었습니다."
      : action === "cancel"
      ? currentStatus === "SHIPPED"
        ? "다른 사용자가 이 주문을 먼저 출고했습니다. 최신 상세를 불러왔고 이미 출고된 주문은 취소할 수 없습니다."
        : currentStatus === "PARTIALLY_SHIPPED"
          ? "다른 사용자가 이 주문을 먼저 일부 출고했습니다. 최신 상세를 불러왔고 일부 나간 주문은 확정 취소가 아니라 남은 수량 취소만 할 수 있습니다."
          : currentStatus === "CLOSED"
            ? "다른 사용자가 이 주문을 먼저 종결했습니다. 최신 상세를 불러왔고 종결된 주문은 취소할 수 없습니다."
            : currentStatus === "CANCELLED"
              ? "다른 사용자가 이 주문을 먼저 취소했습니다. 최신 상세를 불러왔습니다."
              : "다른 곳에서 이 주문이 바뀌었습니다. 최신 상세를 불러왔습니다."
      : action === "close"
        ? currentStatus === "SHIPPED"
          ? "다른 사람이 방금 남은 수량을 모두 출고했습니다. 최신 상태를 다시 읽었습니다."
          : currentStatus === "CLOSED"
            ? "다른 사람이 이 주문을 먼저 종결했습니다. 최신 상태를 다시 읽었습니다."
            : currentStatus === "PARTIALLY_SHIPPED"
              ? "다른 곳에서 이 주문이 먼저 바뀌었습니다. 최신 상태를 다시 읽었습니다. 확인한 뒤 다시 취소하세요."
              : "다른 곳에서 이 주문이 바뀌었습니다. 최신 상태를 다시 읽었습니다."
        : currentStatus === "CONFIRMED"
          ? "다른 사용자가 이 주문을 먼저 확정했습니다. 확정된 주문은 삭제할 수 없고 확정 취소만 할 수 있습니다."
          : currentStatus === "DRAFT"
            ? "다른 곳에서 고쳐 버전이 달라졌습니다. 최신 초안을 불러왔습니다. 확인한 뒤 다시 삭제하세요."
            : `${stateAdjectives[currentStatus] ?? "바뀐"} 주문은 삭제할 수 없습니다. 최신 상세를 불러왔습니다.`;
  return (
    <InlineAlert
      tone="warning"
      data-slot="dialog-state-conflict"
      title="주문 상태가 바뀌었습니다"
      meta={
        <>
          <RequestMeta requestId={conflict.requestId} />
          {conflict.requestId && " · "}
          {`버전 ${conflict.fromVersion} → ${conflict.toVersion}`}
          <SupportInfo code="ORDER_STATE_CONFLICT" status={409} />
        </>
      }
    >
      {`${sentence} 현재 상태: `}
      <StatusBadge status={currentStatus} />
    </InlineAlert>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------
// 확정 취소

export type CancelDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orderNo: string;
  organizationName: string;
  lines: readonly CancelLine[];
  // 요청이 날아가는 중이다: 입력과 [돌아가기]가 잠기고 닫을 수 없다.
  sending: boolean;
  // 다른 쓰기가 막고 있다(결과 미확정, 다른 탭): [확정 취소]가 disabled다.
  blocked: boolean;
  // 409 ORDER_STATE_CONFLICT의 현재 상태. 있으면 본문이 알림으로 바뀌고 바닥은 [닫기] 하나다.
  conflict: StateConflictView | null;
  // [확정 취소]. 다듬은 사유 메모(없으면 undefined)를 넘긴다.
  onConfirm: (note: string | undefined) => void;
  onCloseAutoFocus: (event: Event) => void;
};

// 서버의 사유 메모 상한(backend sales.models.MAX_CANCEL_NOTE)과 같다.
export const cancelNoteLimit = 200;

export function CancelDialog({ open, onOpenChange, orderNo, organizationName, lines, sending, blocked, conflict, onConfirm, onCloseAutoFocus }: CancelDialogProps) {
  const narrow = useNarrow();
  const back = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const noteId = useId();

  // 열 때마다 빈 메모로 시작한다(지난 시도의 메모는 이 주문의 이력에 남지 않았다).
  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  const total = lines.reduce((sum, line) => sum + line.quantity, 0);
  const title = `주문 ${orderNo} 확정을 취소할까요?`;
  const trimmed = note.trim();

  function close() {
    if (sending) return;
    onOpenChange(false);
  }

  function confirm() {
    if (sending || blocked || conflict) return;
    onConfirm(trimmed === "" ? undefined : trimmed);
  }

  const guard = (next: boolean) => {
    if (!next && sending) return;
    onOpenChange(next);
  };

  const body = conflict ? (
    <StateConflictPanel conflict={conflict} action="cancel" />
  ) : (
    <>
      <p className="m-0">
        {`취소하면 아래 예약 ${formatCount(total)}개가 풀리고 판매 가능 수량이 늘어납니다. 취소한 주문은 되돌릴 수 없습니다.`}
        {!narrow && " 같은 품목으로 다시 작성하면 새 초안이 만들어집니다."}
      </p>
      <ReleaseLines lines={lines} narrow={narrow} />
      <div className="grid gap-1" data-slot="cancel-note">
        <label htmlFor={noteId} className="text-label text-default">
          사유 메모 <span className="font-normal text-muted">(선택)</span>
        </label>
        <Input
          id={noteId}
          value={note}
          maxLength={cancelNoteLimit}
          readOnly={sending}
          aria-describedby={noteHelpId}
          placeholder="예: 거래처 요청으로 납기 변경"
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            // 메모 칸의 Enter는 취소를 보내지 않는다(파괴적 동작은 버튼을 눌러서만).
            if (event.key === "Enter") event.preventDefault();
          }}
        />
        <p id={noteHelpId} className="m-0 text-caption text-muted">
          주문 상세에 남습니다.
        </p>
      </div>
    </>
  );

  const backButton = (
    <Button
      ref={back}
      onClick={close}
      aria-disabled={sending || undefined}
      className={narrow ? "w-24 flex-none" : undefined}
    >
      {conflict ? "닫기" : "돌아가기"}
    </Button>
  );
  const confirmButton = conflict ? null : (
    <Button
      variant="danger"
      onClick={confirm}
      loading={sending}
      loadingLabel="취소 중"
      disabled={blocked}
      className={narrow ? "min-w-0 flex-1" : "min-w-28"}
    >
      확정 취소
    </Button>
  );

  const focusBack = (event: Event) => {
    event.preventDefault();
    back.current?.focus();
  };

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={guard}>
        <SheetContent
          side="bottom"
          data-slot="cancel-dialog"
          aria-busy={sending || undefined}
          onOpenAutoFocus={focusBack}
          onEscapeKeyDown={(event) => {
            if (sending) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
            <div className="min-w-0 flex-1">
              <SheetTitle>{title}</SheetTitle>
              <SheetDescription className="mt-1 text-caption">{organizationName}</SheetDescription>
            </div>
            <Button variant="ghost" size="icon" aria-label="닫기" aria-disabled={sending || undefined} onClick={close}>
              <Icon icon={X} />
            </Button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{body}</div>
          <div className="bottom-bar flex items-center gap-2">
            {backButton}
            {confirmButton}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={guard}>
      <DialogContent
        data-slot="cancel-dialog"
        aria-busy={sending || undefined}
        className="max-h-[calc(100dvh-4rem)] overflow-auto"
        onOpenAutoFocus={focusBack}
        onEscapeKeyDown={(event) => {
          if (sending) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-caption">{organizationName}</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0">{body}</DialogBody>
        <DialogFooter className="shrink-0">
          {backButton}
          {confirmButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------
// 초안 삭제

export type DeleteDraftDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orderNo: string;
  lineCount: number;
  sending: boolean;
  blocked: boolean;
  conflict: StateConflictView | null;
  onConfirm: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function DeleteDraftDialog({ open, onOpenChange, orderNo, lineCount, sending, blocked, conflict, onConfirm, onCloseAutoFocus }: DeleteDraftDialogProps) {
  const back = useRef<HTMLButtonElement>(null);
  const guard = (next: boolean) => {
    if (!next && sending) return;
    onOpenChange(next);
  };
  return (
    <AlertDialog open={open} onOpenChange={guard}>
      <AlertDialogContent
        data-slot="delete-dialog"
        aria-busy={sending || undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          back.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (sending) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <AlertDialogTitle>{`초안 ${orderNo}${objectParticle(orderNo)} 삭제할까요?`}</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          {conflict ? (
            <StateConflictPanel conflict={conflict} action="delete" />
          ) : (
            <AlertDialogDescription>
              {`삭제한 초안은 되살릴 수 없습니다. 입력한 품목 ${formatCount(lineCount)}개가 모두 사라집니다. 재고와 예약에는 영향이 없습니다.`}
            </AlertDialogDescription>
          )}
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel ref={back} aria-disabled={sending || undefined} onClick={(event) => sending && event.preventDefault()}>
            {conflict ? "닫기" : "돌아가기"}
          </AlertDialogCancel>
          {!conflict && (
            <Button
              variant="danger"
              onClick={() => {
                if (!sending && !blocked) onConfirm();
              }}
              loading={sending}
              loadingLabel="삭제 중"
              disabled={blocked}
              className={cn("min-w-28")}
            >
              초안 삭제
            </Button>
          )}
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
