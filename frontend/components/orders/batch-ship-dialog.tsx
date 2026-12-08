"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Quantity } from "@/components/data/quantity";
import { useShell } from "@/components/app-shell/shell-context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import { parseOrderDetail, type OrderDetail } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { itemSummary, orderPath } from "@/lib/orders";
import { queryKey, readRetryDelayMs, ReadError, shouldRetryRead, unwrapRead, useQueryScope } from "@/lib/query";
import { cn } from "@/lib/utils";
import { ShipReadFailed, ShipReading, shipTableMinHeight } from "./ship-dialog";

// ERP-S05 일괄 출고 확인 (SB-ERP-S05-1440-batch-ship 3번, DESIGN Dialog 일괄 출고 확인, Decisions 126). 768px 이상에서만 열린다.
// 제목 「주문 n건 전체 출고」, 부제 「품목 n개 · 총 n개」, 안내 문장, 주문 번호 · 품목 · 총 수량 표, [취소] [n건 출고 기록].
//
// 열 때마다 고른 주문을 다시 읽어 상태와 버전을 확인한다(주문마다 GET orders/{id}/. 목록에는 버전이 없다). 조회 중과 조회 실패는
// ERP-S08과 같다(같은 본문을 쓴다). 읽기가 돌아올 때까지 확인 버튼은 막혀 있다.
//   reading  「최신 주문을 확인하는 중입니다…」, 확인 버튼 disabled, [취소]는 동작
//   failed   danger InlineAlert + [다시 시도]. 확인 버튼은 disabled로 남는다
//   ready    표와 [n건 출고 기록]. 확인 버튼은 이 읽기의 version을 보낸다
// 읽은 주문 중 CONFIRMED가 아닌 것이 있으면 아무것도 보내지 않고 페이지에 알린다(onStale). 404와 403은 접근 상태다(onLost).
// 버튼을 누른 뒤의 일(쓰기의 응답, 결과 미확정, 오류)은 여기가 아니라 페이지가 그린다. 요청이 날아가는 동안은 닫을 수 없다:
// [취소]는 aria-disabled이고 Esc는 아무것도 하지 않는다.

type ReadState =
  | { phase: "reading" }
  | { phase: "ready"; orders: OrderDetail[]; key: string }
  | { phase: "failed"; error: ReadError | null; retrying: boolean };

export type BatchShipDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // 고른 주문의 id(목록의 행 순서). 표도 이 순서다.
  ids: readonly string[];
  // 최신 읽기가 돌아올 때까지 부제는 목록의 값이다.
  summary: { lines: number; quantity: number };
  // 쓰기가 날아가는 중이다: 대화상자를 닫을 수 없고 버튼은 기록 중이다.
  sending: boolean;
  // 다른 쓰기가 이 쓰기를 막고 있다(결과 미확정, 다른 탭): 버튼이 disabled다. 막힘이 풀리면 주문을 다시 읽고 그 뒤에 켠다.
  blocked: boolean;
  // [n건 출고 기록]. 이 대화상자가 마지막에 읽은 주문을 넘기고, 페이지가 그 `version`을 보낸다.
  onConfirm: (orders: OrderDetail[]) => void;
  // 읽은 주문 중 CONFIRMED가 아닌 것이 있다: 페이지가 이 대화상자를 닫고 그 주문을 알린다. 아무것도 보내지 않았다.
  onStale: (orders: OrderDetail[]) => void;
  // 주문이나 그 권한이 사라졌다고 한다(404, 403): 페이지가 접근 상태를 그린다.
  onLost: (status: 403 | 404) => void;
  // 대화상자가 닫힌 뒤 포커스가 갈 곳(페이지가 안다: 버튼, 제목, 알림).
  onCloseAutoFocus: (event: Event) => void;
};

function totalsOf(orders: readonly OrderDetail[]): { lines: number; quantity: number } {
  let lines = 0;
  let quantity = 0;
  for (const order of orders) {
    lines += order.lines.length;
    for (const line of order.lines) quantity += line.quantity;
  }
  return { lines, quantity };
}

export function BatchShipDialog({
  open,
  onOpenChange,
  ids,
  summary,
  sending,
  blocked,
  onConfirm,
  onStale,
  onLost,
  onCloseAutoFocus,
}: BatchShipDialogProps) {
  const { organization } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const client = useQueryClient();
  const [state, setState] = useState<ReadState>({ phase: "reading" });
  const turn = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  // 성공한 재시도는 포커스를 제목에 둔다(open-items 70). 첫 읽기는 대화상자가 연 자리에 포커스를 그대로 둔다.
  const focusTitleNext = useRef(false);
  const idsKey = ids.join(",");
  const latest = useRef({ ids, scope, orgId, onStale, onLost });
  latest.current = { ids, scope, orgId, onStale, onLost };

  const load = useCallback(
    async (retry: boolean) => {
      const mine = ++turn.current;
      if (retry) setState((previous) => (previous.phase === "failed" ? { ...previous, retrying: true } : previous));
      else setState({ phase: "reading" });
      const { ids: wanted, scope: readScope, orgId: readOrg } = latest.current;
      if (wanted.length === 0) return;
      const readKey = wanted.join(",");
      // 주문마다 한 번씩 읽는다. 상세 화면(ERP-S07)이 쓰는 캐시 항목에 담아 뒤의 화면도 같은 주문을 본다.
      const results = await Promise.allSettled(
        wanted.map((id) =>
          client.fetchQuery({
            queryKey: queryKey(readScope, "order", id),
            queryFn: async ({ signal }) => unwrapRead(await apiFetch(orderPath(readOrg, id), { signal }), parseOrderDetail),
            staleTime: 0,
            retry: shouldRetryRead,
            retryDelay: readRetryDelayMs,
          }),
        ),
      );
      // 그 사이 닫혔거나 다시 열렸거나 다시 물었다: 이 응답은 사람이 기다리는 응답이 아니다.
      if (turn.current !== mine) return;
      const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
      if (failures.length === 0) {
        const fresh = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        // 방금 읽기가 돌려준 주문만 보이고 보낸다.
        if (fresh.some((order) => order.status !== "CONFIRMED")) {
          latest.current.onStale(fresh);
          return;
        }
        focusTitleNext.current = retry;
        setState({ phase: "ready", orders: fresh, key: readKey });
        return;
      }
      const errors = failures.map((reason) => (reason instanceof ReadError ? reason : null));
      const problems = errors.flatMap((error) => (error?.kind === "problem" && error.problem ? [error.problem] : []));
      if (problems.some((problem) => problem.status === 404 || problem.code === "NOT_FOUND")) {
        latest.current.onLost(404);
        return;
      }
      // CSRF_FAILED 말고 읽기의 403은 모두 권한이 없다는 뜻이다(ROLE_REQUIRED 외의 코드도).
      if (problems.some((problem) => problem.status === 403 && problem.code !== "CSRF_FAILED")) {
        latest.current.onLost(403);
        return;
      }
      setState({ phase: "failed", error: errors.find((error) => error !== null) ?? null, retrying: false });
    },
    [client],
  );

  useEffect(() => {
    if (open) void load(false);
    else turn.current += 1;
    // 열려 있는 동안 고른 주문이 바뀌면 다시 읽는다: 제목, 표, 버튼이 같은 주문을 가리키고 그 주문만 보낸다.
  }, [open, load, idsKey]);

  // 다른 탭이 쥔 락이 풀려 막힘이 사라졌다. 그 사이 주문이 바뀌었을 수 있으니 버튼을 켜기 전에 다시 읽는다.
  const wasBlocked = useRef(blocked);
  useEffect(() => {
    if (open && wasBlocked.current && !blocked) void load(false);
    wasBlocked.current = blocked;
  }, [blocked, open, load]);

  useEffect(() => {
    if (!focusTitleNext.current || state.phase !== "ready") return;
    focusTitleNext.current = false;
    title.current?.focus();
  }, [state]);

  // 읽은 주문이 지금 고른 주문과 같을 때만 확인할 수 있다(고른 주문이 바뀐 직후 다시 읽을 때까지는 읽는 중이다).
  const ready = state.phase === "ready" && state.key === idsKey && state.orders.length > 0 ? state.orders : null;
  const reading = state.phase === "reading" || (state.phase === "ready" && ready === null);
  const totals = ready ? totalsOf(ready) : summary;
  const count = ids.length;
  const busy = sending;

  function close() {
    if (busy) return;
    onOpenChange(false);
  }

  function confirm() {
    if (ready && ready.length > 0 && !busy && !blocked) onConfirm(ready);
  }

  const guard = (next: boolean) => {
    if (!next && busy) return;
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={guard}>
      <DialogContent
        data-slot="batch-ship-dialog"
        className="max-h-[calc(100dvh-4rem)] overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle ref={title}>{`주문 ${formatCount(count)}건 전체 출고`}</DialogTitle>
          <DialogDescription className="text-caption">{`품목 ${formatCount(totals.lines)}개 · 총 ${formatCount(totals.quantity)}개`}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col">
          {reading && <ShipReading />}
          {state.phase === "failed" && <ShipReadFailed error={state.error} retrying={state.retrying} onRetry={() => void load(true)} />}
          {ready && (
            <>
              <p className="shrink-0">아래 주문의 수량 전부를 출고로 기록합니다. 한 주문이라도 출고할 수 없으면 아무 주문도 바뀌지 않습니다.</p>
              <BatchShipLines orders={ready} />
            </>
          )}
        </DialogBody>
        <DialogFooter className="shrink-0">
          <Button onClick={close} aria-disabled={busy || undefined}>
            취소
          </Button>
          <Button variant="primary" onClick={confirm} loading={busy} loadingLabel="기록 중" disabled={!ready || ready.length === 0 || blocked} className="min-w-32">
            {`${formatCount(count)}건 출고 기록`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// 주문 번호(mono) · 품목(한 줄, 전체 글은 title) · 총 수량(strong, tabular). 수량은 확인용이라 여기서 바꾸는 것이 없다.
// 행 높이는 36px이고 화면이 낮으면 표 안에서 스크롤하며 머리는 고정한다(표가 남는 높이를 채운다).
export function BatchShipLines({ orders }: { orders: readonly OrderDetail[] }) {
  return (
    <Table label="출고할 주문" className={cn("min-w-0", shipTableMinHeight(orders.length))}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>주문 번호</TableHead>
          <TableHead>품목</TableHead>
          <TableHead className="num">총 수량</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {orders.map((order) => {
          const summary = itemSummary(order.lines[0]?.product.name ?? null, order.lines.length);
          return (
            <TableRow key={order.id} className="hover:bg-transparent">
              <TableCell className="h-9 font-mono text-mono text-default">{order.orderNo}</TableCell>
              <TableCell className="h-9 w-full max-w-0 truncate text-default" title={summary || undefined}>
                {summary}
              </TableCell>
              <TableCell className="num h-9">
                <Quantity value={order.lines.reduce((sum, line) => sum + line.quantity, 0)} tone="strong" className="font-medium" />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
