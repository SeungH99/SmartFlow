"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { useShell } from "@/components/app-shell/shell-context";
import { Checkbox } from "@/components/ui/checkbox";
import { InlineAlert } from "@/components/ui/alert";
import { StatusBadge, isStatus } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { RequestMeta, KeyConflictAlert, NotSentAlert, RejectedAlert, StorageBusyAlert } from "@/components/write-alerts";
import { formatCount } from "@/lib/format";
import type { OrderDetail, OrderSummary } from "@/lib/erp";
import { parseShipBatch } from "@/lib/erp";
import { topicParticle } from "@/lib/korean";
import { batchShipBody, batchShipLimit, batchShipLimitMessage, ordersListHref, selectionTotals } from "@/lib/orders";
import { queryKey, useQueryScope } from "@/lib/query";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { BatchShipDialog } from "./batch-ship-dialog";
import { orderHistoryKey } from "./order-history";
import { PendingOrderAlert } from "./pending-order-alert";
import { SelectionBar } from "./selection-bar";

// ERP-S05 일괄 출고(T6, SB-ERP-S05-1440-batch-ship, DESIGN 일괄 출고 선택·일괄 출고 확인, Decisions 126·131).
// 선택 열, 선택 바, 확인 대화상자와 쓰기(`POST orders/ship-batch/`)를 한곳에 모은 훅이다. 화면(OrdersScreen)이 목록을 쥐고, 이 훅은
// 고른 주문과 한 쓰기의 결과를 쥔다. 쓰기는 대화상자의 버튼이 보내지만 훅이 쥐므로, 대화상자를 닫아도 결과와 미확정 상태가
// 화면에 남고 새로고침 뒤에도 남는다(ERP-S08과 같다).
//
// 선택: 한 번에 20건까지. 21건째는 막고 안내를 토스트로 보인다. 필터와 페이지와 검색을 바꾸면 지운다(화면이 dismiss를 부른다).
// 목록을 다시 읽어 행이 사라지거나 확정이 아니게 되면 그 주문의 선택도 지운다.
// 결과(포커스는 DESIGN 일괄 출고 확인):
//   성공   대화상자를 닫고 선택을 지운다. 목록을 다시 읽고 success 알림을 보이며 포커스는 h1이다.
//   409    ORDER_STATE_CONFLICT: 아무것도 바뀌지 않았다. 목록을 다시 읽고 아직 확정인 주문은 선택을 유지한다. warning 알림이 포커스를 받는다.
//   그 밖  서버 바쁨, 보내지 못함, 키 충돌, CSRF, 예상 밖 4xx, 결과 미확정은 ERP-S08과 같은 알림이다. 403과 404는 접근 상태가 화면을 대체한다.

export type BatchShipOptions = {
  // 768px 이상, 확정 필터, ADMIN·WAREHOUSE(Decisions 126). 아니면 선택은 없고 지워진다.
  enabled: boolean;
  // 목록의 지금 행. 목록이 없으면(읽는 중, 실패) 선택은 그대로 둔다.
  rows: readonly OrderSummary[] | undefined;
  // 목록을 다시 읽는다. 읽은 행을 돌려주고 읽지 못하면 null이다.
  reread: () => Promise<readonly OrderSummary[] | null>;
};

type ConflictItem = { id: string; orderNo: string; status: string; version: number };
type ConflictView = {
  items: ConflictItem[];
  // 목록을 다시 읽었는지. 남은 선택 수는 알림이 지금의 선택에서 센다.
  reread: boolean;
  requestId?: string;
  code?: string;
  status?: number;
};
type SuccessView = { count: number; lines?: number };

const label = "출고";

export function useBatchShip({ enabled, rows, reread }: BatchShipOptions) {
  const { organization } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const client = useQueryClient();
  const toast = useToast();
  const ship = useWrite({ action: "ship-batch" });
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [conflict, setConflict] = useState<ConflictView | null>(null);
  const [success, setSuccess] = useState<SuccessView | null>(null);
  // 대화상자의 읽기가 403이나 404라 접근이 사라졌다.
  const [accessLost, setAccessLost] = useState<403 | 404 | null>(null);

  const openRef = useRef(false);
  openRef.current = open;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const rereadRef = useRef(reread);
  rereadRef.current = reread;
  const button = useRef<HTMLButtonElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  // 대화상자가 닫힌 뒤 포커스가 갈 곳: 버튼([취소], Esc), 제목(성공), 결과가 올린 알림.
  const closeTarget = useRef<"button" | "title" | "alert">("button");
  // 마지막 [n건 출고 기록]이 보낸 것. 성공 알림의 품목 수, 409의 주문 번호, CSRF 실패 뒤 [다시 제출]이 쓴다.
  const lastBatch = useRef<{ names: Map<string, string>; lines: number; body: ReturnType<typeof batchShipBody> } | null>(null);

  const selectedSet = new Set(selected);
  const selectedRows = (rows ?? []).filter((row) => selectedSet.has(row.id));
  const totals = selectionTotals(selectedRows);

  // 기능이 꺼지면(필터를 바꿈, 768px 미만) 선택을 지우고 열린 대화상자도 닫는다. 다시 켜질 때 고른 주문 없이 열려 있지 않게 한다.
  useEffect(() => {
    if (enabled) return;
    if (selected.length > 0) setSelected([]);
    if (open) {
      closeTarget.current = "button";
      setOpen(false);
    }
    openRef.current = false;
  }, [enabled, selected.length, open]);
  // 고른 주문이 모두 사라졌는데 열려 있으면(목록을 다시 읽음, 선택 해제) 닫는다. 주문 없는 대화상자는 없다.
  useEffect(() => {
    if (open && selected.length === 0) {
      closeTarget.current = "button";
      setOpen(false);
    }
  }, [open, selected.length]);

  // 목록을 다시 읽은 결과에서 사라졌거나 확정이 아닌 주문은 선택에서 뺀다.
  useEffect(() => {
    if (!rows) return;
    const byId = new Map(rows.map((row) => [row.id, row]));
    setSelected((previous) => {
      const kept = previous.filter((id) => byId.get(id)?.status === "CONFIRMED");
      return kept.length === previous.length ? previous : kept;
    });
  }, [rows]);

  // ---- 선택 -----------------------------------------------------------------------------------------------------
  const selectable = (rows ?? []).filter((row) => row.status === "CONFIRMED");
  const allSelected = selectable.length > 0 && selectable.every((row) => selectedSet.has(row.id));
  const someSelected = selected.length > 0 && !allSelected;

  function toggle(id: string) {
    if (selectedSet.has(id)) {
      setSelected(selected.filter((other) => other !== id));
    } else if (selected.length >= batchShipLimit) {
      toast(batchShipLimitMessage);
    } else {
      setSelected([...selected, id]);
    }
  }

  // 머리 체크박스: 이 페이지의 확정 주문을 고른다. 20건을 넘으면 앞의 20건까지만 고르고 안내를 보인다. 고를 수 있는 만큼을 이미
  // 골랐으면 모두 지운다.
  function toggleAll() {
    const target = selectable.slice(0, batchShipLimit).map((row) => row.id);
    if (target.length > 0 && target.every((id) => selectedSet.has(id))) {
      setSelected([]);
      return;
    }
    setSelected(target);
    if (selectable.length > batchShipLimit) toast(batchShipLimitMessage);
  }

  // 화면이 목록을 바꿀 때(필터, 검색, 페이지) 부른다: 선택과 지난 결과를 지운다. 결과를 모르는 요청의 알림은 남는다.
  function dismiss() {
    setSelected([]);
    setConflict(null);
    setSuccess(null);
    ship.reset();
  }

  // ---- 쓰기 -----------------------------------------------------------------------------------------------------
  const state = ship.state;
  const kind = state.outcome?.classification.kind;
  const checking = state.status === "sending" && state.phase === "recheck";
  const sending = state.status === "sending" && !checking;
  const unconfirmed = state.status === "unconfirmed" || checking;
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const pending = state.pending ?? lastPending.current;
  // 결과를 모르는 요청(또는 다른 탭의 작업)은 일괄 출고를 막는다. 요청이 날아가는 중이면 버튼이 기록 중으로 막힌다.
  const held = ship.locked && !sending;
  const denied: 403 | 404 | null = accessLost ?? (kind === "access-denied" ? ((state.outcome?.problem?.status === 404 ? 404 : 403) as 403 | 404) : null);

  function focusTitle() {
    document.getElementById("page-title")?.focus();
  }

  // 성공이 아닌 결과: 대화상자가 아직 열려 있으면 대화상자가 포커스를 쥐고 있으므로 닫힌 뒤 afterClose가 옮긴다.
  useEffect(() => {
    if (!state.outcome || openRef.current) return;
    const code = state.outcome.problem?.code;
    if (state.outcome.classification.kind === "success" || code === "ORDER_STATE_CONFLICT") return;
    (alertRef.current ?? results.current?.querySelector<HTMLElement>("[role=alert]"))?.focus();
  }, [state.outcome]);
  useEffect(() => {
    if (conflict && !openRef.current) alertRef.current?.focus();
  }, [conflict]);
  // 결과를 모르는 요청(페이지를 열 때 브라우저 저장소에서 찾은 것 포함)은 대화상자 아래가 아니라 화면에 보인다.
  useEffect(() => {
    if (open && state.status === "unconfirmed") {
      closeTarget.current = "alert";
      setOpen(false);
    }
  }, [open, state.status]);

  function nameOf(id: string): string {
    return lastBatch.current?.names.get(id) ?? rowsRef.current?.find((row) => row.id === id)?.orderNo ?? id;
  }

  // 맞지 않은 주문을 알린다. 목록을 다시 읽어 아직 확정인 주문은 선택을 유지한다(Decisions 126).
  async function explainConflict(items: { id: string; status: string; version: number }[], meta: { requestId?: string; code?: string; status?: number }) {
    const named = items.map((item) => ({ ...item, orderNo: nameOf(item.id) }));
    const fresh = await rereadRef.current();
    // 확정이 아니게 된 주문만 선택에서 뺀다. 버전만 어긋난 확정 주문은 그대로 선택이다(Decisions 126).
    const dropped = new Set(items.filter((item) => item.status !== "CONFIRMED").map((item) => item.id));
    const kept = selectedRef.current.filter((id) => !dropped.has(id) && (fresh === null || fresh.some((row) => row.id === id && row.status === "CONFIRMED")));
    setSelected(kept);
    setSuccess(null);
    setConflict({ items: named, reread: fresh !== null, ...meta });
  }

  async function afterShip(result: WriteOutcome | null) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      const shipped = parseShipBatch(result.data);
      const batch = lastBatch.current;
      const ids = shipped?.map((order) => order.id) ?? [...(batch?.names.keys() ?? selectedRef.current)];
      setConflict(null);
      setSelected([]);
      setSuccess({ count: shipped?.length ?? ids.length, lines: batch?.lines });
      // 출고한 주문과 그 이력, 재고는 서버 값으로 다시 읽는다(한 건 출고와 같다).
      for (const id of ids) {
        void client.invalidateQueries({ queryKey: queryKey(scope, "order", id) });
        void client.invalidateQueries({ queryKey: orderHistoryKey(scope, id) });
      }
      void client.invalidateQueries({ queryKey: queryKey(scope, "stock-balances") });
      void client.invalidateQueries({ queryKey: queryKey(scope, "stock-balances-total") });
      void rereadRef.current();
      closeTarget.current = "title";
      if (openRef.current) setOpen(false);
      else focusTitle();
      return;
    }
    // 대화상자를 먼저 닫는다. 목록을 읽는 동안 포커스를 쥐고 있지 않게 하고, 알림이 뜨면 포커스가 거기로 간다.
    closeTarget.current = "alert";
    setOpen(false);
    if (resultKind === "business-conflict" && result.problem?.code === "ORDER_STATE_CONFLICT") {
      const found = result.problem.conflicts ?? [];
      await explainConflict(
        found.map((item) => ({ id: item.id, status: item.currentStatus, version: item.currentVersion })),
        { requestId: result.requestId, code: result.problem.code, status: result.problem.status },
      );
    }
  }

  async function confirm(fresh: OrderDetail[]) {
    const body = batchShipBody(fresh.map((order) => ({ id: order.id, version: order.version })));
    lastBatch.current = {
      names: new Map(fresh.map((order) => [order.id, order.orderNo])),
      lines: fresh.reduce((sum, order) => sum + order.lines.length, 0),
      body,
    };
    setConflict(null);
    setSuccess(null);
    await afterShip(await ship.submit(body));
  }

  async function resubmit() {
    if (lastBatch.current) await afterShip(await ship.submit(lastBatch.current.body));
  }

  function openDialog() {
    if (ship.locked || selectedRows.length === 0) return;
    // 새 시도다. 지난 시도의 결과(서버 바쁨, 연결 끊김)와 알림은 그 뒤에 남겨 두지 않는다.
    ship.reset();
    setConflict(null);
    setSuccess(null);
    closeTarget.current = "button";
    setOpen(true);
  }

  // 대화상자의 읽기가 CONFIRMED가 아닌 주문을 찾았다. 아무것도 보내지 않았고 그 주문을 알린다.
  async function stale(fresh: OrderDetail[]) {
    lastBatch.current = {
      names: new Map(fresh.map((order) => [order.id, order.orderNo])),
      lines: 0,
      body: batchShipBody([]),
    };
    closeTarget.current = "alert";
    setOpen(false);
    await explainConflict(
      fresh.filter((order) => order.status !== "CONFIRMED").map((order) => ({ id: order.id, status: order.status, version: order.version })),
      {},
    );
  }

  // 대화상자가 닫혔다. 포커스는 화면이 정한 곳으로 간다(Radix는 버튼으로 되돌린다).
  function afterClose(event: Event) {
    event.preventDefault();
    const which = closeTarget.current;
    closeTarget.current = "button";
    const target =
      which === "alert"
        ? (alertRef.current ?? results.current?.querySelector<HTMLElement>("[role=alert]"))
        : which === "button" && button.current?.isConnected
          ? button.current
          : null;
    (target ?? document.getElementById("page-title"))?.focus();
  }

  // ---- 그리는 것 ---------------------------------------------------------------------------------------------------
  const head: ReactNode = (
    <Checkbox
      aria-label="이 페이지의 확정 주문 모두 선택"
      checked={allSelected}
      indeterminate={someSelected}
      disabled={sending}
      onChange={toggleAll}
    />
  );
  const cell = (order: OrderSummary): ReactNode => (
    <Checkbox aria-label={`${order.orderNo} 선택`} checked={selectedSet.has(order.id)} disabled={sending} onChange={() => toggle(order.id)} />
  );

  const bar: ReactNode =
    enabled && selectedRows.length > 0 ? (
      <SelectionBar
        count={totals.count}
        lines={totals.lines}
        quantity={totals.quantity}
        onClear={() => setSelected([])}
        onShip={openDialog}
        shipRef={button}
        busy={sending}
        held={held}
      />
    ) : null;

  const keyHref = ordersListHref(orgId);
  const alerts: ReactNode = (
    <div ref={results} data-slot="batch-ship-results" className="contents">
      {success && <BatchSuccessAlert count={success.count} lines={success.lines} />}
      {conflict && <BatchConflictAlert ref={alertRef} conflict={conflict} remaining={selected.length} />}
      {state.status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void resubmit()} loading={false} />}
      {state.status === "settled" && kind === "storage-busy" && (
        <StorageBusyAlert alertRef={alertRef} label={label} requestId={state.outcome?.requestId} order />
      )}
      {state.status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} order />}
      {state.status === "settled" &&
        (kind === "rejected" || (kind === "business-conflict" && state.outcome?.problem?.code !== "ORDER_STATE_CONFLICT")) && (
          <RejectedAlert
            alertRef={alertRef}
            detail={state.outcome?.problem?.detail}
            requestId={state.outcome?.requestId}
            code={state.outcome?.problem?.code}
            status={state.outcome?.problem?.status}
          />
        )}
      {(state.status === "settled" || state.status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label={label}
          verb="기록"
          href={keyHref}
          requestId={state.outcome?.requestId}
          code={state.outcome?.problem?.code}
          status={state.outcome?.problem?.status}
        />
      )}
      {unconfirmed && kind !== "key-conflict" && pending && (
        <PendingOrderAlert
          alertRef={alertRef}
          label={label}
          sentAt={pending.sentAt}
          requestId={pending.requestId}
          canRecheck={pending.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={() => void ship.recheck().then(afterShip)}
          lead="서버 응답이 끊겨 출고가 기록됐는지 모릅니다."
          trail={ship.persisted ? "새로고침해도 이 알림은 남습니다." : undefined}
          locked={{
            open: "결과를 확인할 때까지 일괄 출고를 다시 보낼 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.",
            used: "결과 확인은 한 번 썼고, 일괄 출고는 계속 보낼 수 없습니다. 요청 ID를 관리자에게 알려 주세요.",
          }}
        />
      )}
    </div>
  );

  const dialog: ReactNode = (
    <BatchShipDialog
      open={open && selectedRows.length > 0}
      onOpenChange={(next) => {
        if (next) openDialog();
        else {
          closeTarget.current = "button";
          setOpen(false);
        }
      }}
      ids={selectedRows.map((row) => row.id)}
      summary={{ lines: totals.lines, quantity: totals.quantity }}
      sending={sending}
      blocked={held}
      onConfirm={(fresh) => void confirm(fresh)}
      onStale={(fresh) => void stale(fresh)}
      onLost={(status) => {
        setAccessLost(status);
        setOpen(false);
      }}
      onCloseAutoFocus={afterClose}
    />
  );

  // 일괄 출고를 막은 접근 상태(403, 404)는 화면 본문을 대체한다(ERP-S08과 같다).
  const accessState: ReactNode =
    denied === null ? null : (
      <AccessState
        kind={denied === 403 ? "forbidden" : "not-found"}
        href={ordersListHref(orgId)}
        linkLabel="주문 목록으로 돌아가기"
        message={denied === 403 ? "전체 출고는 관리자와 창고 담당만 할 수 있습니다." : undefined}
      />
    );

  return {
    selected: selectedSet,
    head,
    cell,
    bar,
    alerts,
    dialog,
    accessState,
    // 목록이 비었을 때 성공 직후인지(화면이 「출고할 확정 주문이 없습니다」를 보인다).
    succeeded: success !== null,
    dismiss,
  };
}

// 성공: 「주문 n건의 전체 출고를 기록했습니다」(DESIGN 일괄 출고 확인). 본문은 시안의 두 문장이다. 품목 수는 이 화면이 보낸 요청일 때만 안다.
function BatchSuccessAlert({ count, lines }: SuccessView) {
  return (
    <InlineAlert tone="success" tabIndex={-1} data-slot="batch-ship-success-alert" title={`주문 ${formatCount(count)}건의 전체 출고를 기록했습니다`}>
      {lines !== undefined && `품목 ${formatCount(lines)}개의 실재고와 예약을 차감했습니다. `}
      출고한 주문은 출고 완료 필터에서 볼 수 있습니다.
    </InlineAlert>
  );
}

// 409 ORDER_STATE_CONFLICT(SB-ERP-S05-1440-batch-ship 5번, DESIGN 일괄 출고 확인): 「출고하지 못했습니다」. 맞지 않은 주문을 적고 아무 주문도
// 출고하지 않았음을 밝힌다. 한 주문이 이미 출고 완료이면 시안의 문장이고, 그 밖에는 주문마다 현재 상태와 버전을 보인다.
function BatchConflictAlert({ conflict, remaining, ref }: { conflict: ConflictView; remaining: number; ref?: React.Ref<HTMLDivElement> }) {
  const [first] = conflict.items;
  const single = conflict.items.length === 1 && first?.status === "SHIPPED";
  return (
    <InlineAlert
      ref={ref}
      tone="warning"
      data-slot="batch-conflict-alert"
      title="출고하지 못했습니다"
      meta={<RequestMeta requestId={conflict.requestId} code={conflict.code} status={conflict.status} />}
    >
      {single ? (
        <p>
          <span className="font-mono text-mono">{first.orderNo}</span>
          {`${topicParticle(first.orderNo)} 이미 출고 완료라 아무 주문도 출고하지 않았습니다. `}
          {remainingSentence(conflict.reread, remaining)}
        </p>
      ) : (
        <>
          <p>아무 주문도 출고하지 않았습니다. {remainingSentence(conflict.reread, remaining)}</p>
          <ul className="mt-1 grid gap-1">
            {conflict.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-2">
                <span className="font-mono text-mono">{item.orderNo}</span>
                <span>현재 상태</span>
                {isStatus(item.status) && <StatusBadge status={item.status} />}
                <span>{`· 버전 ${item.version}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </InlineAlert>
  );
}

// 남은 수는 지금 선택된 주문 수다: 알림이 뜬 뒤에 사람이 고르거나 풀면 따라간다.
function remainingSentence(reread: boolean, remaining: number): string {
  const lead = reread ? "목록을 다시 읽었고 " : "";
  if (remaining === 0) return reread ? "목록을 다시 읽었습니다." : "";
  return `${lead}남은 ${formatCount(remaining)}건은 선택된 채입니다.`;
}
