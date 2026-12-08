"use client";

import type { Ref } from "react";
import { KoreaTime } from "@/components/data/time";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { subjectParticle } from "@/lib/korean";

// A draft whose result is not known (SB-09-2 number 5, DESIGN 쓰기 table): a warning above the form with the request ID, the time
// to the second and [결과 확인], which checks once. The form is locked. The body follows DESIGN's order: the result is not
// known, the lock and the one check, and Decisions 71's sentence that the first request is applied by the check when it was
// not applied before. No number is shown: a draft has no stock numbers to leave unconfirmed.
// The words for the lock of a draft (「이 주문 초안은 다시 저장할 수 없습니다」) are Claude's proposal: DESIGN gives the two cases of
// a changed order and a receipt, not this one (listed in the Task 7 report).
export function PendingDraftAlert({
  lineCount,
  sentAt,
  requestId,
  canRecheck,
  checking,
  notSent,
  onRecheck,
  alertRef,
}: {
  // The number of lines the stored request holds, when it is known.
  lineCount: number | null;
  sentAt: number;
  requestId?: string;
  canRecheck: boolean;
  checking: boolean;
  notSent: boolean;
  onRecheck: () => void;
  alertRef?: Ref<HTMLDivElement>;
}) {
  const what = lineCount === null ? "주문 초안" : `주문 초안(품목 ${lineCount}개)`;
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="pending-draft-alert"
      title="초안 저장 결과를 아직 확인하지 못했습니다"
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
      {what}
      {subjectParticle(what)} 기록됐는지 아직 모릅니다.{" "}
      {canRecheck
        ? "결과를 확인할 때까지 이 주문 초안은 다시 저장할 수 없습니다. [결과 확인]으로 한 번 확인할 수 있습니다. 처음 요청이 반영되지 않았으면 [결과 확인]을 누를 때 반영됩니다."
        : "결과 확인은 한 번 썼고, 이 주문 초안은 계속 다시 저장할 수 없습니다. 요청 ID를 관리자에게 알려 주세요."}
      {notSent && <> 결과 확인 요청을 보내지 못했습니다. 연결 상태를 확인한 후 다시 누르세요.</>}
    </InlineAlert>
  );
}
