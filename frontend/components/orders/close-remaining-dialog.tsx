"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCount } from "@/lib/format";
import { StateConflictPanel, type StateConflictView } from "./cancel-dialog";

// ERP-S07 남은 수량 취소 확인(2.0 I-4 잔량 취소, SB-ERP-S07-1440-close-remaining, 계획 6-D, E2-8). 확정 취소 확인(cancel-dialog.tsx, Decisions 154)과 같은 틀이다:
// 768px 이상은 대화상자, 그보다 좁으면 전체 화면 시트다. 본문은 안내 한 문장(이미 출고한 수량은 그대로이고 종결한 주문은 더 출고할 수 없다), 「풀릴 예약」 표(남은 수량이
// 있는 품목만), 사유 메모(선택)이고 바닥은 [돌아가기] · [잔량 취소](danger)다. 열면 포커스는 [돌아가기]에 있다. Esc와 [돌아가기]는 닫고 포커스를 [잔량 취소] 버튼으로
// 돌려준다(페이지가 정한다: onCloseAutoFocus). 요청이 날아가는 동안(sending)은 입력과 [돌아가기]가 잠기고 [잔량 취소]는 aria-busy, 라벨 「취소 중」이다. Esc도 닫지 않는다.
// 다른 사람이 먼저 바꿔 거절된 요청(409 ORDER_STATE_CONFLICT)은 이 대화상자 안에 warning 알림과 현재 상태로 보이고 [잔량 취소]는 disabled다(SB 409 장).
// 그 밖의 결과(결과 미확인, 서버 바쁨, 보내지 못함)는 페이지가 대화상자를 닫고 그린다(SB-09-2).

export type CloseLine = { id: string; product: { sku: string; name: string }; quantity: number; shippedQuantity: number };

const noteHelpId = "close-note-help";

// 서버의 사유 메모 상한(backend sales.models.MAX_CLOSE_NOTE)과 같다.
export const closeNoteLimit = 200;

// 풀릴 예약: 남은 수량(주문 수량 - 출고)이 있는 품목만이다. 이미 다 나간 품목에는 RELEASE 이력이 없다.
export function releasingLines(lines: readonly CloseLine[]): { id: string; product: CloseLine["product"]; quantity: number }[] {
  return lines
    .filter((line) => line.quantity > line.shippedQuantity)
    .map((line) => ({ id: line.id, product: line.product, quantity: line.quantity - line.shippedQuantity }));
}

function ReleaseRows({ lines, narrow }: { lines: ReturnType<typeof releasingLines>; narrow: boolean }) {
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

export type CloseRemainingDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orderNo: string;
  lines: readonly CloseLine[];
  // 요청이 날아가는 중이다: 입력과 [돌아가기]가 잠기고 닫을 수 없다.
  sending: boolean;
  // 다른 쓰기가 막고 있다(결과 미확정, 다른 탭): [잔량 취소]가 disabled다.
  blocked: boolean;
  // 409 ORDER_STATE_CONFLICT의 현재 상태. 있으면 본문이 알림으로 바뀌고 [잔량 취소]는 disabled다.
  conflict: StateConflictView | null;
  // [잔량 취소]. 다듬은 사유 메모(없으면 undefined)를 넘긴다.
  onConfirm: (note: string | undefined) => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function CloseRemainingDialog({ open, onOpenChange, orderNo, lines, sending, blocked, conflict, onConfirm, onCloseAutoFocus }: CloseRemainingDialogProps) {
  const narrow = useNarrow();
  const back = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useState("");
  const noteId = useId();

  // 열 때마다 빈 메모로 시작한다.
  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  const releasing = releasingLines(lines);
  const total = releasing.reduce((sum, line) => sum + line.quantity, 0);
  const title = "남은 수량 취소";
  const subtitle = conflict ? orderNo : `${orderNo} · 풀릴 예약 ${formatCount(total)}개`;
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
    <StateConflictPanel conflict={conflict} action="close" />
  ) : (
    <>
      <p className="m-0">
        남은 수량의 예약을 풀고 이 주문을 종결합니다. 이미 출고한 수량은 그대로입니다. 종결한 주문은 더 출고할 수 없습니다.
      </p>
      <ReleaseRows lines={releasing} narrow={narrow} />
      <div className="grid gap-1" data-slot="close-note">
        <label htmlFor={noteId} className="text-label text-default">
          사유 메모 <span className="font-normal text-muted">(선택)</span>
        </label>
        <Input
          id={noteId}
          value={note}
          maxLength={closeNoteLimit}
          readOnly={sending}
          aria-describedby={noteHelpId}
          placeholder="예: 거래처가 남은 수량을 취소함"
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
    <Button ref={back} onClick={close} aria-disabled={sending || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      돌아가기
    </Button>
  );
  const confirmButton = (
    <Button
      variant="danger"
      onClick={confirm}
      loading={sending}
      loadingLabel="취소 중"
      disabled={blocked || conflict !== null}
      className={narrow ? "min-w-0 flex-1" : "min-w-28"}
    >
      잔량 취소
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
          data-slot="close-remaining-dialog"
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
              <SheetDescription className="mt-1 text-caption">{subtitle}</SheetDescription>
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
        data-slot="close-remaining-dialog"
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
          <DialogDescription className="text-caption">{subtitle}</DialogDescription>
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
