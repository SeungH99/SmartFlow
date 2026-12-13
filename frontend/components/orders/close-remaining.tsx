"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiFetch, type Problem } from "@/lib/api";
import type { OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { canCloseRemaining, closeRequestBody, orderPath } from "@/lib/orders";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { type StateConflictView } from "./cancel-dialog";
import { CloseRemainingDialog, releasingLines } from "./close-remaining-dialog";
import { WriteAlerts } from "./order-write-alerts";

// ERP-S07 잔량 취소(2.0 I-4, SB-ERP-S07-1440-close-remaining / -closed / -partial, -390-partial, 계획 6-D, E2-8). PARTIALLY_SHIPPED 주문에서 ADMIN과 WAREHOUSE가
// [잔량 취소](보조 버튼, danger 글자색)를 누르면 확인 대화상자(390px는 시트)가 열리고, 보내면 서버가 남은 수량이 있는 품목의 예약만 풀고(RELEASE) 주문을 CLOSED로 바꾼다.
// 결과는 이 훅이 그린다(order-lifecycle의 확정 취소와 같은 짜임): 성공이면 페이지가 주문과 이력을 다시 읽고 info 알림 「잔량을 취소했습니다」를 보이고, 상태가 바뀌었다는
// 409는 대화상자 안의 warning 알림과 현재 상태이고, 그 밖의 결과(결과 미확인, 서버 바쁨, 보내지 못함)는 대화상자를 닫고 페이지가 알린다(SB-09-2). 결과 미확인의 재확인은
// 같은 키로 다시 보내 저장된 응답을 재생한다(상태만으로 알 수 없는 쓰기, 계획 E2-9: use-write의 recheck "resend").

type Handlers = {
  order: Order;
  orgId: string;
  orderId: string;
  role: string;
  // 주문을 다시 읽는다(페이지 자신의 읽기).
  refreshOrder: () => Promise<QueryObserverResult<Order>>;
  // 서버가 돌려준 주문을 캐시에 넣고 주문과 이력을 다시 읽는다.
  takeServerOrder: (data: unknown) => Promise<void>;
  // [원래 요청 결과 보기]가 가는 곳(이 주문의 상세).
  keyConflictHref: string;
  // 이 주문의 다른 쓰기(저장, 확정, 출고, 확정 취소)가 날아가는 중이거나 결과를 모른다: [잔량 취소]를 막는다.
  otherWriteHeld: boolean;
  // 이 훅의 쓰기가 시작되면 페이지의 다른 결과 알림을 지운다.
  onStart: () => void;
};

type CloseTarget = "button" | "alert";

export type CloseRemaining = {
  button: ReactNode;
  alerts: ReactNode;
  dialog: ReactNode;
  // 결과를 모르는 잔량 취소(또는 날아가는 중): 이 주문의 출고와 확정 취소를 막는다.
  holdsOrder: boolean;
  // 이 훅의 쓰기가 403이나 404를 받았다: 페이지가 접근 상태로 바꾼다.
  denied: { status: 403 | 404; message: string } | undefined;
};

function conflictViewOf(problem: Problem | undefined, requestId: string | undefined, sentVersion: number, fresh: Order | undefined): StateConflictView | null {
  const found = problem?.code === "ORDER_STATE_CONFLICT" ? problem.stateConflict : undefined;
  const status = (fresh?.status ?? found?.currentStatus) as Order["status"] | undefined;
  const version = fresh?.version ?? found?.currentVersion;
  if (!status || version === undefined) return null;
  return { currentStatus: status, fromVersion: found?.providedVersion ?? sentVersion, toVersion: version, requestId };
}

export function useCloseRemaining(handlers: Handlers): CloseRemaining {
  const { order, orgId, orderId, role, keyConflictHref, otherWriteHeld } = handlers;
  const latest = useRef(handlers);
  latest.current = handlers;

  const allowed = canCloseRemaining(role);
  const write = useWrite({ action: "close-remaining", target: orderId, readOrder: () => apiFetch(orderPath(orgId, orderId)) });
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;
  const [conflict, setConflict] = useState<StateConflictView | null>(null);
  const [note, setNote] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const successAlert = useRef<HTMLDivElement>(null);
  const closeTarget = useRef<CloseTarget>("button");
  const lastNote = useRef<string | undefined>(undefined);

  const state = write.state;
  const kind = state.outcome?.classification.kind;
  const checking = state.status === "sending" && state.phase === "recheck";
  const sending = state.status === "sending" && !checking;
  const unconfirmed = state.status === "unconfirmed" || checking;
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const held = write.locked && !sending;

  const denied =
    kind === "access-denied" && (state.outcome?.problem?.status === 403 || state.outcome?.problem?.status === 404)
      ? { status: state.outcome.problem.status as 403 | 404, message: "잔량 취소는 관리자와 창고 담당만 할 수 있습니다." }
      : undefined;

  async function after(result: WriteOutcome | null, sentVersion: number) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      setConflict(null);
      setNote(true);
      closeTarget.current = "alert";
      void latest.current.takeServerOrder(result.data);
      if (openRef.current) setOpen(false);
      return;
    }
    if (resultKind === "business-conflict" && result.problem?.code === "ORDER_STATE_CONFLICT") {
      // 대화상자는 열어 둔다: 알림이 대화상자 안에 보이고 [잔량 취소]는 막힌다. 그 사이 페이지는 최신 주문을 읽는다.
      const read = await latest.current.refreshOrder();
      const view = conflictViewOf(result.problem, result.requestId, sentVersion, read.isSuccess ? read.data : undefined);
      if (view) {
        setConflict(view);
        return;
      }
    }
    // 결과 미확인, 서버 바쁨, 보내지 못함, 거절: 대화상자를 닫고 페이지가 알린다.
    closeTarget.current = "alert";
    setOpen(false);
  }

  async function send(memo: string | undefined) {
    lastNote.current = memo;
    latest.current.onStart();
    setNote(false);
    setConflict(null);
    const sentVersion = latest.current.order.version;
    await after(await write.submit(closeRequestBody(sentVersion, memo)), sentVersion);
  }

  async function recheck() {
    await after(await write.recheck(), latest.current.order.version);
  }

  function openDialog() {
    if (write.locked) return;
    write.reset();
    setConflict(null);
    closeTarget.current = "button";
    setOpen(true);
  }

  // 결과를 모르는 요청(다른 탭의 작업 포함)은 대화상자가 아니라 페이지에 보인다.
  useEffect(() => {
    if (open && write.state.status === "unconfirmed") {
      closeTarget.current = "alert";
      setOpen(false);
    }
  }, [open, write.state.status]);

  const outcome = state.outcome;
  useEffect(() => {
    if (!outcome || openRef.current) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) alert.current?.focus();
  }, [outcome]);

  const closedShown = note && order.status === "CLOSED";
  useEffect(() => {
    if (closedShown && !open) successAlert.current?.focus();
  }, [closedShown, open]);

  // 대화상자가 닫힌 뒤 포커스가 갈 곳: 버튼([돌아가기], Esc), 알림(성공, 결과 알림), 없으면 제목.
  function afterClose(event: Event) {
    event.preventDefault();
    const which = closeTarget.current;
    closeTarget.current = "button";
    const target =
      which === "alert" ? (successAlert.current ?? alert.current) : button.current?.isConnected ? button.current : null;
    (target ?? document.getElementById("page-title"))?.focus();
  }

  const show = allowed && order.status === "PARTIALLY_SHIPPED";
  const released = releasingLines(order.lines.map((line) => ({ ...line, shippedQuantity: line.shippedQuantity })));

  return {
    button: show ? (
      <Button
        ref={button}
        aria-haspopup="dialog"
        onClick={openDialog}
        disabled={held || sending || otherWriteHeld}
        className="text-danger-text hover:text-danger-text max-md:w-full"
      >
        잔량 취소
      </Button>
    ) : null,
    alerts: (
      <>
        {closedShown && (
          <InlineAlert ref={successAlert} tabIndex={-1} tone="info" data-slot="close-success-alert" title="잔량을 취소했습니다">
            {`남은 예약(${released.map((line) => `${line.product.sku} ${formatCount(line.quantity)}개`).join(" · ")})을 풀었습니다. 이 주문은 더 출고하지 않습니다. 이미 출고한 수량은 반품할 수 있습니다.`}
          </InlineAlert>
        )}
        <WriteAlerts
          action="close"
          write={write}
          kind={kind}
          pending={state.pending ?? lastPending.current}
          unconfirmed={unconfirmed}
          checking={checking}
          alertRef={alert}
          keyHref={keyConflictHref}
          problem={outcome?.problem}
          requestId={outcome?.requestId}
          onResubmit={() => void send(lastNote.current)}
          onRecheck={() => void recheck()}
        />
      </>
    ),
    dialog: allowed ? (
      <CloseRemainingDialog
        open={open}
        onOpenChange={(next) => {
          if (next) openDialog();
          else {
            closeTarget.current = "button";
            setOpen(false);
          }
        }}
        orderNo={order.orderNo}
        lines={order.lines}
        sending={sending}
        blocked={held || otherWriteHeld}
        conflict={conflict}
        onConfirm={(memo) => void send(memo)}
        onCloseAutoFocus={afterClose}
      />
    ) : null,
    holdsOrder: write.locked,
    denied,
  };
}
