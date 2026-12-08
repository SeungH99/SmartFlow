"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { RequestMeta } from "@/components/write-alerts";
import { useNarrow } from "@/components/use-narrow";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause } from "@/lib/inventory";
import { ReadError } from "@/lib/query";
import { cn } from "@/lib/utils";

// ERP-S08 전체 출고 확인 (화면정의서 ERP-S08, SB-ERP-S08-1440 / -390, SB-09-1 number 3, DESIGN Dialog 출고 확인).
// Opened from the CONFIRMED order on ERP-S07. At 768px and wider it is a dialog (max 480px), below that a full screen sheet
// with a close button and a bar of [취소] and [전체 출고 기록] at the bottom. The scrim does not close it.
//
// It owns the one thing the sheet puts inside the dialog: the latest read of the order. Every time it opens it reads the order
// again (the page's own read, so the page behind shows the same order). Until that read is back the confirm button is blocked.
//   reading   「최신 주문을 확인하는 중입니다…」, the confirm button is disabled, [취소] works
//   failed    InlineAlert danger + [다시 시도]; the confirm button stays disabled; a retry that works moves the focus to the title
//   empty     no lines: DESIGN's sentence in place of the table; the confirm button stays disabled
//   ready     the note and the table of the lines; the confirm button sends the version of THIS read
// Everything after the press (the answer of the write, a state conflict, an unknown result, an error) is drawn by the page, not here:
// the dialog closes and the page shows the alert (SB-09-2, 9-4: 「S08에서 났으면 대화상자를 닫고 ERP-S07에 보인다」).
// While the request is in the air the dialog cannot be closed: [취소] is aria-disabled, Esc and the close button do nothing.
//
// The table is a pure drawing of one order (ShipLines), so the batch ship dialog of the order list (a later task) can draw the same
// table for each of its orders.

export type ShipLine = { id: string; product: { sku: string; name: string }; quantity: number };
export type ShipOrder = { orderNo: string; lines: readonly ShipLine[] };

// 「출고 요약 표」: SKU (mono), 상품 (one line with a title at 768px and wider, wrapped below it: a touch screen cannot show the title),
// 출고 수량 (strong, tabular). The quantities are for checking; nothing here changes them. Rows are 36px in the dialog (the compact table
// of the sheet) and 44px on the sheet.
// 4 data rows is the least the dialog keeps when the screen is short; a shorter order is not padded.
const compactMinHeight = ["min-h-18", "min-h-27", "min-h-36", "min-h-45"] as const;

export function ShipLines({ order, compact }: { order: ShipOrder; compact: boolean }) {
  const least = compactMinHeight[Math.min(Math.max(order.lines.length, 1), 4) - 1];
  return (
    <Table label="출고 품목" className={cn("min-w-0", compact && least)}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>SKU</TableHead>
          <TableHead>상품</TableHead>
          <TableHead className="num">출고 수량</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {order.lines.map((line) => (
          <TableRow key={line.id} className="hover:bg-transparent">
            <TableCell className={cn("font-mono text-mono text-default", compact && "h-9")}>{line.product.sku}</TableCell>
            <TableCell
              className={cn("text-default", compact ? "h-9 w-full max-w-0 truncate" : "whitespace-normal")}
              title={compact ? line.product.name : undefined}
            >
              {line.product.name}
            </TableCell>
            <TableCell className={cn("num", compact && "h-9")}>
              <Quantity value={line.quantity} tone="strong" className="font-medium" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

type ReadState =
  | { phase: "reading" }
  | { phase: "ready"; order: Order }
  | { phase: "empty"; order: Order }
  | { phase: "failed"; error: ReadError | null; retrying: boolean };

export type ShipDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The number the page shows. The count is the page's until the latest read is back.
  orderNo: string;
  lineCount: number;
  // Reads the order again. The page gives its own read so that the page behind shows the same order.
  read: () => Promise<QueryObserverResult<Order>>;
  // The write is in the air: the dialog cannot be closed and the button is busy.
  sending: boolean;
  // Another write blocks this one (a result that is not known, another tab): the button is disabled.
  blocked: boolean;
  // [전체 출고 기록] with the order this dialog read last. The page sends its `version`.
  onConfirm: (order: Order) => void;
  // The latest read says the order is not CONFIRMED any more: the page closes this and tells the state.
  onStale: (order: Order) => void;
  // The latest read says the order or the right to it is gone (404, 403): the page shows the access state.
  onLost: (status: 403 | 404) => void;
  // Where the focus goes when the dialog has closed (the page knows: the button, the title or an alert).
  onCloseAutoFocus: (event: Event) => void;
};

export function ShipDialog({ open, onOpenChange, orderNo, lineCount, read, sending, blocked, onConfirm, onStale, onLost, onCloseAutoFocus }: ShipDialogProps) {
  const narrow = useNarrow();
  const [state, setState] = useState<ReadState>({ phase: "reading" });
  const turn = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  // A retry that works puts the focus on the title (open-items 70); the first read leaves it where the dialog opened it.
  const focusTitleNext = useRef(false);
  const latest = useRef({ read, onStale, onLost });
  latest.current = { read, onStale, onLost };

  const load = useCallback(async (retry: boolean) => {
    const mine = ++turn.current;
    if (retry) setState((previous) => (previous.phase === "failed" ? { ...previous, retrying: true } : previous));
    else setState({ phase: "reading" });
    let result: QueryObserverResult<Order> | null;
    try {
      result = await latest.current.read();
    } catch {
      result = null;
    }
    // Closed, opened again or asked again since: this answer is not the one the person waits for.
    if (turn.current !== mine) return;
    if (result?.isSuccess) {
      // Only an order the read just returned is shown or sent: after a failed read the cache is older than the person's press.
      const fresh = result.data;
      if (fresh.status !== "CONFIRMED") {
        latest.current.onStale(fresh);
        return;
      }
      focusTitleNext.current = retry;
      setState(fresh.lines.length > 0 ? { phase: "ready", order: fresh } : { phase: "empty", order: fresh });
      return;
    }
    const error = result?.error instanceof ReadError ? result.error : null;
    const problem = error?.kind === "problem" ? error.problem : undefined;
    if (problem && (problem.status === 404 || problem.code === "NOT_FOUND")) {
      latest.current.onLost(404);
      return;
    }
    if (problem && problem.status === 403 && problem.code === "ROLE_REQUIRED") {
      latest.current.onLost(403);
      return;
    }
    setState({ phase: "failed", error, retrying: false });
  }, []);

  useEffect(() => {
    if (open) void load(false);
    else turn.current += 1;
  }, [open, load]);

  useEffect(() => {
    if (!focusTitleNext.current || (state.phase !== "ready" && state.phase !== "empty")) return;
    focusTitleNext.current = false;
    title.current?.focus();
  }, [state]);

  const ready = state.phase === "ready" ? state.order : null;
  const count = state.phase === "ready" || state.phase === "empty" ? state.order.lines.length : lineCount;
  const busy = sending;

  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  function confirm() {
    if (ready && !busy && !blocked) onConfirm(ready);
  }

  const subtitle = <Subtitle orderNo={orderNo} count={count} />;

  const body = (
    <>
      {state.phase === "reading" && (
        <div role="status" className="flex items-center gap-2 px-2 py-3 text-caption text-subtle">
          <Spinner />
          최신 주문을 확인하는 중입니다. 확인이 끝나야 출고할 수 있습니다.
        </div>
      )}
      {state.phase === "failed" && (
        <InlineAlert
          tone="danger"
          data-slot="ship-read-failed"
          title="최신 주문을 확인하지 못했습니다"
          meta={<RequestMeta requestId={state.error?.problem?.requestId} />}
          actions={
            <Button size="sm" onClick={() => void load(true)} loading={state.retrying} loadingLabel="불러오는 중">
              <Icon icon={RotateCw} />
              다시 시도
            </Button>
          }
        >
          {state.error?.kind === "problem" ? "" : `${readFailureCause(state.error?.kind ?? "unavailable")} `}
          확인이 끝나야 출고할 수 있습니다.
        </InlineAlert>
      )}
      {state.phase === "empty" && (
        <p data-slot="ship-empty" className="px-2 py-3 text-muted">
          출고할 품목이 없어 기록할 수 없습니다. 닫고 주문을 다시 확인하세요.
        </p>
      )}
      {state.phase === "ready" && (
        <>
          <p className="shrink-0">
            아래 수량 전부를 출고로 기록합니다. 각 품목의 실재고와 예약이 같은 수량만큼 줄어듭니다. 부분 출고는 할 수 없습니다.
          </p>
          <ShipLines order={state.order} compact={!narrow} />
        </>
      )}
    </>
  );

  const cancel = (
    <Button onClick={close} aria-disabled={busy || undefined} className={narrow ? "w-24 flex-none" : undefined}>
      취소
    </Button>
  );
  const record = (
    <Button
      variant="primary"
      onClick={confirm}
      loading={busy}
      loadingLabel="기록 중"
      disabled={!ready || blocked}
      className={narrow ? "min-w-0 flex-1" : "min-w-32"}
    >
      전체 출고 기록
    </Button>
  );

  const guard = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={guard}>
        <SheetContent
          side="bottom"
          data-slot="ship-dialog"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
            <div className="min-w-0 flex-1">
              <SheetTitle ref={title}>주문 전체 출고</SheetTitle>
              <SheetDescription className="mt-1 text-caption">{subtitle}</SheetDescription>
            </div>
            <Button variant="ghost" size="icon" aria-label="닫기" aria-disabled={busy || undefined} onClick={close}>
              <Icon icon={X} />
            </Button>
          </header>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom,0px))]">{body}</div>
          <div className="bottom-bar flex items-center gap-2">
            {cancel}
            {record}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={guard}>
      <DialogContent
        data-slot="ship-dialog"
        className="max-h-[calc(100dvh-4rem)] overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle ref={title}>주문 전체 출고</DialogTitle>
          <DialogDescription className="text-caption">{subtitle}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col">{body}</DialogBody>
        <DialogFooter className="shrink-0">
          {cancel}
          {record}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Subtitle({ orderNo, count }: { orderNo: string; count: number }): ReactNode {
  return (
    <>
      <span className="font-mono text-mono">{orderNo}</span>
      {` · 품목 ${formatCount(count)}개`}
    </>
  );
}
