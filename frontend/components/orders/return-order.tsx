"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiFetch, type Problem } from "@/lib/api";
import { parseOrderDetail, type OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { orderPath, orderStatusLabel } from "@/lib/orders";
import {
  canReturnOrder,
  isReturnableStatus,
  returnableTotal,
  returnedDetail,
  returnedTitle,
  type returnRequestBody,
} from "@/lib/returns";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { type StateConflictView } from "./cancel-dialog";
import { WriteAlerts } from "./order-write-alerts";
import { ReturnDialog, returnRowsOf, type ReturnNotice } from "./return-dialog";

// ERP-S07 반품 등록(2.0 I-5, SB-ERP-S07-1440-returned / -closed / -partial, -390-partial, SB-ERP-S17-1440 / -390, 계획 7절, E2-8). SHIPPED, PARTIALLY_SHIPPED, CLOSED 주문에서
// ADMIN과 WAREHOUSE가 [반품 등록](보조 버튼)을 누르면 ERP-S17 대화상자(390px는 시트)가 열리고, 반품 가능 수량(출고 - 반품)이 하나라도 남았을 때만 버튼을 그린다.
// 결과는 이 훅이 그린다(잔량 취소의 useCloseRemaining과 같은 짜임): 성공이면 페이지가 주문과 이력을 다시 읽고 success 알림 「재고 +n개, 반품 RT-…를 등록했습니다」를 보이고
// (주문 상태는 그대로다, 7-F), 먼저 반품한 사람이 있다는 409(RETURN_EXCEEDS_RETURNABLE이나 같은 주문의 ORDER_STATE_CONFLICT)는 대화상자를 열어 둔 채 주문을 다시 읽고 입력은
// 그대로 둔 warning 알림이고, 그 밖의 결과(결과 미확인, 서버 바쁨, 보내지 못함)는 대화상자를 닫고 페이지가 알린다(SB-09-2). 결과 미확인의 재확인은 같은 키로 다시 보내
// 저장된 응답을 재생한다(주문 상태가 그대로라 상태만으로 알 수 없는 쓰기, 계획 E2-9: use-write의 recheck "resend").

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
  // 이 주문의 다른 쓰기(저장, 확정, 출고, 취소, 잔량 취소)가 날아가는 중이거나 결과를 모른다: [반품 등록]을 막는다.
  otherWriteHeld: boolean;
  // 이 훅의 쓰기가 시작되면 페이지의 다른 결과 알림을 지운다.
  onStart: () => void;
};

type CloseTarget = "button" | "alert";

export type ReturnOrder = {
  button: ReactNode;
  alerts: ReactNode;
  dialog: ReactNode;
  // 결과를 모르는 반품(또는 날아가는 중): 이 주문의 출고, 잔량 취소, 확정 취소를 막는다.
  holdsOrder: boolean;
  // 이 훅의 쓰기가 403이나 404를 받았다: 페이지가 접근 상태로 바꾼다.
  denied: { status: 403 | 404; message: string } | undefined;
};

type Registered = { total: number; returnNo: string; lines: { sku: string; quantity: number }[] };

// 먼저 반품한 사람의 문장: 다시 읽은 반품 가능 수량이 입력 전보다 줄어든 품목 중 첫 품목을 말한다(SB-ERP-S17-1440 409 장).
export function returnShrinkSentence(before: Order, after: Order): string {
  const earlier = new Map(returnRowsOf(before).map((row) => [row.id, row]));
  const shrunk = returnRowsOf(after).flatMap((row) => {
    const was = earlier.get(row.id);
    const gone = was ? was.shipped - was.returned - (row.shipped - row.returned) : 0;
    return gone > 0 ? [{ sku: row.sku, gone }] : [];
  });
  const lead = shrunk[0]
    ? `다른 사람이 방금 ${shrunk[0].sku} ${formatCount(shrunk[0].gone)}개${shrunk.length > 1 ? ` 외 ${shrunk.length - 1}품목` : ""}를 먼저 반품했습니다.`
    : "다른 곳에서 이 주문이 먼저 바뀌었습니다.";
  return `${lead} 가능 수량을 최신 값으로 다시 읽었습니다.`;
}

function conflictViewOf(problem: Problem | undefined, requestId: string | undefined, sentVersion: number, fresh: Order | undefined): StateConflictView | null {
  const found = problem?.code === "ORDER_STATE_CONFLICT" ? problem.stateConflict : undefined;
  const status = (fresh?.status ?? found?.currentStatus) as Order["status"] | undefined;
  const version = fresh?.version ?? found?.currentVersion;
  if (!status || version === undefined) return null;
  return { currentStatus: status, fromVersion: found?.providedVersion ?? sentVersion, toVersion: version, requestId };
}

export function useReturnOrder(handlers: Handlers): ReturnOrder {
  const { order, orgId, orderId, role, keyConflictHref, otherWriteHeld } = handlers;
  const latest = useRef(handlers);
  latest.current = handlers;

  const allowed = canReturnOrder(role);
  const write = useWrite({ action: "return", target: orderId, readOrder: () => apiFetch(orderPath(orgId, orderId)) });
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  openRef.current = open;
  const [notice, setNotice] = useState<ReturnNotice | null>(null);
  const noticeToken = useRef(0);
  const [conflict, setConflict] = useState<StateConflictView | null>(null);
  const [registered, setRegistered] = useState<Registered | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const successAlert = useRef<HTMLDivElement>(null);
  const closeTarget = useRef<CloseTarget>("button");
  const lastBody = useRef<ReturnType<typeof returnRequestBody> | null>(null);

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
      ? { status: state.outcome.problem.status as 403 | 404, message: "반품은 관리자와 창고 담당만 할 수 있습니다." }
      : undefined;

  async function after(result: WriteOutcome | null, sentVersion: number) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      setNotice(null);
      setConflict(null);
      const served = parseOrderDetail(result.data);
      const made = served?.returns[served.returns.length - 1];
      setRegistered(
        made
          ? {
              total: made.lines.reduce((sum, line) => sum + line.quantity, 0),
              returnNo: made.returnNo,
              lines: made.lines.map((line) => ({ sku: line.product.sku, quantity: line.quantity })),
            }
          : { total: 0, returnNo: "", lines: [] },
      );
      closeTarget.current = "alert";
      void latest.current.takeServerOrder(result.data);
      if (openRef.current) setOpen(false);
      return;
    }
    const code = result.problem?.code;
    if (resultKind === "business-conflict" && (code === "RETURN_EXCEEDS_RETURNABLE" || code === "ORDER_STATE_CONFLICT")) {
      // 대화상자는 열어 둔다: 입력은 그대로 두고 최신 주문으로 가능 수량을 다시 그린다.
      const before = latest.current.order;
      const read = await latest.current.refreshOrder();
      const fresh = read.isSuccess ? read.data : undefined;
      if (fresh && isReturnableStatus(fresh.status)) {
        noticeToken.current += 1;
        setNotice({
          token: noticeToken.current,
          sentence: returnShrinkSentence(before, fresh),
          requestId: result.requestId,
          code: result.problem?.code,
          status: result.problem?.status,
        });
        return;
      }
      const view = code === "ORDER_STATE_CONFLICT" ? conflictViewOf(result.problem, result.requestId, sentVersion, fresh) : null;
      if (view) {
        setConflict(view);
        return;
      }
    }
    // 결과 미확인, 서버 바쁨, 보내지 못함, 거절: 대화상자를 닫고 페이지가 알린다.
    closeTarget.current = "alert";
    setOpen(false);
  }

  async function send(body: ReturnType<typeof returnRequestBody>) {
    lastBody.current = body;
    latest.current.onStart();
    setRegistered(null);
    setConflict(null);
    await after(await write.submit(body), body.version);
  }

  async function recheck() {
    await after(await write.recheck(), latest.current.order.version);
  }

  function openDialog() {
    if (write.locked) return;
    write.reset();
    setNotice(null);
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

  // 다른 쓰기(출고, 잔량 취소 ...)가 시작되면 반품 직후 알림은 더 이상 지금 일이 아니다.
  useEffect(() => {
    if (otherWriteHeld) setRegistered(null);
  }, [otherWriteHeld]);

  const registeredShown = registered !== null && isReturnableStatus(order.status);
  useEffect(() => {
    if (registeredShown && !open) successAlert.current?.focus();
  }, [registeredShown, open]);

  // 대화상자가 닫힌 뒤 포커스가 갈 곳: 버튼([돌아가기], Esc), 알림(성공, 결과 알림). 반품으로 가능 수량이 0이 돼 버튼이 사라지면 알림이나 제목이 받는다.
  function afterClose(event: Event) {
    event.preventDefault();
    const which = closeTarget.current;
    closeTarget.current = "button";
    const target = which === "alert" ? (successAlert.current ?? alert.current) : button.current?.isConnected ? button.current : null;
    (target ?? successAlert.current ?? document.getElementById("page-title"))?.focus();
  }

  const show = allowed && isReturnableStatus(order.status) && returnableTotal(returnRowsOf(order)) > 0;

  return {
    button: show ? (
      <Button
        ref={button}
        aria-haspopup="dialog"
        onClick={openDialog}
        disabled={held || sending || otherWriteHeld}
        className="max-md:min-w-0 max-md:flex-1"
      >
        반품 등록
      </Button>
    ) : null,
    alerts: (
      <>
        {registeredShown && registered && (
          <InlineAlert
            ref={successAlert}
            tabIndex={-1}
            tone="success"
            data-slot="return-success-alert"
            title={registered.returnNo ? returnedTitle(registered.total, registered.returnNo) : "반품을 등록했습니다"}
          >
            {registered.returnNo ? returnedDetail(registered.lines, orderStatusLabel(order.status) ?? "") : "주문과 재고 이력을 다시 읽었습니다."}
          </InlineAlert>
        )}
        <WriteAlerts
          action="return"
          write={write}
          kind={kind}
          pending={state.pending ?? lastPending.current}
          unconfirmed={unconfirmed}
          checking={checking}
          alertRef={alert}
          keyHref={keyConflictHref}
          problem={outcome?.problem}
          requestId={outcome?.requestId}
          onResubmit={() => lastBody.current && void send(lastBody.current)}
          onRecheck={() => void recheck()}
        />
      </>
    ),
    dialog: allowed ? (
      <ReturnDialog
        open={open}
        onOpenChange={(next) => {
          if (next) openDialog();
          else {
            closeTarget.current = "button";
            setOpen(false);
          }
        }}
        order={order}
        sending={sending}
        blocked={held || otherWriteHeld}
        notice={notice}
        conflict={conflict}
        onConfirm={(body) => void send(body)}
        onCloseAutoFocus={afterClose}
      />
    ) : null,
    holdsOrder: write.locked,
    denied,
  };
}
