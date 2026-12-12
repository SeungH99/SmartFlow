"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";
import { CircleAlert, RotateCw, X } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { RequestMeta } from "@/components/write-alerts";
import { useNarrow } from "@/components/use-narrow";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { ValidationLive, shakeFields, useValidationFeedback } from "@/components/validation-feedback";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause } from "@/lib/inventory";
import { ReadError } from "@/lib/query";
import {
  cleanShipInput,
  initialShipValues,
  planShipment,
  remainingOf,
  remainingTotal,
  shipMessages,
  shipRequestBody,
  type ShipRow,
} from "@/lib/ship";
import { cn } from "@/lib/utils";

// ERP-S08 출고 확인(2.0 I-4 부분 출고, 화면정의서 ERP-S08, SB-ERP-S08-1440 / -1440-errors / -1440-remaining / -390, SB-09-1 3번, DESIGN Dialog 출고 확인).
// ERP-S07의 CONFIRMED나 PARTIALLY_SHIPPED 주문에서 연다. 768px 이상은 대화상자(최대 560px), 그보다 좁으면 닫기 버튼과 아래쪽 [취소]·[출고]
// 바가 있는 전체 화면 시트다. scrim을 눌러도 닫히지 않는다. 품목마다 「출고 수량」 칸이 있고 기본값은 잔량 전부다(그대로 누르면 전량 출고).
//
// 시트가 대화상자 안에 두는 한 가지, 주문의 최신 읽기를 이 컴포넌트가 쥔다. 열 때마다 주문을 다시 읽는다(페이지 자신의 읽기라
// 뒤의 페이지도 같은 주문을 보인다). 그 읽기가 돌아올 때까지 확인 버튼은 막혀 있다.
//   reading   「최신 주문을 확인하는 중입니다…」, 확인 버튼 disabled, [취소]는 동작
//   failed    danger InlineAlert + [다시 시도]. 확인 버튼은 disabled로 남고, 재시도가 성공하면 포커스가 제목으로 간다
//   empty     출고할 품목 없음: 표 자리에 DESIGN의 문장. 확인 버튼은 disabled로 남는다
//   ready     안내 문장, 품목 표(잔량, 판매 가능 참고, 출고 수량), 합계와 나머지. 확인 버튼은 이 읽기의 version과 입력한 수량을 보낸다
// 수량 검사(SB-ERP-S08-1440-errors): [출고]를 누르면 잔량을 넘는 칸에 「출고 가능 n개 이하로 입력하세요」가 칸 아래에 나오고(포커스는 버튼에 남고 알림은
// assertive) 아무것도 보내지 않는다. 합계가 0이어도 [출고]는 disabled가 아니다: 첫 수량 칸으로 포커스가 가고 「출고할 수량을 1개 이상 입력하세요」가
// 보인다(서버로 보내지 않는다). 입력한 합계는 서버가 확인하기 전의 값이라 요약 상자 안에서만 쓴다.
// 서버가 먼저 출고한 사람이 있다고 알리면(409 SHIP_QUANTITY_EXCEEDS_REMAINING나 같은 주문이 아직 출고할 수 있는 상태의 ORDER_STATE_CONFLICT) 대화상자는 열어 둔 채
// 주문을 다시 읽고(입력값은 그대로, 넘는 칸은 오류) 맨 위에 warning 알림을 보인다.
// 버튼을 누른 뒤의 일(쓰기의 응답, 상태 충돌, 결과 미확정, 오류)은 여기가 아니라 페이지가 그린다. 대화상자는 닫히고 알림은
// 페이지에 뜬다(SB-09-2, 9-4: 「S08에서 났으면 대화상자를 닫고 ERP-S07에 보인다」).
// 요청이 날아가는 동안은 닫을 수 없다: [취소]는 aria-disabled이고 Esc와 닫기 버튼은 아무것도 하지 않는다.
//
// 표(ShipLines)는 주문 하나의 수량을 읽기 전용으로 그리는 순수 표시 컴포넌트다. 일괄 출고 대화상자(전량 출고, 6-C)가 주문마다 같은 표를 그린다.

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

// 서버가 먼저 출고한 사람이 있다고 알렸다(페이지가 쥔다). token이 바뀔 때마다 대화상자는 주문을 다시 읽고 알림을 보인다.
export type ShipConflictNotice = { token: number; requestId?: string; code?: string; status?: number };

export type ShipDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 페이지가 보이는 주문 번호. 최신 읽기가 돌아올 때까지 품목 수는 페이지의 것이다.
  orderNo: string;
  lineCount: number;
  // 주문을 다시 읽는다. 뒤의 페이지가 같은 주문을 보이도록 페이지 자신의 읽기를 넘긴다.
  read: () => Promise<QueryObserverResult<Order>>;
  // 상품 id별 판매 가능 수량(참고). 읽기 전이거나 읽지 못한 상품은 없다.
  available: Readonly<Record<string, number | undefined>>;
  // 쓰기가 날아가는 중이다: 대화상자를 닫을 수 없고 버튼은 기록 중이다.
  sending: boolean;
  // 다른 쓰기가 이 쓰기를 막고 있다(결과 미확정, 다른 탭): 버튼이 disabled다. 막힘이 풀리면 대화상자가 주문을 다시 읽고,
  // 그 읽기가 돌아온 뒤에야 버튼이 켜진다.
  blocked: boolean;
  // [출고]. 이 대화상자가 마지막에 읽은 주문과 요청 본문(version, 수량이 잔량 전부가 아니면 lines)을 넘기고, 페이지가 그대로 보낸다.
  onConfirm: (order: Order, body: ReturnType<typeof shipRequestBody>) => void;
  // 최신 읽기가 주문이 더는 출고할 수 있는 상태가 아니라고 한다: 페이지가 이 대화상자를 닫고 상태를 알린다.
  onStale: (order: Order) => void;
  // 최신 읽기가 주문이나 그 권한이 사라졌다고 한다(404, 403): 페이지가 접근 상태를 그린다.
  onLost: (status: 403 | 404) => void;
  // 다른 사람이 먼저 출고했다는 서버의 답(409). 있으면 대화상자는 열린 채 다시 읽고 알림을 보인다.
  conflict?: ShipConflictNotice | null;
  // 대화상자가 닫힌 뒤 포커스가 갈 곳(페이지가 안다: 버튼, 제목, 알림).
  onCloseAutoFocus: (event: Event) => void;
};

function rowsOf(order: Order): ShipRow[] {
  return order.lines.map((line) => ({
    id: line.id,
    sku: line.product.sku,
    name: line.product.name,
    quantity: line.quantity,
    shipped: line.shippedQuantity,
  }));
}

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="mt-1 flex items-start justify-end gap-1 text-right text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

// 「남은 수량이 줄었습니다」: 다시 읽은 잔량이 입력 전보다 줄어든 품목 중 첫 품목을 말한다(SB-ERP-S08-1440-errors 4번).
function shrinkSentence(before: readonly ShipRow[], after: readonly ShipRow[], narrow: boolean): string {
  const shrunk = after.flatMap((row) => {
    const earlier = before.find((candidate) => candidate.id === row.id);
    const gone = earlier ? remainingOf(earlier) - remainingOf(row) : 0;
    return gone > 0 ? [{ sku: row.sku, gone }] : [];
  });
  const lead = shrunk[0]
    ? `다른 사람이 방금 ${shrunk[0].sku} ${formatCount(shrunk[0].gone)}개${shrunk.length > 1 ? ` 외 ${shrunk.length - 1}품목` : ""}를 출고했습니다.`
    : "다른 곳에서 이 주문이 먼저 출고됐습니다.";
  return `${lead} 현재 잔량으로 다시 읽었습니다.${narrow ? "" : " 수량을 확인하고 다시 출고하세요."}`;
}

export function ShipDialog({
  open,
  onOpenChange,
  orderNo,
  lineCount,
  read,
  available,
  sending,
  blocked,
  onConfirm,
  onStale,
  onLost,
  conflict = null,
  onCloseAutoFocus,
}: ShipDialogProps) {
  const narrow = useNarrow();
  const [state, setState] = useState<ReadState>({ phase: "reading" });
  const [values, setValues] = useState<Record<string, string>>({});
  // [출고]를 누른 적이 있다: 그 뒤에는 칸 아래 오류가 입력을 따라간다.
  const [submitted, setSubmitted] = useState(false);
  const [notice, setNotice] = useState<{ sentence: string; requestId?: string; code?: string; status?: number } | null>(null);
  const validation = useValidationFeedback();
  const idPrefix = useId();
  const turn = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  // 성공한 재시도는 포커스를 제목에 둔다(open-items 70). 첫 읽기는 대화상자가 연 자리에 포커스를 그대로 둔다.
  const focusTitleNext = useRef(false);
  const latest = useRef({ read, onStale, onLost });
  latest.current = { read, onStale, onLost };
  const shown = useRef<Order | null>(null);
  const conflictToken = useRef<number | null>(conflict?.token ?? null);

  const load = useCallback(async (retry: boolean, keep?: ShipConflictNotice) => {
    const mine = ++turn.current;
    if (retry || keep) setState((previous) => (previous.phase === "failed" ? { ...previous, retrying: true } : previous));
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
      if (fresh.status !== "CONFIRMED" && fresh.status !== "PARTIALLY_SHIPPED") {
        latest.current.onStale(fresh);
        return;
      }
      focusTitleNext.current = retry;
      const rows = rowsOf(fresh);
      if (keep) {
        // 입력값은 그대로 두고(새 품목만 잔량 전부로) 넘는 칸은 오류로 보인다.
        const earlier = shown.current ? rowsOf(shown.current) : [];
        setValues((previous) => ({ ...initialShipValues(rows), ...previous }));
        setSubmitted(true);
        setNotice({ sentence: shrinkSentence(earlier, rows, false), requestId: keep.requestId, code: keep.code, status: keep.status });
      } else {
        setValues(initialShipValues(rows));
        setSubmitted(false);
        setNotice(null);
        validation.clear();
      }
      shown.current = fresh;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // 서버가 먼저 출고한 사람이 있다고 알렸다: 대화상자는 그대로 두고 주문만 다시 읽는다.
  useEffect(() => {
    if (!conflict || conflict.token === conflictToken.current) return;
    conflictToken.current = conflict.token;
    if (open) void load(false, conflict);
  }, [conflict, open, load]);

  useEffect(() => {
    if (!focusTitleNext.current || (state.phase !== "ready" && state.phase !== "empty")) return;
    focusTitleNext.current = false;
    title.current?.focus();
  }, [state]);

  const order = state.phase === "ready" || state.phase === "empty" ? state.order : null;
  const rows = order ? rowsOf(order) : [];
  const plan = planShipment(rows, values);
  const ready = state.phase === "ready" ? state.order : null;
  const count = order ? order.lines.length : lineCount;
  const remainingNow = remainingTotal(rows);
  const alreadyShipped = rows.some((row) => row.shipped > 0);
  const busy = sending;
  const showErrors = submitted && plan.empty;

  function inputId(rowId: string) {
    return `${idPrefix}-ship-qty-${rowId}`;
  }

  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  function type(rowId: string, text: string) {
    setValues((previous) => ({ ...previous, [rowId]: cleanShipInput(text) }));
  }

  function confirm() {
    if (!ready || busy || blocked) return;
    setSubmitted(true);
    const current = planShipment(rows, values);
    const failed = Object.keys(current.errors);
    if (failed.length > 0) {
      // 잔량을 넘는 칸: 포커스는 누른 버튼에 남고 알림이 assertive로 읽는다(#56).
      validation.fail(`출고 수량을 확인하세요 (${failed.length}곳)`, [], failed.length);
      return;
    }
    if (current.total === 0) {
      // 합계 0: 서버로 보내지 않고 첫 수량 칸으로 포커스를 옮긴다.
      validation.fail(shipMessages.needOne, [], 1);
      const first = rows.find((row) => remainingOf(row) > 0);
      if (first) {
        document.getElementById(inputId(first.id))?.focus();
        shakeFields([inputId(first.id)]);
      }
      return;
    }
    validation.clear();
    onConfirm(ready, shipRequestBody(ready.version, rows, current.quantities));
  }

  const subtitle = <Subtitle orderNo={orderNo} count={count} remaining={alreadyShipped ? remainingNow : null} />;

  const summary = ready ? (
    <>
      {showErrors && (
        <p id={`${idPrefix}-ship-need-one`} className="flex items-start gap-1 text-caption text-danger-text" data-slot="ship-need-one">
          <span className="flex h-4.5 items-center">
            <Icon icon={CircleAlert} />
          </span>
          {shipMessages.needOne}
        </p>
      )}
      <p
        data-slot="ship-summary"
        className="m-0 rounded-md border border-panel bg-surface-2 px-3 py-2 text-body text-default"
      >
        <span className="text-strong">{`출고 합계 ${formatCount(plan.total)}개`}</span>
        {plan.rest > 0 ? ` · 나머지 ${formatCount(plan.rest)}개는 예약이 유지됩니다.` : " · 남은 수량이 없어 이 주문은 출고 완료가 됩니다."}
      </p>
    </>
  ) : null;

  const body = (
    <>
      {notice && (
        <InlineAlert
          tone="warning"
          data-slot="ship-quantity-conflict"
          title="남은 수량이 줄었습니다"
          meta={<RequestMeta requestId={notice.requestId} code={notice.code} status={notice.status} />}
        >
          {notice.sentence}
        </InlineAlert>
      )}
      {state.phase === "reading" && <ShipReading />}
      {state.phase === "failed" && <ShipReadFailed error={state.error} retrying={state.retrying} onRetry={() => void load(true)} />}
      {state.phase === "empty" && (
        <p data-slot="ship-empty" className="px-2 py-3 text-muted">
          출고할 품목이 없어 기록할 수 없습니다. 닫고 주문을 다시 확인하세요.
        </p>
      )}
      {state.phase === "ready" && (
        <>
          <p className="m-0 shrink-0">출고할 수량을 입력하세요. 출고한 수량만큼 실재고와 예약이 함께 줄어듭니다.</p>
          <ShipQuantityTable
            rows={rows}
            products={Object.fromEntries(state.order.lines.map((line) => [line.id, line.product.id]))}
            available={available}
            values={values}
            errors={submitted ? plan.errors : {}}
            readOnly={busy}
            narrow={narrow}
            inputId={inputId}
            onType={type}
          />
          {summary}
        </>
      )}
      <ValidationLive announcement={validation.announcement} />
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
      loadingLabel="출고 중"
      disabled={!ready || blocked}
      className={narrow ? "min-w-0 flex-1" : "min-w-32"}
    >
      출고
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
          aria-busy={busy || undefined}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <header className="flex shrink-0 items-start gap-2 border-b border-panel py-3 pr-2 pl-4">
            <div className="min-w-0 flex-1">
              <SheetTitle ref={title}>주문 출고</SheetTitle>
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
        aria-busy={busy || undefined}
        className="max-h-[calc(100dvh-4rem)] max-w-140 overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle ref={title}>주문 출고</DialogTitle>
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

// 「출고 수량」 표(SB-ERP-S08-1440 2번). 768px 이상은 SKU · 상품 / 잔량 / 판매 가능(참고) / 출고 수량, 그보다 좁으면 품목 카드(SKU, 상품, 「잔량 n · 판매 가능 n」, 칸 44px)다.
// 판매 가능은 참고 값(text-muted)이다: 출고는 판매 가능을 바꾸지 않는다. 잔량이 0인 품목은 칸 대신 「출고 끝」이다(표에서 빼지 않는다).
function ShipQuantityTable({
  rows,
  products,
  available,
  values,
  errors,
  readOnly,
  narrow,
  inputId,
  onType,
}: {
  rows: readonly ShipRow[];
  products: Readonly<Record<string, string>>;
  available: Readonly<Record<string, number | undefined>>;
  values: Record<string, string>;
  errors: Record<string, string>;
  readOnly: boolean;
  narrow: boolean;
  inputId: (rowId: string) => string;
  onType: (rowId: string, text: string) => void;
}) {
  const sellable = (row: ShipRow) => {
    const value = available[products[row.id]];
    return value === undefined ? "-" : formatCount(value);
  };
  // 칸과 칸 아래 오류. 시트(390px)는 오류를 카드 전체 폭에 따로 그리므로 칸 안에는 그리지 않는다(inlineError false).
  const field = (row: ShipRow, inlineError = true, className?: string) => {
    const error = errors[row.id];
    return remainingOf(row) === 0 ? (
      <span className="text-muted">출고 끝</span>
    ) : (
      <div className={cn("flex min-w-0 flex-col items-end", className)}>
        <div data-shake className="relative flex w-full items-center">
          <Input
            id={inputId(row.id)}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            aria-label={`${row.sku} 출고 수량`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${inputId(row.id)}-error` : undefined}
            readOnly={readOnly}
            value={values[row.id] ?? ""}
            onChange={(event) => onType(row.id, event.target.value)}
            onKeyDown={(event) => {
              // 수량 칸의 Enter는 제출이 아니다(제출은 [출고]를 눌러서만, DR Pass 6).
              if (event.key === "Enter") event.preventDefault();
            }}
            className="num pr-8"
          />
          <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
            개
          </span>
        </div>
        {error && inlineError && <FieldError id={`${inputId(row.id)}-error`}>{error}</FieldError>}
      </div>
    );
  };

  if (narrow) {
    return (
      <ul aria-label="출고 품목" data-slot="ship-quantity-list" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
        {rows.map((row) => (
          <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-start gap-x-3 gap-y-1 px-3 py-3">
            <span className="grid min-w-0 gap-1">
              <span className="font-mono text-mono text-default">{row.sku}</span>
              <span className="text-caption text-muted">{row.name}</span>
              <span className="text-caption text-muted">
                {`잔량 ${formatCount(remainingOf(row))} · 판매 가능 ${sellable(row)}`}
              </span>
            </span>
            <span className="flex min-h-11 items-center justify-end [&_input]:h-11">{field(row, false)}</span>
            {errors[row.id] && (
              <div className="col-span-full">
                <FieldError id={`${inputId(row.id)}-error`}>{errors[row.id]}</FieldError>
              </div>
            )}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Table label="출고 품목" className="min-h-0 min-w-0 flex-1 [&_td]:align-top">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>SKU · 상품</TableHead>
          <TableHead className="num">잔량</TableHead>
          <TableHead className="num">판매 가능(참고)</TableHead>
          <TableHead className="num w-36">출고 수량</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="hover:bg-transparent">
            <TableCell className="h-14 max-w-0 min-w-40 whitespace-normal">
              <span className="block font-mono text-mono text-default">{row.sku}</span>
              <span className="block truncate text-caption text-muted" title={row.name}>
                {row.name}
              </span>
            </TableCell>
            <TableCell className="num h-14">
              <Quantity value={remainingOf(row)} tone="strong" className="font-medium" />
            </TableCell>
            <TableCell className="num h-14 text-muted">{sellable(row)}</TableCell>
            <TableCell className="num h-14 w-36 whitespace-normal">{field(row)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Subtitle({ orderNo, count, remaining }: { orderNo: string; count: number; remaining: number | null }): ReactNode {
  return (
    <>
      <span className="font-mono text-mono">{orderNo}</span>
      {remaining !== null ? ` · 남은 수량 ${formatCount(remaining)}개` : ` · 품목 ${formatCount(count)}개`}
    </>
  );
}
