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

// ERP-S08 전체 출고 확인 (화면정의서 ERP-S08, SB-ERP-S08-1440 / -390, SB-09-1 3번, DESIGN Dialog 출고 확인).
// ERP-S07의 CONFIRMED 주문에서 연다. 768px 이상은 대화상자(최대 480px), 그보다 좁으면 닫기 버튼과 아래쪽 [취소]·[전체 출고 기록]
// 바가 있는 전체 화면 시트다. scrim을 눌러도 닫히지 않는다.
//
// 시트가 대화상자 안에 두는 한 가지, 주문의 최신 읽기를 이 컴포넌트가 쥔다. 열 때마다 주문을 다시 읽는다(페이지 자신의 읽기라
// 뒤의 페이지도 같은 주문을 보인다). 그 읽기가 돌아올 때까지 확인 버튼은 막혀 있다.
//   reading   「최신 주문을 확인하는 중입니다…」, 확인 버튼 disabled, [취소]는 동작
//   failed    danger InlineAlert + [다시 시도]. 확인 버튼은 disabled로 남고, 재시도가 성공하면 포커스가 제목으로 간다
//   empty     품목 없음: 표 자리에 DESIGN의 문장. 확인 버튼은 disabled로 남는다
//   ready     안내 문장과 품목 표. 확인 버튼은 이 읽기의 version을 보낸다
// 버튼을 누른 뒤의 일(쓰기의 응답, 상태 충돌, 결과 미확정, 오류)은 여기가 아니라 페이지가 그린다. 대화상자는 닫히고 알림은
// 페이지에 뜬다(SB-09-2, 9-4: 「S08에서 났으면 대화상자를 닫고 ERP-S07에 보인다」).
// 요청이 날아가는 동안은 닫을 수 없다: [취소]는 aria-disabled이고 Esc와 닫기 버튼은 아무것도 하지 않는다.
//
// 표(ShipLines)는 주문 하나를 그리는 순수 표시 컴포넌트다. 이후 주문 목록의 일괄 출고 대화상자가 주문마다 같은 표를 그릴 수 있다.

export type ShipLine = { id: string; product: { sku: string; name: string }; quantity: number };
export type ShipOrder = { orderNo: string; lines: readonly ShipLine[] };

// 「출고 요약 표」: SKU(mono), 상품(768px 이상은 title이 붙은 한 줄, 그보다 좁으면 줄바꿈: 터치 화면은 title을 볼 수 없다),
// 출고 수량(strong, tabular). 수량은 확인용이라 여기서 바꾸는 것이 없다. 행 높이는 대화상자(시트의 compact 표)에서 36px,
// 시트에서 44px다.
// 화면이 낮을 때 대화상자가 지키는 최소 높이는 데이터 4행이다. 품목이 그보다 적은 주문에는 빈 줄을 채우지 않는다.
const compactMinHeight = ["min-h-18", "min-h-27", "min-h-36", "min-h-45"] as const;

export function ShipLines({ order, compact }: { order: ShipOrder; compact: boolean }) {
  return (
    <Table label="출고 품목" className={cn("min-w-0", compact && shipTableMinHeight(order.lines.length))}>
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

// 최신 주문을 읽는 중과 읽기 실패의 본문. 일괄 출고 확인(ERP-S05)도 같은 것을 쓴다(DESIGN: 조회 중과 조회 실패는 ERP-S08과 같다).
export function ShipReading() {
  return (
    <div role="status" className="flex items-center gap-2 px-2 py-3 text-caption text-subtle">
      <Spinner />
      최신 주문을 확인하는 중입니다. 확인이 끝나야 출고할 수 있습니다.
    </div>
  );
}

export function ShipReadFailed({ error, retrying, onRetry }: { error: ReadError | null; retrying: boolean; onRetry: () => void }) {
  return (
    <InlineAlert
      tone="danger"
      data-slot="ship-read-failed"
      title="최신 주문을 확인하지 못했습니다"
      meta={<RequestMeta requestId={error?.problem?.requestId} />}
      actions={
        <Button size="sm" onClick={onRetry} loading={retrying} loadingLabel="불러오는 중">
          <Icon icon={RotateCw} />
          다시 시도
        </Button>
      }
    >
      {error?.kind === "problem" ? "" : `${readFailureCause(error?.kind ?? "unavailable")} `}
      확인이 끝나야 출고할 수 있습니다.
    </InlineAlert>
  );
}

// 표가 화면이 낮을 때 지키는 최소 높이는 데이터 4행이다. 행이 그보다 적으면 빈 줄을 채우지 않는다(머리 + 행 × 36px).
export function shipTableMinHeight(rows: number): string {
  return compactMinHeight[Math.min(Math.max(rows, 1), 4) - 1];
}

type ReadState =
  | { phase: "reading" }
  | { phase: "ready"; order: Order }
  | { phase: "empty"; order: Order }
  | { phase: "failed"; error: ReadError | null; retrying: boolean };

export type ShipDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 페이지가 보이는 주문 번호. 최신 읽기가 돌아올 때까지 품목 수는 페이지의 것이다.
  orderNo: string;
  lineCount: number;
  // 주문을 다시 읽는다. 뒤의 페이지가 같은 주문을 보이도록 페이지 자신의 읽기를 넘긴다.
  read: () => Promise<QueryObserverResult<Order>>;
  // 쓰기가 날아가는 중이다: 대화상자를 닫을 수 없고 버튼은 기록 중이다.
  sending: boolean;
  // 다른 쓰기가 이 쓰기를 막고 있다(결과 미확정, 다른 탭): 버튼이 disabled다. 막힘이 풀리면 대화상자가 주문을 다시 읽고,
  // 그 읽기가 돌아온 뒤에야 버튼이 켜진다.
  blocked: boolean;
  // [전체 출고 기록]. 이 대화상자가 마지막에 읽은 주문을 넘기고, 페이지가 그 `version`을 보낸다.
  onConfirm: (order: Order) => void;
  // 최신 읽기가 주문이 더는 CONFIRMED가 아니라고 한다: 페이지가 이 대화상자를 닫고 상태를 알린다.
  onStale: (order: Order) => void;
  // 최신 읽기가 주문이나 그 권한이 사라졌다고 한다(404, 403): 페이지가 접근 상태를 그린다.
  onLost: (status: 403 | 404) => void;
  // 대화상자가 닫힌 뒤 포커스가 갈 곳(페이지가 안다: 버튼, 제목, 알림).
  onCloseAutoFocus: (event: Event) => void;
};

export function ShipDialog({ open, onOpenChange, orderNo, lineCount, read, sending, blocked, onConfirm, onStale, onLost, onCloseAutoFocus }: ShipDialogProps) {
  const narrow = useNarrow();
  const [state, setState] = useState<ReadState>({ phase: "reading" });
  const turn = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  // 성공한 재시도는 포커스를 제목에 둔다(open-items 70). 첫 읽기는 대화상자가 연 자리에 포커스를 그대로 둔다.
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
    // 그 사이 닫혔거나 다시 열렸거나 다시 물었다: 이 응답은 사람이 기다리는 응답이 아니다.
    if (turn.current !== mine) return;
    if (result?.isSuccess) {
      // 방금 읽기가 돌려준 주문만 보이고 보낸다. 읽기가 실패한 뒤의 캐시는 사람이 누른 때보다 오래됐다.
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
    // CSRF_FAILED 말고 읽기의 403은 모두 권한이 없다는 뜻이다(ROLE_REQUIRED 외의 코드도).
    if (problem && problem.status === 403 && problem.code !== "CSRF_FAILED") {
      latest.current.onLost(403);
      return;
    }
    setState({ phase: "failed", error, retrying: false });
  }, []);

  useEffect(() => {
    if (open) void load(false);
    else turn.current += 1;
  }, [open, load]);

  // 다른 탭이 쥔 락이 풀려 막힘이 사라졌다. 그 사이 주문이 바뀌었을 수 있으니 버튼을 켜기 전에 다시 읽는다.
  const wasBlocked = useRef(blocked);
  useEffect(() => {
    if (open && wasBlocked.current && !blocked) void load(false);
    wasBlocked.current = blocked;
  }, [blocked, open, load]);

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
      {state.phase === "reading" && <ShipReading />}
      {state.phase === "failed" && <ShipReadFailed error={state.error} retrying={state.retrying} onRetry={() => void load(true)} />}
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
