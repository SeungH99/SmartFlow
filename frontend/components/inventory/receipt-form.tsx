"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { PendingValue } from "@/components/data/pending-value";
import { KoreaTime } from "@/components/data/time";
import { DirtyGuard, leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { SkuCombobox, type SkuOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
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
import { parseReceipt, type Product } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import {
  receiptDoneHref,
  receiptLeaveSummary,
  saveReceiptFlash,
  stockListPath,
} from "@/lib/inventory";
import { cleanQuantityInput, formatQuantityInput, parseQuantity } from "@/lib/quantity";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { browserWriteStore } from "@/lib/write-store";
import { PendingReceiptAlert } from "./pending-receipt-alert";
import { useSkuSearch } from "./use-sku-search";

// ERP-S04 입고 등록 (화면정의서 ERP-S04, SB-ERP-S04-1440 and -390, SB-09-1 입력 폐기, SB-09-2 and SB-09-4 쓰기 결과, SB-09-3 접근).
//
// One SKU (a combobox over the organization's products) and one whole-number quantity, then [입고 저장]. The write is
// `useWrite({ action: "receipt" })`: it owns the key, the stored request, the classification and the one [결과 확인]; this
// screen only draws what the hook says and keeps the person's input in every case but a move on.
//   saved        the server confirmed it: the numbers go to ERP-S03 in a one-time sessionStorage note (lib/inventory) and the
//                page moves to /o/{orgId}/inventory?sku=&product= (Rulings G11). The note holds only what the server said.
//   400          the message of each error goes to its field (/quantity, /product_id) and a summary alert links to them.
//   403 CSRF     an alert above the input with [다시 제출]; the input stays.
//   403 role/404 the access state replaces the form; 403 AUTH_REQUIRED is the shell's session-expired screen (the hook calls it).
//   409 key      the "other contents" alert and [원래 요청 결과 보기] to the stock list.
//   503 busy     "입고 요청이 처리되지 않았습니다", input kept and not locked.
//   no answer    the unconfirmed alert with the request ID, the time to the second and [결과 확인]; the form is locked.
//   not sent     "입고 요청을 보내지 못했습니다", input kept and not locked.
// A mark of an earlier receipt that was lost without a result is shown once when the screen opens, and removed from the browser.
const label = "입고";

type Picked = { product: Product; onHand: number; readAt: number };
type ServerErrors = { sku?: string; quantity?: string; other: string[] };

function pendingRequest(userId: string, orgId: string): { productId: string; quantity: number } | null {
  const body = browserWriteStore().load({ userId, orgId, action: "receipt", target: "collection" })?.body;
  if (typeof body !== "object" || body === null) return null;
  const { product_id: productId, quantity } = body as Record<string, unknown>;
  return typeof productId === "string" && typeof quantity === "number" ? { productId, quantity } : null;
}

// The server's 400 errors of this form, by field (G20): /quantity and /product_id go to their fields, the rest stay in the summary.
function readServerErrors(outcome: WriteOutcome): ServerErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: ServerErrors = { other: [] };
  for (const error of problem.errors) {
    if (error.field === "/quantity" && errors.quantity === undefined) errors.quantity = error.message;
    else if (error.field === "/product_id" && errors.sku === undefined) errors.sku = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  // The server's own sentence stands in only when it sent one; with nothing usable no empty item is made.
  if (errors.quantity === undefined && errors.sku === undefined && errors.other.length === 0) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

export function ReceiptForm() {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const ids = { sku: useId(), skuHelp: useId(), skuError: useId(), qty: useId(), qtyError: useId() };

  // ---- the input ---------------------------------------------------------------------------------------------------
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [qtyText, setQtyText] = useState("");
  const [qtyBlurred, setQtyBlurred] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const search = useSkuSearch({ text, enabled: listOpen });

  const quantity = parseQuantity(qtyText);
  const skuMessage = "SKU를 목록에서 선택하세요.";
  const skuClientError = submitted && !picked ? skuMessage : null;
  const qtyClientError = (submitted || (qtyBlurred && qtyText !== "")) && !quantity.ok ? quantity.message : null;
  const skuError = serverErrors?.sku ?? skuClientError;
  const qtyError = serverErrors?.quantity ?? qtyClientError;

  // ---- the write ---------------------------------------------------------------------------------------------------
  const write = useWrite({ action: "receipt" });
  const alertRef = useRef<HTMLDivElement>(null);
  const [href, setHref] = useState<string | null>(null);
  const [focusField, setFocusField] = useState<{ id: string; token: number } | null>(null);
  // A check of the browser side that stops the send: the focus stays on the pressed button, an assertive line reads the
  // messages once and the blocked fields shake (DESIGN Decisions 145, 146).
  const validation = useValidationFeedback();
  // What the checks of this screen say now, once a send was tried. The line follows the NUMBER of problems while the person fixes the
  // input: it reads what is left when that number changes (nothing for the press itself, nor for a new wording of the same
  // count) and goes empty, silently, when nothing is left.
  const clientProblems = submitted && !serverErrors ? [skuClientError && `SKU: ${skuClientError}`, qtyClientError && `수량: ${qtyClientError}`].filter(Boolean) : [];
  const clientSentence = clientProblems.join(" ");
  const clientCount = clientProblems.length;
  useEffect(() => validation.sync(clientSentence, clientCount), [validation.sync, clientSentence, clientCount]);

  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const checking = state.status === "sending" && state.phase === "recheck";
  // Another tab holds the work ("elsewhere"): the form is locked and the button is quietly disabled, but nothing here says
  // saving, because this tab is not saving.
  const sendingFirst = state.status === "sending" && state.phase !== "recheck";
  const elsewhere = state.status === "elsewhere";
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const unconfirmed = state.status === "unconfirmed" || checking;
  const pendingInfo = state.pending ?? lastPending.current;
  const locked = write.locked || href !== null;
  const denied = kind === "access-denied" ? outcome?.problem?.status : undefined;

  // What the stored request was for, once the screen shows it as unconfirmed.
  const pendingSentAt = pendingInfo?.sentAt;
  const request = useMemo(
    () => (unconfirmed && userId ? pendingRequest(userId, orgId) : null),
    // The stored request changes only when a request is stored or dropped, which moves pendingSentAt or `unconfirmed`.
    [unconfirmed, pendingSentAt, userId, orgId],
  );
  const pendingSku = request && picked && picked.product.id === request.productId ? picked.product.sku : null;

  // A mark of an earlier request lost without a result: shown once, and the mark is gone from the browser at once (D11).
  // Only the mark found when the screen opens: one a result of this visit leaves (a 409 on the one check) waits for the next visit.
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

  // The focus goes to the alert a result puts up (DESIGN: 포커스는 알림). A 400 sends it to the first field instead; the checks of
  // this screen before a send move no focus at all.
  useEffect(() => {
    if (!outcome) return;
    if (["storage-busy", "not-sent", "rejected", "business-conflict", "key-conflict", "unconfirmed"].includes(outcome.classification.kind)) {
      alertRef.current?.focus();
    }
  }, [outcome]);
  useEffect(() => {
    if (focusField) document.getElementById(focusField.id)?.focus();
  }, [focusField]);

  function focusFirst(fieldId: string) {
    setFocusField((previous) => ({ id: fieldId, token: (previous?.token ?? 0) + 1 }));
  }

  // The server confirmed the receipt (the first send or the one check): the note for ERP-S03 and the move.
  function saved(result: WriteOutcome) {
    const receipt = parseReceipt(result.data);
    if (!receipt) {
      // A 2xx the screen cannot read: the server did answer. The list opens on the product when it is known, with no number made up.
      setHref(picked ? receiptDoneHref(orgId, picked.product.sku, picked.product.id) : stockListPath(orgId));
      return;
    }
    try {
      saveReceiptFlash(window.sessionStorage, {
        userId,
        orgId,
        productId: receipt.product.id,
        sku: receipt.product.sku,
        quantity: receipt.quantity,
        available: receipt.balance.available,
        savedAt: Date.now(),
      });
    } catch {
      // No storage: the list still opens on the row, only without the alert.
    }
    setHref(receiptDoneHref(orgId, receipt.product.sku, receipt.product.id));
  }

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const { kind: resultKind } = result.classification;
    if (resultKind === "success") {
      saved(result);
      return;
    }
    if (resultKind === "invalid-input") {
      const errors = readServerErrors(result);
      setServerErrors(errors);
      if (errors?.sku !== undefined) focusFirst(ids.sku);
      else if (errors?.quantity !== undefined) focusFirst(ids.qty);
    }
  }

  // The one path for a send: the first press and [다시 제출] both read the input as it is now, validate it and reset the
  // earlier server messages, so an edit made after a failure goes out.
  async function attempt() {
    if (locked) return;
    setSubmitted(true);
    setServerErrors(null);
    if (!picked || !quantity.ok) {
      // Only an empty required field shakes (Decisions 146). A quantity of 0 or a SKU typed but not picked has its border, its
      // sentence and the announcement, and stays still.
      const empty = [text.trim() === "" && ids.sku, qtyText.trim() === "" && ids.qty].filter((id): id is string => Boolean(id));
      const messages = [!picked && `SKU: ${skuMessage}`, !quantity.ok && `수량: ${quantity.message}`].filter(Boolean);
      validation.fail(messages.join(" "), empty, messages.length);
      return;
    }
    validation.clear();
    handle(await write.submit({ product_id: picked.product.id, quantity: quantity.value }));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt();
  }

  async function recheck() {
    handle(await write.recheck());
  }

  function pick(option: SkuOption) {
    const row = search.balanceOf(option.id);
    setText(option.sku);
    setServerErrors((previous) => (previous ? { ...previous, sku: undefined } : previous));
    if (row) setPicked({ product: row.product, onHand: row.onHand, readAt: search.readAt });
  }

  function changeText(next: string) {
    setText(next);
    setPicked(null);
    setServerErrors((previous) => (previous ? { ...previous, sku: undefined } : previous));
  }

  function changeQuantity(raw: string) {
    setQtyText(cleanQuantityInput(raw));
    setServerErrors((previous) => (previous ? { ...previous, quantity: undefined } : previous));
  }

  // ---- drawing -----------------------------------------------------------------------------------------------------
  if (denied === 403 || denied === 404) {
    return (
      <AccessState
        kind={denied === 403 ? "forbidden" : "not-found"}
        href={stockListPath(orgId)}
        linkLabel="재고 목록으로 돌아가기"
        message="입고 등록은 관리자와 창고 담당만 할 수 있습니다."
      />
    );
  }

  const hasInput = picked !== null || text.trim() !== "" || qtyText.trim() !== "";
  // A stored request waits for its check: leaving loses nothing the person typed that the request does not hold.
  const dirty = hasInput && !unconfirmed;
  const problems = serverProblems(serverErrors, ids);
  const status = state.status;

  return (
    <>
      <DirtyGuard dirty={dirty} leaving={href !== null} summary={receiptLeaveSummary(picked?.product.sku ?? null, qtyText)} />
      <PageHead title="입고 등록" />
      <div className="flex max-w-form flex-col gap-4">
        {lost && (
          <LostRequestAlert
            label={label}
            sentAt={lost.sentAt}
            requestId={lost.requestId}
            advice="재고 이력에서 반영됐는지 확인한 후 다시 등록하세요."
            link={{ href: stockListPath(orgId), label: "재고 이력 보기" }}
            onClose={() => setLost(null)}
          />
        )}
        {status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void attempt()} loading={false} />}
        {status === "settled" && kind === "invalid-input" && problems.length > 0 && (
          <InvalidInputAlert problems={problems} requestId={outcome?.requestId} onGo={focusFirst} />
        )}
        {status === "settled" && kind === "storage-busy" && (
          <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />
        )}
        {status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
        {status === "settled" && (kind === "rejected" || kind === "business-conflict") && (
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
            verb="등록"
            href={stockListPath(orgId)}
            requestId={outcome?.requestId}
            code={outcome?.problem?.code}
            status={outcome?.problem?.status}
          />
        )}
        {unconfirmed && kind !== "key-conflict" && pendingInfo && (
          <PendingReceiptAlert
            place="form"
            alertRef={alertRef}
            sku={pendingSku}
            quantity={request?.quantity ?? null}
            sentAt={pendingInfo.sentAt}
            requestId={pendingInfo.requestId}
            canRecheck={pendingInfo.canRecheck}
            checking={checking}
            notSent={kind === "not-sent"}
            onRecheck={() => void recheck()}
          />
        )}

        <form noValidate onSubmit={submit} aria-busy={sendingFirst || href !== null || undefined} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label htmlFor={ids.sku} className="text-label text-muted">
              SKU <span className="ml-1 font-normal text-subtle">필수</span>
            </label>
            <SkuCombobox
              id={ids.sku}
              text={text}
              onTextChange={changeText}
              picked={picked !== null}
              onPick={pick}
              list={search.list}
              onOpenChange={setListOpen}
              readOnly={locked}
              invalid={Boolean(skuError)}
              describedBy={skuError ? `${ids.skuHelp} ${ids.skuError}` : ids.skuHelp}
              placeholder="SKU 앞부분"
            />
            <p id={ids.skuHelp} className="text-caption text-subtle">
              {picked ? (
                <>
                  {picked.product.name} · 현재 실재고{" "}
                  {unconfirmed ? (
                    <PendingValue lastConfirmed={picked.onHand} state={checking ? "checking" : "unconfirmed"} className="text-caption" />
                  ) : (
                    formatCount(picked.onHand)
                  )}
                  <span className={unconfirmed ? "ml-1" : undefined}>개</span>
                  {" · "}
                  <span className="whitespace-nowrap">
                    <KoreaTime value={picked.readAt} style="list" /> 기준
                  </span>
                </>
              ) : (
                "현재 조직의 SKU만 검색됩니다."
              )}
            </p>
            {skuError && <FieldError id={ids.skuError}>{skuError}</FieldError>}
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor={ids.qty} className="text-label text-muted">
              수량 <span className="ml-1 font-normal text-subtle">필수 · 개</span>
            </label>
            <div data-shake className="relative flex max-w-50 items-center">
              <Input
                id={ids.qty}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                readOnly={locked}
                aria-invalid={qtyError ? true : undefined}
                aria-describedby={qtyError ? ids.qtyError : undefined}
                value={qtyText}
                onChange={(event) => changeQuantity(event.target.value)}
                onBlur={() => {
                  setQtyBlurred(true);
                  setQtyText((current) => formatQuantityInput(current));
                }}
                className="num pr-8"
              />
              <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
                개
              </span>
            </div>
            {qtyError && <FieldError id={ids.qtyError}>{qtyError}</FieldError>}
          </div>

          <div data-bottom-bar className="bottom-bar flex gap-2 max-md:flex-row-reverse">
            <Button
              type="submit"
              variant="primary"
              loading={sendingFirst || href !== null}
              loadingLabel="저장 중"
              disabled={unconfirmed || elsewhere}
              className="min-w-30 max-md:flex-1"
            >
              입고 저장
            </Button>
            <Button asChild>
              <a href={stockListPath(orgId)}>재고로 돌아가기</a>
            </Button>
          </div>
          <p role="status" aria-live="polite" className="sr-only">
            {sendingFirst || href !== null ? "입고를 저장하는 중입니다" : ""}
          </p>
          <ValidationLive announcement={validation.announcement} />
        </form>
      </div>
    </>
  );
}

function serverProblems(errors: ServerErrors | null, ids: { sku: string; qty: string }): InputProblem[] {
  if (!errors) return [];
  const list: InputProblem[] = [];
  if (errors.sku !== undefined) list.push({ label: "SKU", message: errors.sku, fieldId: ids.sku });
  if (errors.quantity !== undefined) list.push({ label: "수량", message: errors.quantity, fieldId: ids.qty });
  for (const message of errors.other) list.push({ label: "입력", message });
  return list;
}
