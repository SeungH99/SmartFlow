"use client";

import type { Ref } from "react";
import { CsrfAlert } from "@/components/access-state";
import {
  KeyConflictAlert,
  NotSentAlert,
  RejectedAlert,
  StorageBusyAlert,
} from "@/components/write-alerts";
import type { Problem } from "@/lib/api";
import type { UseWrite, WriteOutcome } from "@/lib/use-write";
import { PendingOrderAlert } from "./pending-order-alert";

// The words of the order writes in the alert titles (「{이름} 요청을 보내지 못했습니다」 and so on) and the verb that closes the
// key-conflict sentence (「…바꾼 내용은 다시 {동사}하세요」).
export type OrderWriteName = "save" | "confirm" | "ship" | "cancel" | "close" | "return" | "delete" | "rewrite";

export const orderWriteLabels: Record<OrderWriteName, string> = {
  save: "초안 저장",
  confirm: "주문 확정",
  ship: "출고",
  cancel: "확정 취소",
  close: "잔량 취소",
  return: "반품",
  delete: "초안 삭제",
  rewrite: "다시 작성",
};

const keyConflictVerbs: Record<OrderWriteName, string> = {
  save: "저장",
  confirm: "저장",
  ship: "기록",
  cancel: "취소",
  close: "취소",
  return: "등록",
  delete: "삭제",
  rewrite: "작성",
};

// The results every order write shares (SB-09-2, SB-09-4): the security token, a busy server, a request that did not leave, a
// refusal, a key taken by another body and a result that is not known (with the one [결과 확인]).
export function WriteAlerts({
  action,
  write,
  kind,
  pending,
  unconfirmed,
  checking,
  alertRef,
  keyHref,
  problem,
  requestId,
  onResubmit,
  onRecheck,
}: {
  action: OrderWriteName;
  write: UseWrite;
  kind: WriteOutcome["classification"]["kind"] | undefined;
  pending: { sentAt: number; requestId?: string; canRecheck: boolean } | undefined;
  unconfirmed: boolean;
  checking: boolean;
  alertRef: Ref<HTMLDivElement>;
  keyHref: string;
  problem: Problem | undefined;
  requestId: string | undefined;
  onResubmit: () => void;
  onRecheck: () => void;
}) {
  const status = write.state.status;
  const name = orderWriteLabels[action];
  // 「주문은 바뀌지 않았습니다」 (the order is not changed) is DESIGN's sentence for the confirm; a save says the input is kept.
  const order = action !== "save";
  return (
    <>
      {status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={onResubmit} loading={false} />}
      {status === "settled" && kind === "storage-busy" && (
        <StorageBusyAlert alertRef={alertRef} label={name} requestId={requestId} order={order} />
      )}
      {status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={name} order={order} />}
      {status === "settled" &&
        // PRODUCT_INACTIVE and UNIT_PRICE_REQUIRED have their own alerts on the order page (the lines carry the message).
        problem?.code !== "PRODUCT_INACTIVE" &&
        problem?.code !== "UNIT_PRICE_REQUIRED" &&
        // EXTERNAL_ORDER_NO_ALREADY_EXISTS is told by the original order number field (the sentence and the link to the order that has it).
        problem?.code !== "EXTERNAL_ORDER_NO_ALREADY_EXISTS" &&
        (kind === "rejected" ||
          (kind === "business-conflict" &&
            problem?.code !== "INSUFFICIENT_STOCK" &&
            problem?.code !== "ORDER_STATE_CONFLICT" &&
            // 2.0 I-4: 출고 수량이 잔량을 넘었다는 409는 출고 확인 대화상자가 말한다(주문을 다시 읽고 알림을 보인다).
            problem?.code !== "SHIP_QUANTITY_EXCEEDS_REMAINING" &&
            // 2.0 I-5: 반품 수량이 반품 가능 수량을 넘었다는 409도 반품 대화상자가 말한다(같은 방식).
            problem?.code !== "RETURN_EXCEEDS_RETURNABLE")) && (
          <RejectedAlert alertRef={alertRef} detail={problem?.detail} requestId={requestId} code={problem?.code} status={problem?.status} />
        )}
      {(status === "settled" || status === "unconfirmed") && kind === "key-conflict" && (
        <KeyConflictAlert
          alertRef={alertRef}
          label={name}
          verb={keyConflictVerbs[action]}
          href={keyHref}
          requestId={requestId}
          code={problem?.code}
          status={problem?.status}
        />
      )}
      {unconfirmed && kind !== "key-conflict" && pending && (
        <PendingOrderAlert
          alertRef={alertRef}
          label={name}
          sentAt={pending.sentAt}
          requestId={pending.requestId}
          canRecheck={pending.canRecheck}
          checking={checking}
          notSent={kind === "not-sent"}
          onRecheck={onRecheck}
          lead={action === "ship" ? "서버 응답이 끊겨 출고가 기록됐는지 모릅니다." : action === "return" ? "서버 응답이 끊겨 반품이 기록됐는지 모릅니다." : undefined}
          trail={(action === "ship" || action === "return") && write.persisted ? "새로고침해도 이 알림은 남습니다." : undefined}
        />
      )}
    </>
  );
}
