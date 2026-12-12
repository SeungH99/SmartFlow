"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { DirtyGuard, leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import {
  InvalidInputAlert,
  KeyConflictAlert,
  LostRequestAlert,
  NotSentAlert,
  RejectedAlert,
  StorageBusyAlert,
  type InputProblem,
} from "@/components/write-alerts";
import { ordersPath } from "@/lib/auth";
import { parseOrderDetail, type CustomerRef } from "@/lib/erp";
import {
  clientLineErrors,
  draftRequestBody,
  externalOrderNoTooLong,
  externalOrderNoTooLongMessage,
  lineProblemList,
  lineProblemSentence,
  maxOrderLines,
  normalizeExternalOrderNo,
  serverLineProblems,
  splitCustomerError,
  splitExternalOrderNoError,
  visibleLineErrors,
  type DraftLine,
  type ServerLineProblems,
} from "@/lib/order-lines";
import { draftDoneHref, draftLeaveSummary, ordersListHref, saveDraftFlash } from "@/lib/orders";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { browserWriteStore } from "@/lib/write-store";
import { LinesEditor, ReferenceHelp, type LinesEditorHandle } from "./lines-editor";
import { OrderCustomerField } from "./order-customer-field";
import { OrderExternalNoField, OrderHeaderFields } from "./order-external-no-field";
import { PendingDraftAlert } from "./pending-draft-alert";

// ERP-S06 주문 초안 작성 (화면정의서 ERP-S06, SB-ERP-S06-1440-empty, -1440-limit and -390, SB-09-1 입력 폐기, SB-09-2 and SB-09-4 쓰기 결과,
// SB-09-3 접근). The line item editor and [초안 저장]; the write is `useWrite({ action: "draft-create" })`, which owns the key, the
// stored request, the classification and the one [결과 확인]. This screen draws what the hook says and keeps the lines in every
// case but a move on, the same way as the receipt form (ERP-S04).
//   saved        the server confirmed it: the order number goes to the next screen in a one-time sessionStorage note (lib/orders), and
//                the page moves on to the new order's detail (ERP-S07), which takes the note and tells the success.
//   400          each message goes to its line by the index in the request (the lines keep the order entered) and a summary links to them.
//   other results as ERP-S04: CSRF, 409 key conflict, 503, not sent, a 4xx the table does not know, no answer (the form is locked).
// The saving try also checks on the screen, before anything is sent: no line, an empty quantity, 0, a decimal, over 1,000,000. One
// problem goes to its field; two or more also get the summary. No focus moves (it stays on [초안 저장]); an assertive line reads the
// problems once and the blocked fields shake (Decisions 145, 146).
const label = "초안 저장";
// The summary link of the customer field (goTo moves the focus to the trigger).
const customerLink = "customer";
// The summary link of the original order number field (goTo moves the focus to the input).
const externalLink = "external-order-no";
// 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: the sentence the field shows (SB-ERP-S06-1440-external 3번).
const externalTakenMessage = "이미 등록된 원본 주문번호입니다";

// What the leave question names besides the lines: the customer and the original order number that would be lost.
function draftNote(customer: CustomerRef | null, externalOrderNo: string): string | null {
  const parts: string[] = [];
  if (customer) parts.push(`거래처 ${customer.name}`);
  const number = normalizeExternalOrderNo(externalOrderNo);
  if (number !== null) parts.push(`원본 주문번호 ${number}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

function pendingLineCount(userId: string, orgId: string): number | null {
  const body = browserWriteStore().load({ userId, orgId, action: "draft-create", target: "collection" })?.body;
  if (typeof body !== "object" || body === null) return null;
  const lines = (body as Record<string, unknown>).lines;
  return Array.isArray(lines) ? lines.length : null;
}

export function DraftForm() {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const formId = useId();
  const editor = useRef<LinesEditorHandle>(null);

  // ---- the input ---------------------------------------------------------------------------------------------------
  const [lines, setLines] = useState<DraftLine[]>([]);
  // 1.0 기능 4: the customer is optional. Without one the request carries no customer_id.
  const [customer, setCustomer] = useState<CustomerRef | null>(null);
  const customerTriggerId = useId();
  // The server's sentence about the customer (400 /customer_id). A pick or a clear takes it away.
  const [customerError, setCustomerError] = useState<string | null>(null);
  function pickCustomer(next: CustomerRef | null) {
    setCustomer(next);
    setCustomerError(null);
  }
  // 2.0 I-1: the original order number is optional and typed as is (the request carries it trimmed, and not at all when empty).
  const [externalOrderNo, setExternalOrderNo] = useState("");
  const externalInputId = useId();
  // The server's sentence about the number: a 400 (/external_order_no) or the 409 that names the order that has it. Typing takes it away.
  const [externalError, setExternalError] = useState<string | null>(null);
  const [existingOrder, setExistingOrder] = useState<{ id: string; orderNo: string } | null>(null);
  function typeExternalOrderNo(next: string) {
    setExternalOrderNo(next);
    // Over the limit is told while typing (the field does not cut the text); any server sentence goes away.
    setExternalError(externalOrderNoTooLong(next) ? externalOrderNoTooLongMessage : null);
    setExistingOrder(null);
  }
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [touchedPrices, setTouchedPrices] = useState<ReadonlySet<string>>(() => new Set());
  const [server, setServer] = useState<ServerLineProblems | null>(null);

  function changeLines(next: DraftLine[]) {
    // A count that changed answers a list message of the server's (too few, too many).
    if (next.length !== lines.length) setServer((previous) => (previous && previous.list ? { ...previous, list: null } : previous));
    setLines(next);
  }

  function editedLine(key: string) {
    setServer((previous) => {
      if (!previous || (previous.rows[key] === undefined && previous.prices[key] === undefined)) return previous;
      const rows = { ...previous.rows };
      delete rows[key];
      const prices = { ...previous.prices };
      delete prices[key];
      return { ...previous, rows, prices };
    });
  }

  const errors = visibleLineErrors(lines, { submitted, touched, touchedPrices, server });

  // ---- the write ---------------------------------------------------------------------------------------------------
  const write = useWrite({ action: "draft-create" });
  const alertRef = useRef<HTMLDivElement>(null);
  const validation = useValidationFeedback();
  const [href, setHref] = useState<string | null>(null);

  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const checking = state.status === "sending" && state.phase === "recheck";
  const sendingFirst = state.status === "sending" && state.phase !== "recheck";
  // Another tab holds the work: locked and quietly disabled, with nothing that says saving (this tab is not saving).
  const elsewhere = state.status === "elsewhere";
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const unconfirmed = state.status === "unconfirmed" || checking;
  const pendingInfo = state.pending ?? lastPending.current;
  const locked = write.locked || href !== null;
  const denied = kind === "access-denied" ? outcome?.problem?.status : undefined;

  const pendingSentAt = pendingInfo?.sentAt;
  const storedCount = useMemo(
    () => (unconfirmed && userId ? pendingLineCount(userId, orgId) : null),
    // The stored request changes only when one is stored or dropped, which moves pendingSentAt or `unconfirmed`.
    [unconfirmed, pendingSentAt, userId, orgId],
  );

  // A mark of an earlier request lost without a result: shown once, and the mark is gone from the browser at once (D11). Only the
  // mark found when the screen opens: one a result of this visit leaves waits for the next visit.
  const [lost, setLost] = useState<{ sentAt: number; requestId?: string } | null>(null);
  const markerChecked = useRef(false);
  useEffect(() => {
    if (!write.ready || markerChecked.current) return;
    markerChecked.current = true;
    if (!write.marker) return;
    setLost({ sentAt: write.marker.sentAt, requestId: write.marker.requestId });
    write.dismissMarker();
  }, [write.ready, write.marker, write.dismissMarker]);

  // After a save the page moves on by itself. DirtyGuard is told, so it asks nothing and shows no browser warning.
  useEffect(() => {
    if (href) leaveTo(href);
  }, [href]);

  // The focus goes to the alert a result puts up (DESIGN: 포커스는 알림). A 400 sends it to the first problem instead.
  useEffect(() => {
    if (!outcome) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome]);

  // What the checks say now, once a save was tried (and the server has no 400 of its own to show). The line follows the NUMBER of
  // problems while the person fixes the lines: it reads what is left when the number changes (the summary appears, grows or
  // shrinks), nothing for the press itself or for a new wording of the same number, and goes empty, silently, at zero.
  const localActive = submitted && !(server && kind === "invalid-input");
  const localSentence = localActive ? lineProblemSentence(lines, errors) : "";
  const localCount = localActive ? lineProblemList(lines, errors).length : 0;
  useEffect(() => validation.sync(localSentence, localCount), [validation.sync, localSentence, localCount]);

  function goTo(target: string | null) {
    if (target === null) return;
    if (target === "list") editor.current?.focusSearch();
    else if (target === customerLink) document.getElementById(customerTriggerId)?.focus();
    else if (target === externalLink) document.getElementById(externalInputId)?.focus();
    else if (target.startsWith("price:")) editor.current?.focusPrice(target.slice("price:".length));
    else editor.current?.focusQuantity(target);
  }

  // The first problem in the order of the screen: the list (the search input), then the lines as entered (a line's quantity, then its unit price).
  function focusFirst(found: { list: string | null; rows: Record<string, string>; prices?: Record<string, string> }) {
    if (found.list) {
      editor.current?.focusSearch();
      return;
    }
    const first = lines.find((line) => found.rows[line.key] !== undefined || found.prices?.[line.key] !== undefined);
    if (!first) return;
    if (found.rows[first.key] !== undefined) editor.current?.focusQuantity(first.key);
    else editor.current?.focusPrice(first.key);
  }

  // The server confirmed the draft (the first send or the one check): the note for the next screen and the move.
  function saved(result: WriteOutcome) {
    const order = parseOrderDetail(result.data);
    if (order) {
      try {
        saveDraftFlash(window.sessionStorage, { userId, orgId, orderId: order.id, orderNo: order.orderNo, savedAt: Date.now() });
      } catch {
        // No storage: the next screen still opens, only without the alert.
      }
    }
    // A 2xx the screen cannot read: the server did answer. The person moves on with no number made up.
    setHref(draftDoneHref(orgId, order?.id));
  }

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      saved(result);
      return;
    }
    // 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: nothing was saved. The field says so and links to the order that has the number; the input stays and the focus goes to the field.
    if (result.problem?.code === "EXTERNAL_ORDER_NO_ALREADY_EXISTS") {
      setExternalError(externalTakenMessage);
      setExistingOrder(result.problem.existingOrder ?? null);
      document.getElementById(externalInputId)?.focus();
      return;
    }
    if (resultKind === "invalid-input" && result.problem?.code === "INVALID_INPUT") {
      const split = splitCustomerError(result.problem.errors);
      const external = splitExternalOrderNoError(split.rest);
      const found = serverLineProblems(external.rest, lines);
      // The server's own sentence stands in only when it sent one; with nothing usable no empty item is made.
      if (!found.list && Object.keys(found.rows).length === 0 && found.other.length === 0 && split.customer === null && external.externalOrderNo === null) {
        const fallback = result.problem.detail || result.problem.title;
        if (fallback) found.other.push(fallback);
      }
      setServer(found);
      setCustomerError(split.customer);
      setExternalError(external.externalOrderNo);
      setExistingOrder(null);
      // The first problem in the order of the screen: the customer field, then the number field, are above the lines.
      if (split.customer !== null) document.getElementById(customerTriggerId)?.focus();
      else if (external.externalOrderNo !== null) document.getElementById(externalInputId)?.focus();
      else focusFirst(found);
    }
  }

  // The one path for a send: the first press and [다시 제출] both read the lines as they are now, check them and drop the earlier
  // server messages, so an edit made after a failure goes out.
  async function attempt() {
    if (locked) return;
    setSubmitted(true);
    setServer(null);
    setExternalError(null);
    setExistingOrder(null);
    // The number is over the limit (the field does not cut it): the field says so, the focus goes to it and nothing is sent.
    if (externalOrderNoTooLong(externalOrderNo)) {
      setExternalError(externalOrderNoTooLongMessage);
      document.getElementById(externalInputId)?.focus();
      return;
    }
    const found = clientLineErrors(lines);
    if (found.list || Object.keys(found.rows).length > 0 || Object.keys(found.prices ?? {}).length > 0) {
      // The screen's own check stops the send: no focus moves (it stays on the pressed button), the assertive line reads the
      // messages once and the blocked fields shake (DESIGN Decisions 145, 146).
      validation.fail(lineProblemSentence(lines, found), [], lineProblemList(lines, found).length);
      editor.current?.shake(found);
      return;
    }
    validation.clear();
    const body = draftRequestBody(lines);
    if (!body) return;
    // A new draft sends the number only when there is one (an empty field is no key, like the customer).
    const number = normalizeExternalOrderNo(externalOrderNo);
    handle(
      await write.submit({
        ...body,
        ...(customer ? { customer_id: customer.id } : {}),
        ...(number !== null ? { external_order_no: number } : {}),
      }),
    );
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  async function recheck() {
    handle(await write.recheck());
  }

  // ---- drawing -----------------------------------------------------------------------------------------------------
  if (denied === 403 || denied === 404) {
    return (
      <AccessState
        kind={denied === 403 ? "forbidden" : "not-found"}
        href={ordersPath(organization)}
        linkLabel="주문 목록으로 돌아가기"
        message={denied === 403 ? "주문 초안 작성은 관리자와 영업 담당만 할 수 있습니다." : undefined}
      />
    );
  }

  // A stored request waits for its check: leaving loses nothing the person typed that the request does not hold.
  const dirty = (lines.length > 0 || customer !== null || externalOrderNo.trim() !== "") && !unconfirmed;
  const status = state.status;

  // The summary: the server's problems after a 400; the screen's own checks once two or more are in view.
  const serverSummary: InputProblem[] =
    server && kind === "invalid-input"
      ? lineProblemList(lines, { list: server.list, rows: server.rows, prices: server.prices }, server.other, server.kinds).map((problem) => ({
          label: problem.label,
          message: problem.message,
          fieldId: problem.target ?? undefined,
        }))
      : [];
  if (externalError && server && kind === "invalid-input") serverSummary.unshift({ label: "원본 주문번호", message: externalError, fieldId: externalLink });
  if (customerError && server && kind === "invalid-input") serverSummary.unshift({ label: "거래처", message: customerError, fieldId: customerLink });
  const localSummary: InputProblem[] =
    submitted && serverSummary.length === 0
      ? lineProblemList(lines, errors).map((problem) => ({ label: problem.label, message: problem.message, fieldId: problem.target ?? undefined }))
      : [];

  return (
    <div className="flex min-w-0 max-w-items flex-col gap-6 max-md:gap-4">
      <DirtyGuard dirty={dirty} leaving={href !== null} summary={draftLeaveSummary(lines.length, draftNote(customer, externalOrderNo))} />
      <a
        href={ordersPath(organization)}
        className="inline-flex min-h-5.5 items-center gap-1 self-start text-caption pointer-coarse:min-h-11 max-md:min-h-11"
      >
        <Icon icon={ArrowLeft} />
        주문 목록
      </a>

      <PageHead
        title="주문 초안 작성"
        sticky
        actions={
          // From 768px the bar is the head's right end; below it is the fixed bottom bar with the count (SB-ERP-S06-390 number 5).
          <div data-bottom-bar className="bottom-bar flex items-center gap-2 max-md:justify-between">
            <span className="hidden items-center gap-1 text-caption text-muted max-md:flex">
              <span aria-hidden="true">{`품목 ${lines.length} / ${maxOrderLines}`}</span>
              <ReferenceHelp side="top" />
            </span>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={sendingFirst || href !== null}
              loadingLabel="저장 중"
              disabled={unconfirmed || elsewhere}
              className="min-w-30 max-md:min-w-36"
            >
              초안 저장
            </Button>
          </div>
        }
      />

      <div className="flex min-w-0 flex-col gap-4">
        {lost && (
          <LostRequestAlert
            label={label}
            sentAt={lost.sentAt}
            requestId={lost.requestId}
            advice="주문 목록에서 반영됐는지 확인한 후 다시 작성하세요."
            link={{ href: ordersListHref(orgId), label: "주문 목록 보기" }}
            onClose={() => setLost(null)}
          />
        )}
        {status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void attempt()} loading={false} />}
        {serverSummary.length > 0 && (
          <InvalidInputAlert problems={serverSummary} requestId={outcome?.requestId} onGo={goTo} />
        )}
        {localSummary.length >= 2 && <InvalidInputAlert problems={localSummary} local onGo={goTo} />}
        {status === "settled" && kind === "storage-busy" && (
          <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />
        )}
        {status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
        {status === "settled" && (kind === "rejected" || kind === "business-conflict") && outcome?.problem?.code !== "EXTERNAL_ORDER_NO_ALREADY_EXISTS" && (
          <RejectedAlert
            alertRef={alertRef}
            detail={outcome?.problem?.detail}
            requestId={outcome?.requestId}
            code={outcome?.problem?.code}
            status={outcome?.problem?.status}
          />
        )}
        {(status === "settled" || status === "unconfirmed") && kind === "key-conflict" && (
          <KeyConflictAlert
            alertRef={alertRef}
            label={label}
            verb="저장"
            href={ordersListHref(orgId)}
            requestId={outcome?.requestId}
            code={outcome?.problem?.code}
            status={outcome?.problem?.status}
          />
        )}
        {unconfirmed && kind !== "key-conflict" && pendingInfo && (
          <PendingDraftAlert
            alertRef={alertRef}
            lineCount={storedCount ?? (lines.length > 0 ? lines.length : null)}
            sentAt={pendingInfo.sentAt}
            requestId={pendingInfo.requestId}
            canRecheck={pendingInfo.canRecheck}
            checking={checking}
            notSent={kind === "not-sent"}
            onRecheck={() => void recheck()}
          />
        )}

        <form id={formId} noValidate onSubmit={submit} aria-busy={sendingFirst || href !== null || undefined}>
          <OrderHeaderFields>
            <OrderCustomerField
              value={customer}
              onPick={pickCustomer}
              onClear={() => pickCustomer(null)}
              locked={locked}
              triggerId={customerTriggerId}
              error={customerError}
            />
            <OrderExternalNoField
              value={externalOrderNo}
              onChange={typeExternalOrderNo}
              locked={locked}
              inputId={externalInputId}
              orgId={orgId}
              error={externalError}
              existing={existingOrder}
            />
          </OrderHeaderFields>
          <LinesEditor
            ref={editor}
            lines={lines}
            onChange={changeLines}
            errors={errors}
            locked={locked}
            onEdit={editedLine}
            onLeave={(key) => setTouched((previous) => new Set(previous).add(key))}
            onLeavePrice={(key) => setTouchedPrices((previous) => new Set(previous).add(key))}
            validation={validation}
          />
          <p role="status" aria-live="polite" className="sr-only">
            {sendingFirst || href !== null ? "초안을 저장하는 중입니다" : ""}
          </p>
          <ValidationLive announcement={validation.announcement} />
        </form>
      </div>
    </div>
  );
}
