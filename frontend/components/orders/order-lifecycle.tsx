"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiFetch, type Problem } from "@/lib/api";
import { parseOrderDetail, type OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import {
  canCancelOrder,
  cancelRequestBody,
  deleteToastMessage,
  orderDetailHref,
  orderPath,
  ordersListHref,
  releasedTotal,
  rewriteRequestBody,
  rewriteToastMessage,
  rewriteWithoutCustomerAndExternalNoToastMessage,
  rewriteWithoutCustomerToastMessage,
  rewriteWithoutExternalNoToastMessage,
  saveArrivalToast,
} from "@/lib/orders";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { CancelDialog, DeleteDraftDialog, type StateConflictView } from "./cancel-dialog";
import { WriteAlerts } from "./order-write-alerts";

// ERP-S07 확정 취소, 초안 삭제, 다시 작성(1.0 기능 1, Decisions 154; SB-ERP-S07-1440-cancel / -cancelled / -delete, -390-cancel).
//   CONFIRMED  ADMIN과 SALES: [확정 취소](기본 버튼, danger 글자색)가 확인 대화상자(390px는 시트)를 연다. 보내면 서버가 품목마다 예약을
//              풀고 주문을 CANCELLED로 바꾼다. 결과는 이 훅이 그린다: 성공이면 페이지가 주문과 이력을 다시 읽고 success 알림
//              「확정을 취소했습니다」를 보이고, 상태가 바뀌었다는 409는 대화상자 안의 warning 알림(버튼은 [닫기] 하나)이고, 그 밖의
//              결과(결과 미확인, 서버 바쁨, 보내지 못함)는 대화상자를 닫고 페이지가 알린다(SB-09-2).
//   DRAFT      ADMIN과 SALES: [초안 삭제]가 알림 대화상자를 연다. 성공이면 주문 목록으로 가고 거기서 토스트가 뜬다.
//   CANCELLED  ADMIN과 SALES: [다시 작성]이 같은 품목과 수량으로 새 초안을 만든다(기존 `POST orders/`). 원 주문은 바뀌지 않는다.
// WAREHOUSE에게는 어느 버튼도 그리지 않는다. 서버도 403이다. 이 훅은 화면 조각(버튼, 알림, 대화상자)을 돌려주고 OrderView가 자리에 놓는다.

type Handlers = {
  order: Order;
  orgId: string;
  userId: string;
  orderId: string;
  role: string;
  organizationName: string;
  // 삭제한 뒤 가는 곳: 이 주문을 연 목록(필터 유지).
  backHref: string;
  // 주문을 다시 읽는다(페이지 자신의 읽기).
  refreshOrder: () => Promise<QueryObserverResult<Order>>;
  // 서버가 돌려준 주문을 캐시에 넣고 주문과 이력을 다시 읽는다.
  takeServerOrder: (data: unknown) => Promise<void>;
  focusTitle: () => void;
  // [원래 요청 결과 보기]가 가는 곳(확정 취소는 이 주문의 상세, 초안 삭제는 지운 주문의 상세가 없으니 목록).
  keyConflictHref: string;
  // 이 주문의 다른 쓰기(저장, 확정, 출고)가 날아가는 중이거나 결과를 모른다: [확정 취소]와 [초안 삭제]를 막는다.
  otherWriteHeld: boolean;
  // 화면에 보이는 품목 수. 저장하지 않은 수정이 있으면 저장된 수와 다르다(삭제 대화상자가 이 수를 쓴다).
  shownLineCount: number;
  // 이 훅의 쓰기가 시작되면 페이지의 다른 결과 알림을 지운다.
  onStart: () => void;
};

type CloseTarget = "button" | "title" | "alert";

export type OrderLifecycle = {
  cancelButton: ReactNode;
  deleteButton: ReactNode;
  rewriteButton: ReactNode;
  alerts: ReactNode;
  dialogs: ReactNode;
  // 결과를 모르는 취소나 삭제(또는 날아가는 중): 이 주문의 출고, 확정, 저장을 막는다.
  holdsOrder: boolean;
  // 삭제가 성공해 화면이 스스로 목록으로 가는 중이다(DirtyGuard가 아무것도 묻지 않게 한다).
  leaving: boolean;
  // 이 훅의 쓰기가 403이나 404를 받았다: 페이지가 접근 상태로 바꾼다.
  denied: { status: 403 | 404; message: string } | undefined;
};

function conflictViewOf(
  problem: Problem | undefined,
  requestId: string | undefined,
  sentVersion: number,
  fresh: Order | undefined,
): StateConflictView | null {
  const found = problem?.code === "ORDER_STATE_CONFLICT" ? problem.stateConflict : undefined;
  const status = (fresh?.status ?? found?.currentStatus) as Order["status"] | undefined;
  const version = fresh?.version ?? found?.currentVersion;
  if (!status || version === undefined) return null;
  return { currentStatus: status, fromVersion: found?.providedVersion ?? sentVersion, toVersion: version, requestId };
}

export function useOrderLifecycle(handlers: Handlers): OrderLifecycle {
  const { order, orgId, userId, orderId, role, organizationName, backHref, keyConflictHref, otherWriteHeld, shownLineCount } = handlers;
  const latest = useRef(handlers);
  latest.current = handlers;

  const allowed = canCancelOrder(role);
  const readOrder = () => apiFetch(orderPath(orgId, orderId));
  const cancelWrite = useWrite({ action: "cancel", target: orderId, readOrder });
  const deleteWrite = useWrite({ action: "draft-delete", target: orderId });
  const rewriteWrite = useWrite({ action: "rewrite", target: orderId });

  const [cancelOpen, setCancelOpen] = useState(false);
  const cancelOpenRef = useRef(false);
  cancelOpenRef.current = cancelOpen;
  const [cancelConflict, setCancelConflict] = useState<StateConflictView | null>(null);
  const [cancelledNote, setCancelledNote] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteOpenRef = useRef(false);
  deleteOpenRef.current = deleteOpen;
  const [deleteConflict, setDeleteConflict] = useState<StateConflictView | null>(null);
  const [leaveHref, setLeaveHref] = useState<string | null>(null);

  const cancelButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelAlert = useRef<HTMLDivElement>(null);
  const deleteAlert = useRef<HTMLDivElement>(null);
  const rewriteAlert = useRef<HTMLDivElement>(null);
  const successAlert = useRef<HTMLDivElement>(null);
  const cancelClose = useRef<CloseTarget>("button");
  const deleteClose = useRef<CloseTarget>("button");
  const lastCancelNote = useRef<string | undefined>(undefined);

  // ---- what each write says now ------------------------------------------------------------------------------------
  const states = [
    ["cancel", cancelWrite] as const,
    ["delete", deleteWrite] as const,
    ["rewrite", rewriteWrite] as const,
  ].map(([name, write]) => {
    const state = write.state;
    const checking = state.status === "sending" && state.phase === "recheck";
    return {
      name,
      write,
      kind: state.outcome?.classification.kind,
      checking,
      sending: state.status === "sending" && !checking,
      unconfirmed: state.status === "unconfirmed" || checking,
    };
  });
  const [cancelState, deleteState, rewriteState] = states;
  const lastPending = useRef<Record<string, { sentAt: number; requestId?: string; canRecheck: boolean } | undefined>>({});
  for (const entry of states) {
    if (entry.write.state.pending) lastPending.current[entry.name] = entry.write.state.pending;
  }

  const holdsOrder = cancelState.write.locked || deleteState.write.locked;
  const cancelHeld = cancelState.write.locked && !cancelState.sending;
  const deleteHeld = deleteState.write.locked && !deleteState.sending;

  // ---- 접근 상태 ---------------------------------------------------------------------------------------------------
  const deniedStatus = (kind: string | undefined, outcome: WriteOutcome | undefined): 403 | 404 | undefined =>
    kind === "access-denied" ? (outcome?.problem?.status as 403 | 404 | undefined) : undefined;
  const denied = (() => {
    const cancelStatus = deniedStatus(cancelState.kind, cancelState.write.state.outcome);
    if (cancelStatus) return { status: cancelStatus, message: "확정 취소는 관리자와 영업 담당만 할 수 있습니다." };
    const deleteStatus = deniedStatus(deleteState.kind, deleteState.write.state.outcome);
    if (deleteStatus) return { status: deleteStatus, message: "초안 삭제는 관리자와 영업 담당만 할 수 있습니다." };
    const rewriteStatus = deniedStatus(rewriteState.kind, rewriteState.write.state.outcome);
    if (rewriteStatus) return { status: rewriteStatus, message: "다시 작성은 관리자와 영업 담당만 할 수 있습니다." };
    return undefined;
  })();

  // ---- 확정 취소 ---------------------------------------------------------------------------------------------------
  async function afterCancel(result: WriteOutcome | null, sentVersion: number) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      setCancelConflict(null);
      setCancelledNote(true);
      cancelClose.current = "alert";
      void latest.current.takeServerOrder(result.data);
      if (cancelOpenRef.current) setCancelOpen(false);
      return;
    }
    if (kind === "business-conflict" && result.problem?.code === "ORDER_STATE_CONFLICT") {
      // 대화상자는 열어 둔다: 알림이 대화상자 안에 보이고 바닥은 [닫기] 하나다. 그 사이 페이지는 최신 주문을 읽는다.
      const read = await latest.current.refreshOrder();
      const view = conflictViewOf(result.problem, result.requestId, sentVersion, read.isSuccess ? read.data : undefined);
      if (view) {
        setCancelConflict(view);
        return;
      }
    }
    // 결과 미확인, 서버 바쁨, 보내지 못함, 거절: 대화상자를 닫고 페이지가 알린다.
    cancelClose.current = "alert";
    setCancelOpen(false);
  }

  async function sendCancel(note: string | undefined) {
    lastCancelNote.current = note;
    latest.current.onStart();
    setCancelledNote(false);
    setCancelConflict(null);
    const sentVersion = latest.current.order.version;
    await afterCancel(await cancelWrite.submit(cancelRequestBody(sentVersion, note)), sentVersion);
  }

  async function recheckCancel() {
    await afterCancel(await cancelWrite.recheck(), latest.current.order.version);
  }

  function openCancel() {
    if (cancelWrite.locked) return;
    cancelWrite.reset();
    setCancelConflict(null);
    cancelClose.current = "button";
    setCancelOpen(true);
  }

  // 결과를 모르는 요청(다른 탭의 작업 포함)은 대화상자가 아니라 페이지에 보인다.
  useEffect(() => {
    if (cancelOpen && cancelWrite.state.status === "unconfirmed") {
      cancelClose.current = "alert";
      setCancelOpen(false);
    }
  }, [cancelOpen, cancelWrite.state.status]);

  const cancelOutcome = cancelWrite.state.outcome;
  useEffect(() => {
    if (!cancelOutcome || cancelOpenRef.current) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(cancelOutcome.classification.kind)) {
      cancelAlert.current?.focus();
    }
  }, [cancelOutcome]);

  const cancelledShown = cancelledNote && order.status === "CANCELLED";
  useEffect(() => {
    if (cancelledShown && !cancelOpen) successAlert.current?.focus();
  }, [cancelledShown, cancelOpen]);

  // 대화상자가 닫힌 뒤 포커스가 갈 곳: 버튼([돌아가기], Esc), 알림(성공, 결과 알림), 없으면 제목.
  function afterCancelClose(event: Event) {
    event.preventDefault();
    const which = cancelClose.current;
    cancelClose.current = "button";
    const target =
      which === "alert"
        ? (successAlert.current ?? cancelAlert.current)
        : which === "button" && cancelButton.current?.isConnected
          ? cancelButton.current
          : null;
    (target ?? document.getElementById("page-title"))?.focus();
  }

  // ---- 초안 삭제 ---------------------------------------------------------------------------------------------------
  async function afterDelete(result: WriteOutcome | null, sentVersion: number) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      setDeleteConflict(null);
      try {
        saveArrivalToast(window.sessionStorage, { userId, orgId, message: deleteToastMessage, savedAt: Date.now() });
      } catch {
        // No storage: the list opens without the toast.
      }
      setLeaveHref(backHref);
      return;
    }
    if (kind === "business-conflict" && result.problem?.code === "ORDER_STATE_CONFLICT") {
      const read = await latest.current.refreshOrder();
      const view = conflictViewOf(result.problem, result.requestId, sentVersion, read.isSuccess ? read.data : undefined);
      if (view) {
        setDeleteConflict(view);
        return;
      }
    }
    deleteClose.current = "alert";
    setDeleteOpen(false);
  }

  async function sendDelete() {
    latest.current.onStart();
    setDeleteConflict(null);
    const sentVersion = latest.current.order.version;
    await afterDelete(await deleteWrite.submit({ version: sentVersion }), sentVersion);
  }

  async function recheckDelete() {
    await afterDelete(await deleteWrite.recheck(), latest.current.order.version);
  }

  function openDelete() {
    if (deleteWrite.locked) return;
    deleteWrite.reset();
    setDeleteConflict(null);
    deleteClose.current = "button";
    setDeleteOpen(true);
  }

  useEffect(() => {
    if (deleteOpen && deleteWrite.state.status === "unconfirmed") {
      deleteClose.current = "alert";
      setDeleteOpen(false);
    }
  }, [deleteOpen, deleteWrite.state.status]);

  const deleteOutcome = deleteWrite.state.outcome;
  useEffect(() => {
    if (!deleteOutcome || deleteOpenRef.current) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(deleteOutcome.classification.kind)) {
      deleteAlert.current?.focus();
    }
  }, [deleteOutcome]);

  // 지운 뒤: 화면이 스스로 목록으로 간다(저장하지 않은 수정이 있어도 묻지 않는다: 지우는 것이 그 수정까지 버리는 일이다).
  useEffect(() => {
    if (leaveHref) leaveTo(leaveHref);
  }, [leaveHref]);

  function afterDeleteClose(event: Event) {
    event.preventDefault();
    const which = deleteClose.current;
    deleteClose.current = "button";
    const target =
      which === "alert"
        ? deleteAlert.current
        : which === "button" && deleteButton.current?.isConnected
          ? deleteButton.current
          : null;
    (target ?? document.getElementById("page-title"))?.focus();
  }

  // ---- 다시 작성 ---------------------------------------------------------------------------------------------------
  // 새 초안에 거래처를 붙였는데 서버가 그 거래처를 거절하면(읽은 뒤 사용 안 함이 됐다: 400 /customer_id) 거래처 없이 한 번 더 보낸다.
  // 새 요청이다(본문이 달라 키도 새것). 새 초안은 거래처 없이 만들어지고 토스트가 그렇게 말한다.
  // 2.0 I-1: 새 초안에는 취소된 주문의 원본 주문번호도 붙인다. 그사이 다른 주문이 그 번호를 가졌으면 서버가 409로 거절하고(저장되는 응답) 만들어진 것은 없다.
  // 그때는 아래 알림이 그 사실과 기존 주문 링크를 말하고, 사람이 [원본 주문번호 없이 다시 작성]을 고를 때만 번호 없이 한 번 더 보낸다(새 요청).
  async function afterRewrite(result: WriteOutcome | null, dropped: { customer?: boolean; externalNo?: boolean } = {}) {
    if (!result) return;
    const withoutCustomer = dropped.customer === true;
    const withoutExternalNo = dropped.externalNo === true;
    const { customer, externalOrderNo } = latest.current.order;
    if (
      !withoutCustomer &&
      customer?.isActive &&
      result.classification.kind === "invalid-input" &&
      result.problem?.code === "INVALID_INPUT" &&
      result.problem.errors.some((error) => error.field === "/customer_id")
    ) {
      const keep = withoutExternalNo ? null : externalOrderNo;
      await afterRewrite(await rewriteWrite.submit(rewriteRequestBody(latest.current.order.lines, null, keep)), { ...dropped, customer: true });
      return;
    }
    if (result.classification.kind !== "success") return;
    const created = parseOrderDetail(result.data);
    if (created) {
      try {
        saveArrivalToast(window.sessionStorage, {
          userId,
          orgId,
          message:
            withoutCustomer && withoutExternalNo
              ? rewriteWithoutCustomerAndExternalNoToastMessage
              : withoutCustomer
                ? rewriteWithoutCustomerToastMessage
                : withoutExternalNo
                  ? rewriteWithoutExternalNoToastMessage
                  : rewriteToastMessage,
          savedAt: Date.now(),
        });
      } catch {
        // No storage: the new draft opens without the toast.
      }
    }
    // A 2xx the screen cannot read: the server did answer. The person goes to the list, with no order made up.
    window.location.assign(created ? orderDetailHref(orgId, created.id) : ordersListHref(orgId));
  }

  async function sendRewrite(withoutExternalNo = false) {
    latest.current.onStart();
    const { lines, customer, externalOrderNo } = latest.current.order;
    await afterRewrite(await rewriteWrite.submit(rewriteRequestBody(lines, customer, withoutExternalNo ? null : externalOrderNo)), {
      externalNo: withoutExternalNo,
    });
  }

  const rewriteOutcome = rewriteWrite.state.outcome;
  // 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS on the rewrite: nothing was made. (WriteAlerts leaves this code to the one who can name the number.)
  const takenProblem =
    rewriteWrite.state.status === "settled" && rewriteOutcome?.problem?.code === "EXTERNAL_ORDER_NO_ALREADY_EXISTS" ? rewriteOutcome.problem : undefined;
  const takenBy = takenProblem?.code === "EXTERNAL_ORDER_NO_ALREADY_EXISTS" ? takenProblem.existingOrder : undefined;
  useEffect(() => {
    if (!rewriteOutcome) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(rewriteOutcome.classification.kind)) {
      rewriteAlert.current?.focus();
    }
  }, [rewriteOutcome]);

  // ---- 조각 --------------------------------------------------------------------------------------------------------
  const showCancel = allowed && order.status === "CONFIRMED";
  const showDelete = allowed && order.status === "DRAFT";
  const showRewrite = allowed && order.status === "CANCELLED";

  const buttons = {
    cancelButton: showCancel ? (
      <Button
        ref={cancelButton}
        aria-haspopup="dialog"
        onClick={openCancel}
        disabled={cancelHeld || deleteState.write.locked || cancelState.sending || otherWriteHeld}
        className="text-danger-text hover:text-danger-text max-md:min-w-0 max-md:flex-1"
      >
        확정 취소
      </Button>
    ) : null,
    deleteButton: showDelete ? (
      <Button
        ref={deleteButton}
        aria-haspopup="dialog"
        onClick={openDelete}
        disabled={deleteHeld || cancelState.write.locked || otherWriteHeld}
        className="text-danger-text hover:text-danger-text"
      >
        <Icon icon={Trash2} />
        초안 삭제
      </Button>
    ) : null,
    rewriteButton: showRewrite ? (
      <Button
        variant="primary"
        onClick={() => void sendRewrite()}
        loading={rewriteState.sending}
        loadingLabel="작성 중"
        disabled={rewriteState.write.locked && !rewriteState.sending}
        className="min-w-30 max-md:min-w-36"
      >
        다시 작성
      </Button>
    ) : null,
  };

  const alerts = (
    <>
      {cancelledShown && (
        <InlineAlert ref={successAlert} tabIndex={-1} tone="success" data-slot="cancel-success-alert" title="확정을 취소했습니다">
          {`예약 ${formatCount(releasedTotal(order.lines))}개를 풀었습니다. 판매 가능 수량이 그만큼 늘었습니다.`}
        </InlineAlert>
      )}
      <WriteAlerts
        action="cancel"
        write={cancelWrite}
        kind={cancelState.kind}
        pending={cancelWrite.state.pending ?? lastPending.current.cancel}
        unconfirmed={cancelState.unconfirmed}
        checking={cancelState.checking}
        alertRef={cancelAlert}
        keyHref={keyConflictHref}
        problem={cancelOutcome?.problem}
        requestId={cancelOutcome?.requestId}
        onResubmit={() => void sendCancel(lastCancelNote.current)}
        onRecheck={() => void recheckCancel()}
      />
      <WriteAlerts
        action="delete"
        write={deleteWrite}
        kind={deleteState.kind}
        pending={deleteWrite.state.pending ?? lastPending.current.delete}
        unconfirmed={deleteState.unconfirmed}
        checking={deleteState.checking}
        alertRef={deleteAlert}
        keyHref={ordersListHref(orgId)}
        problem={deleteOutcome?.problem}
        requestId={deleteOutcome?.requestId}
        onResubmit={() => void sendDelete()}
        onRecheck={() => void recheckDelete()}
      />
      {takenProblem && order.externalOrderNo && (
        <InlineAlert
          ref={rewriteAlert}
          tabIndex={-1}
          tone="warning"
          data-slot="rewrite-external-no-taken-alert"
          title="이미 등록된 원본 주문번호입니다"
          actions={
            <>
              {takenBy && (
                <Button asChild size="sm">
                  <a href={orderDetailHref(orgId, takenBy.id)}>
                    기존 주문&nbsp;<span className="font-mono text-mono-sm">{takenBy.orderNo}</span>&nbsp;열기
                  </a>
                </Button>
              )}
              <Button size="sm" onClick={() => void sendRewrite(true)} disabled={rewriteState.sending}>
                원본 주문번호 없이 다시 작성
              </Button>
            </>
          }
        >
          다른 주문이 같은 원본 주문번호(<span className="font-mono text-mono">{order.externalOrderNo}</span>)를 쓰고 있어 새 초안을 만들지 못했습니다. 만들어진 것은 없습니다.
        </InlineAlert>
      )}
      <WriteAlerts
        action="rewrite"
        write={rewriteWrite}
        kind={rewriteState.kind}
        pending={rewriteWrite.state.pending ?? lastPending.current.rewrite}
        unconfirmed={rewriteState.unconfirmed}
        checking={rewriteState.checking}
        alertRef={rewriteAlert}
        keyHref={keyConflictHref}
        problem={rewriteOutcome?.problem}
        requestId={rewriteOutcome?.requestId}
        onResubmit={() => void sendRewrite()}
        onRecheck={() => void rewriteWrite.recheck().then(afterRewrite)}
      />
    </>
  );

  const dialogs = allowed ? (
    <>
      <CancelDialog
        open={cancelOpen}
        onOpenChange={(next) => {
          if (next) openCancel();
          else {
            cancelClose.current = "button";
            setCancelOpen(false);
          }
        }}
        orderNo={order.orderNo}
        organizationName={organizationName}
        lines={order.lines}
        sending={cancelState.sending}
        blocked={cancelHeld || otherWriteHeld}
        conflict={cancelConflict}
        onConfirm={(note) => void sendCancel(note)}
        onCloseAutoFocus={afterCancelClose}
      />
      <DeleteDraftDialog
        open={deleteOpen}
        onOpenChange={(next) => {
          if (next) openDelete();
          else {
            deleteClose.current = "button";
            setDeleteOpen(false);
          }
        }}
        orderNo={order.orderNo}
        lineCount={shownLineCount}
        sending={deleteState.sending}
        blocked={deleteHeld || otherWriteHeld || leaveHref !== null}
        conflict={deleteConflict}
        onConfirm={() => void sendDelete()}
        onCloseAutoFocus={afterDeleteClose}
      />
    </>
  ) : null;

  return { ...buttons, alerts, dialogs, holdsOrder, leaving: leaveHref !== null, denied };
}
