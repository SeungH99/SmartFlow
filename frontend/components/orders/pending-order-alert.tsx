"use client";

import type { Ref } from "react";
import { KoreaTime } from "@/components/data/time";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// The result of a write on an existing order is not known (ERP-S07: 「초안 저장」 and 「주문 확정」; SB-09-2 number 5, DESIGN 쓰기
// table): a warning above the page with the request ID, the time to the second and [결과 확인], which checks once. The same action
// stays blocked on this order until the check settles it (the other action keeps its own state). DESIGN's sentence for the lock is
// 「결과를 확인할 때까지 이 주문은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다.」 and no number or status is shown
// as if it were known: the check reads the order (confirm) or sends once more (save), and the page then shows what the server says.
// The sentence after a used check and the sentence of a check that was not sent are Claude's proposal (listed in the Task 8 report).
export function PendingOrderAlert({
  label,
  sentAt,
  requestId,
  canRecheck,
  checking,
  notSent,
  onRecheck,
  alertRef,
  lead,
  trail,
}: {
  // 「초안 저장」 or 「주문 확정」.
  label: string;
  sentAt: number;
  requestId?: string;
  canRecheck: boolean;
  checking: boolean;
  notSent: boolean;
  onRecheck: () => void;
  alertRef?: Ref<HTMLDivElement>;
  // A first sentence before the lock sentence. SB-09-2 number 5 writes it for the ship:
  // 「서버 응답이 끊겨 출고가 기록됐는지 모릅니다.」
  lead?: string;
  // And one after it (the same sheet: 「새로고침해도 이 알림은 남습니다.」), shown while the check is still open.
  trail?: string;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="pending-order-alert"
      title={`${label} 결과를 아직 확인하지 못했습니다`}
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
      {lead && `${lead} `}
      {canRecheck
        ? "결과를 확인할 때까지 이 주문은 고칠 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다."
        : "결과 확인은 한 번 썼고, 이 주문은 계속 고칠 수 없습니다. 요청 ID를 관리자에게 알려 주세요."}
      {canRecheck && trail && ` ${trail}`}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}
