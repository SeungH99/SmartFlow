"use client";

import type { ReactNode, Ref } from "react";
import { SupportInfo } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

// The write result alerts that DESIGN 쓰기 table gives words to (SB-09-2 and SB-09-4): the ones every writing screen shares.
// ERP-S04 uses them now; S06 and S07 use them for the order writes with their own label ("초안 저장", "주문 확정", "출고").
// `label` is the word in the titles ("입고"). Every alert is role="alert" (danger and warning) and can take the focus, which
// the screen sends to it (DESIGN: 포커스는 알림). The request ID is shown without opening anything; the code and the status are
// behind [지원 정보] (Decisions 121).

type Common = { alertRef?: Ref<HTMLDivElement> };

export function RequestMeta({ requestId, code, status, children }: { requestId?: string; code?: string; status?: number; children?: ReactNode }) {
  if (!requestId && !code && !children) return null;
  return (
    <>
      {requestId && (
        <span>
          요청 ID <span className="font-mono text-mono-sm">{requestId}</span>
        </span>
      )}
      {children}
      {code && status !== undefined && <SupportInfo code={code} status={status} />}
    </>
  );
}

// 400 INVALID_INPUT from the server. One link per error that goes to its field; the field also carries the message.
export type InputProblem = { label: string; message: string; fieldId?: string };

export function InvalidInputAlert({ problems, requestId, alertRef, onGo, local = false }: Common & {
  problems: readonly InputProblem[];
  requestId?: string;
  // The screen's own checks found the problems before anything was sent: no code, no request ID.
  local?: boolean;
  // The link moves the focus to the field (the hash alone would only scroll).
  onGo: (fieldId: string) => void;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="invalid-input-alert"
      // The screen's own checks are read once by the form's assertive region; a server 400 is read by this alert.
      announcedElsewhere={local}
      title={`입력을 확인하세요 (${problems.length}개)`}
      meta={local ? undefined : <RequestMeta requestId={requestId} code="INVALID_INPUT" status={400} />}
    >
      {problems.map((problem, index) => (
        <span key={`${problem.label}-${index}`}>
          {index > 0 && " · "}
          {problem.fieldId ? (
            <a
              href={`#${problem.fieldId}`}
              onClick={(event) => {
                event.preventDefault();
                onGo(problem.fieldId!);
              }}
            >
              {problem.label}: {problem.message}
            </a>
          ) : (
            <>{problem.label}: {problem.message}</>
          )}
        </span>
      ))}
    </InlineAlert>
  );
}

// 503 STORAGE_BUSY with a code and a request ID: the server rolled back, so nothing was written (Decisions 69, 70).
// `order`: the write is on an existing order (confirm, ship), so the sentence says the order is unchanged (SB-09-4 number 2).
export function StorageBusyAlert({ label, requestId, alertRef, order = false }: Common & { label: string; requestId?: string; order?: boolean }) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="storage-busy-alert"
      title={`${label} 요청이 처리되지 않았습니다`}
      meta={<RequestMeta requestId={requestId} code="STORAGE_BUSY" status={503} />}
    >
      저장 처리 시간을 넘겨 반영하지 않았습니다. {order ? "주문은 바뀌지 않았습니다." : "입력한 내용은 그대로 있습니다."} 잠시 후 다시 시도하세요.
    </InlineAlert>
  );
}

// The request never left the browser (no security token, or the body could not be built). No request ID: the server never saw it.
// `order`: as StorageBusyAlert (SB-09-4 number 1).
export function NotSentAlert({ label, alertRef, order = false }: Common & { label: string; order?: boolean }) {
  return (
    <InlineAlert ref={alertRef} tone="danger" data-slot="not-sent-alert" title={`${label} 요청을 보내지 못했습니다`}>
      {order ? "주문은 바뀌지 않았습니다." : "입력한 내용은 그대로 있습니다."} 연결 상태를 확인한 후 다시 시도하세요.
    </InlineAlert>
  );
}

// A 4xx the table has no row for (Q5): the server answered before it did the work. The title is fixed and the server's own
// sentence, when it sent one, is the body.
export function RejectedAlert({ detail, requestId, code, status, alertRef }: Common & {
  detail?: string;
  requestId?: string;
  code?: string;
  status?: number;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="rejected-alert"
      title="요청을 처리하지 못했습니다"
      meta={<RequestMeta requestId={requestId} code={code} status={status} />}
    >
      {detail}
    </InlineAlert>
  );
}

// 409 IDEMPOTENCY_KEY_CONFLICT (Decisions 120): the same work was already received with other contents. [원래 요청 결과 보기] only
// goes to where the result can be seen; it sends nothing. `verb` closes the sentence: 등록 for a receipt, 저장 for a draft.
export function KeyConflictAlert({ label, verb, href, requestId, code, status, alertRef }: Common & {
  label: string;
  verb: string;
  href: string;
  requestId?: string;
  code?: string;
  status?: number;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="key-conflict-alert"
      title={`먼저 보낸 ${label} 요청과 내용이 다릅니다`}
      actions={
        <Button asChild size="sm">
          <a href={href}>원래 요청 결과 보기</a>
        </Button>
      }
      meta={<RequestMeta requestId={requestId} code={code} status={status} />}
    >
      같은 작업이 이미 다른 내용으로 접수돼 있습니다. 먼저 보낸 요청의 결과를 확인한 뒤, 바꾼 내용은 다시 {verb}하세요.
    </InlineAlert>
  );
}

// The warning shown once when a request of unknown result was dropped from the browser (24 hours, sign-out): the screen
// that wrote it opens again (Decisions 73, SB-09-4 number 3). The form is not locked.
export function LostRequestAlert({ label, sentAt, requestId, advice, link, onClose, alertRef }: Common & {
  label: string;
  sentAt: number;
  requestId?: string;
  // The sentence after the time: where to check and what to do.
  advice: string;
  link: { href: string; label: string };
  onClose: () => void;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="lost-request-alert"
      title={`이전 ${label}의 결과를 확인하지 못했습니다`}
      actions={
        <>
          <Button asChild size="sm">
            <a href={link.href}>{link.label}</a>
          </Button>
          <Button size="sm" onClick={onClose}>알림 닫기</Button>
        </>
      }
      meta={<RequestMeta requestId={requestId} />}
    >
      <KoreaTime value={sentAt} style="detail" />에 보낸 요청입니다. {advice}
    </InlineAlert>
  );
}
