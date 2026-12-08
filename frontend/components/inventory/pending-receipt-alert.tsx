"use client";

import type { Ref } from "react";
import { SupportInfo } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { formatCount } from "@/lib/format";

// A receipt whose result is not known (화면정의서 ERP-S03 "결과 미확정 표시", SB S03 1440 open, number 6).
// A warning above the table with the request ID, the time to the second and [결과 확인], which checks once. The row's
// numbers are PendingValue with the last value the server confirmed; no expected number is shown anywhere.
//
// The sentence "처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다." is DESIGN Decisions 71. It is left out once the
// one check is used (the button is gone then). The words for that state and for a check that could not be sent are
// Claude's proposal (no sheet draws them), listed in the report.
export type PendingReceiptAlertProps = {
  // What the stored request says it was for. The SKU is known only when the row is on this page.
  sku: string | null;
  quantity: number | null;
  // When it was sent (epoch ms) and the request ID of the last answer, if the server gave one.
  sentAt: number;
  requestId?: string;
  // The one [결과 확인] is still available.
  canRecheck: boolean;
  // The check is in the air.
  checking: boolean;
  // The last check could not leave this browser.
  notSent: boolean;
  onRecheck: () => void;
  alertRef?: Ref<HTMLDivElement>;
  // Where the alert stands. "table" (ERP-S03): the numbers in the table are the last confirmed ones. "form" (ERP-S04): the
  // form is locked, and DESIGN 쓰기 table's words for the lock and the one check are used (no table to speak of).
  place?: "table" | "form";
};

export function PendingReceiptAlert({
  sku,
  quantity,
  sentAt,
  requestId,
  canRecheck,
  checking,
  notSent,
  onRecheck,
  alertRef,
  place = "table",
}: PendingReceiptAlertProps) {
  const what = (
    <>
      {sku && (
        <>
          <span className="font-mono text-mono">{sku}</span>{" "}
        </>
      )}
      {/* 「입고가」 or 「입고 120개가」: no stray space when the quantity is unknown, 가 after a vowel either way. */}
      {quantity === null ? "입고" : `입고 ${formatCount(quantity)}개`}
    </>
  );
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="pending-receipt-alert"
      title="입고 결과를 아직 확인하지 못했습니다"
      meta={
        <>
          {requestId && (
            <>
              <span>
                요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
              </span>
              {" · "}
            </>
          )}
          <KoreaTime value={sentAt} style="seconds" />
        </>
      }
      actions={
        canRecheck ? (
          <Button onClick={onRecheck} loading={checking} loadingLabel="확인 중">
            결과 확인
          </Button>
        ) : undefined
      }
    >
      {what}가 기록됐는지 아직 모릅니다.{" "}
      {place === "form"
        ? canRecheck
          ? "결과를 확인할 때까지 이 입고는 다시 등록할 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
          : "결과 확인은 한 번 썼고, 이 입고는 계속 다시 등록할 수 없습니다. 요청 ID를 관리자에게 알려 주세요."
        : canRecheck
          ? "표의 수량은 마지막 확인값이고, 확인할 때까지 이 입고는 다시 등록할 수 없습니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
          : "표의 수량은 마지막 확인값입니다. 결과 확인은 한 번 썼고, 이 입고는 계속 다시 등록할 수 없습니다. 요청 ID를 관리자에게 알려 주세요."}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}

// The check ended without an answer the screen can treat as confirmed: the request itself was refused (400, an unknown 4xx)
// or the key now belongs to a different request (409). The stored request is gone, so the warning above no longer holds.
// DESIGN titles: 「먼저 보낸 입고 요청과 내용이 다릅니다」 (Decisions 120) and 「요청을 처리하지 못했습니다」 (Q5).
export function ReceiptCheckFailedAlert({
  kind,
  requestId,
  code,
  status,
  alertRef,
}: {
  kind: "key-conflict" | "rejected";
  requestId?: string;
  code?: string;
  status?: number;
  alertRef?: Ref<HTMLDivElement>;
}) {
  const conflict = kind === "key-conflict";
  return (
    <InlineAlert
      ref={alertRef}
      tone={conflict ? "warning" : "danger"}
      data-slot="receipt-check-failed-alert"
      title={conflict ? "먼저 보낸 입고 요청과 내용이 다릅니다" : "요청을 처리하지 못했습니다"}
      meta={
        <>
          {requestId && (
            <span>
              요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
            </span>
          )}
          {code && status !== undefined && <SupportInfo code={code} status={status} />}
        </>
      }
    >
      {conflict
        ? "같은 작업이 이미 다른 내용으로 접수돼 있습니다. 재고 이력에서 먼저 보낸 요청의 결과를 확인한 뒤, 바꾼 내용은 다시 등록하세요."
        : "입고 결과를 확인하는 요청이 받아들여지지 않았습니다. 재고 이력에서 반영됐는지 확인한 뒤 다시 등록하세요."}
    </InlineAlert>
  );
}
