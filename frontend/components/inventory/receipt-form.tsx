"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { PendingValue } from "@/components/data/pending-value";
import { KoreaTime } from "@/components/data/time";
import { DirtyGuard, leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { SkuPicker, skuPickerWords, type SkuPickerChoice } from "@/components/data/sku-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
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
import { apiFetch } from "@/lib/api";
import { parseReceipt, parseSkuPickerPage, type Product } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import {
  blankAmount,
  cleanPriceInput,
  estimateAmount,
  formatPriceInput,
  formatWon,
  parsePrice,
  parseRequiredPrice,
  priceInputText,
  priceMessages,
  vatCaption,
} from "@/lib/money";
import {
  receiptDoneHref,
  receiptLeaveSummary,
  saveReceiptFlash,
  skuSearchPath,
  stockListPath,
} from "@/lib/inventory";
import { cleanQuantityInput, formatQuantityInput, parseQuantity } from "@/lib/quantity";
import { queryKey, unwrapRead, useQueryScope } from "@/lib/query";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { browserWriteStore } from "@/lib/write-store";
import { PendingReceiptAlert } from "./pending-receipt-alert";

// ERP-S04 입고 등록 (화면정의서 ERP-S04, SB-ERP-S04-1440 and -390, SB-09-1 입력 폐기, SB-09-2 and SB-09-4 쓰기 결과, SB-09-3 접근).
//
// One SKU (a button that opens the SKU picker modal over the organization's products, Decisions 147) and one whole-number
// quantity, then [입고 저장]. After a pick the helper under the button says the name and 「확인 중」 while the screen reads the
// product's balance from the server, then the real stock with the server's time. The write is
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
//
// 매입 단가 and the product's 기본 매입가 (이슈 #84, 2026-12-11 사용자 결정): the field is required, unless the picked product has a default cost.
// Then a pick fills the field with it, the label says 「(선택)」 and the help line names the default. The rule for what is sent is one:
// the field's number goes as `unit_cost`, and an EMPTY field sends none, so the server takes the default cost and stores it with the receipt.
// The estimate follows the same rule (the number in the field, else the default). A fill is replaced by the next pick's default; a number the person
// typed is kept. The amount of a saved receipt is the server's (saved alert), never this estimate.
const label = "입고";

// onHand and asOf are what the modal's page said; the screen reads the product again right after the pick (`useStockCheck`).
type Picked = { product: Product; onHand: number; asOf: string; seq: number; defaultCost: number | null };
type ServerErrors = { sku?: string; quantity?: string; unitCost?: string; other: string[] };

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
    else if (error.field === "/unit_cost" && errors.unitCost === undefined) errors.unitCost = error.message;
    else if (error.field === "/product_id" && errors.sku === undefined) errors.sku = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  // The server's own sentence stands in only when it sent one; with nothing usable no empty item is made.
  if (errors.quantity === undefined && errors.sku === undefined && errors.unitCost === undefined && errors.other.length === 0) {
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
  const ids = {
    sku: useId(),
    skuLabel: useId(),
    skuHelp: useId(),
    skuError: useId(),
    qty: useId(),
    qtyError: useId(),
    cost: useId(),
    costError: useId(),
    costHelp: useId(),
    costEstimate: useId(),
  };

  // ---- the input ---------------------------------------------------------------------------------------------------
  const [picked, setPicked] = useState<Picked | null>(null);
  const [qtyText, setQtyText] = useState("");
  const [qtyBlurred, setQtyBlurred] = useState(false);
  // 1.0 기능 7: the purchase price per unit (whole won; required unless the product has a default cost).
  const [costText, setCostText] = useState("");
  // True once the person typed (or emptied) the field since the last fill: a fill, whether of a pick or of the refreshed read, never replaces it.
  const [costTouched, setCostTouched] = useState(false);
  // The server refused an empty price (400 /unit_cost): this product has no default cost after all, so the field is required again until the next pick.
  const [costRequired, setCostRequired] = useState(false);
  const [costBlurred, setCostBlurred] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  const stock = useStockCheck(picked);

  const quantity = parseQuantity(qtyText);
  // With a default cost an empty field is allowed (value null: the server takes the default); without one it is required.
  // The default cost is the one the post-pick read of the product says (`useStockCheck`); until that read answers (or when it fails) it is the picker page's.
  const defaultCost = costRequired || !picked ? null : (stock.defaultCost === undefined ? picked.defaultCost : stock.defaultCost);
  const costOptional = defaultCost !== null;
  const cost = costOptional ? parsePrice(costText) : parseRequiredPrice(costText, priceMessages.costEmpty);
  // The estimate is worked out here from what is typed (else from the default cost), so it is not the server's number: 「예상 금액」 in text-muted.
  const estimate = estimateAmount(quantity.ok ? quantity.value : null, cost.ok ? (cost.value ?? defaultCost) : null);
  const skuMessage = "SKU를 선택하세요.";
  const skuClientError = submitted && !picked ? skuMessage : null;
  const qtyClientError = (submitted || (qtyBlurred && qtyText !== "")) && !quantity.ok ? quantity.message : null;
  const skuError = serverErrors?.sku ?? skuClientError;
  const qtyError = serverErrors?.quantity ?? qtyClientError;
  const costClientError = (submitted || (costBlurred && costText !== "")) && !cost.ok ? cost.message : null;
  const costError = serverErrors?.unitCost ?? costClientError;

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
  const clientProblems =
    submitted && !serverErrors
      ? [skuClientError && `SKU: ${skuClientError}`, qtyClientError && `수량: ${qtyClientError}`, costClientError && `매입 단가: ${costClientError}`].filter(Boolean)
      : [];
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

  // The post-pick read may say another default cost than the picker's page did: an untouched field follows it (a typed number stays).
  const freshCost = stock.defaultCost;
  useEffect(() => {
    if (freshCost === undefined || costTouched) return;
    setCostText(priceInputText(freshCost));
  }, [freshCost, costTouched]);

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
        // The amount the server worked out (not the estimate of this form).
        ...(receipt.amount !== null ? { amount: receipt.amount } : {}),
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
      else if (errors?.unitCost !== undefined) focusFirst(ids.cost);
      // The server refused an empty price although the screen thought a default cost covered it: show the field as required, not 「(선택)」.
      if (errors?.unitCost !== undefined && costText.trim() === "") setCostRequired(true);
    }
  }

  // The one path for a send: the first press and [다시 제출] both read the input as it is now, validate it and reset the
  // earlier server messages, so an edit made after a failure goes out.
  async function attempt() {
    if (locked) return;
    setSubmitted(true);
    setServerErrors(null);
    if (!picked || !quantity.ok || !cost.ok) {
      // Only an empty required field shakes (Decisions 146). A quantity of 0 has its border, its sentence and the announcement,
      // and stays still. The SKU trigger is empty until something is picked.
      // The price shakes only while it is required (Decisions 146): with a default cost an empty field is not a problem.
      const empty = [!picked && ids.sku, qtyText.trim() === "" && ids.qty, !costOptional && costText.trim() === "" && ids.cost].filter((id): id is string => Boolean(id));
      const messages = [!picked && `SKU: ${skuMessage}`, !quantity.ok && `수량: ${quantity.message}`, !cost.ok && `매입 단가: ${cost.message}`].filter(Boolean);
      validation.fail(messages.join(" "), empty, messages.length);
      return;
    }
    validation.clear();
    // An empty field (only possible with a default cost) sends no unit_cost: the server uses the product's default cost.
    handle(
      await write.submit({
        product_id: picked.product.id,
        quantity: quantity.value,
        ...(cost.value === null ? {} : { unit_cost: cost.value }),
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

  function pick(choice: SkuPickerChoice) {
    setServerErrors((previous) => (previous ? { ...previous, sku: undefined } : previous));
    setPicked((previous) => ({
      product: choice.product,
      onHand: choice.onHand,
      asOf: choice.asOf,
      seq: (previous?.seq ?? 0) + 1,
      defaultCost: choice.defaultCost,
    }));
    setCostRequired(false);
    // The default cost fills an empty field or the fill of the earlier pick; a number the person typed stays.
    if (costText.trim() === "" || !costTouched) {
      setCostText(priceInputText(choice.defaultCost));
      setCostTouched(false);
      setServerErrors((previous) => (previous ? { ...previous, unitCost: undefined } : previous));
    }
  }

  function changeQuantity(raw: string) {
    setQtyText(cleanQuantityInput(raw));
    setServerErrors((previous) => (previous ? { ...previous, quantity: undefined } : previous));
  }

  function changeCost(raw: string) {
    setCostTouched(true);
    setCostText(cleanPriceInput(raw));
    setServerErrors((previous) => (previous ? { ...previous, unitCost: undefined } : previous));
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

  const hasInput = picked !== null || qtyText.trim() !== "" || costText.trim() !== "";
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
            {/* Not a <label for>: a press on it would open the modal. The trigger is named by this text and its own value. */}
            <span id={ids.skuLabel} className="text-label text-muted">
              SKU <span className="ml-1 font-normal text-subtle">필수</span>
            </span>
            <SkuPicker
              id={ids.sku}
              labelId={ids.skuLabel}
              context="receipt"
              value={picked?.product ?? null}
              onPick={pick}
              locked={locked}
              invalid={Boolean(skuError)}
              describedBy={skuError ? `${ids.skuHelp} ${ids.skuError}` : ids.skuHelp}
            />
            <p id={ids.skuHelp} role="status" className="flex min-h-6 flex-wrap items-center gap-x-2 text-caption text-subtle">
              {picked ? (
                <>
                  <span className="text-default [overflow-wrap:anywhere]">{picked.product.name}</span>{" "}
                  <span aria-hidden="true">·</span>{" "}
                  {stock.checking && !unconfirmed ? (
                    <span className="inline-flex items-center gap-1 rounded-xs border border-panel bg-surface-2 px-1 text-label whitespace-nowrap text-muted">
                      <Spinner className="size-2.5" thin />
                      <span className="sr-only">현재 실재고 </span>확인 중
                    </span>
                  ) : (
                    <span>
                      현재 실재고{" "}
                      {unconfirmed ? (
                        <PendingValue lastConfirmed={stock.onHand} state={checking ? "checking" : "unconfirmed"} className="text-caption" />
                      ) : (
                        formatCount(stock.onHand)
                      )}
                      <span className={unconfirmed ? "ml-1" : undefined}>개</span>
                      {" · "}
                      <span className="whitespace-nowrap">
                        <KoreaTime value={stock.asOf} style="list" /> 기준
                      </span>
                    </span>
                  )}
                </>
              ) : (
                skuPickerWords.help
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

          <div className="flex flex-col gap-2">
            <label htmlFor={ids.cost} className="text-label text-muted">
              매입 단가 <span className="ml-1 font-normal text-subtle">{costOptional ? "(선택) · 원" : "필수 · 원"}</span>
            </label>
            <div data-shake className="relative flex max-w-50 items-center">
              <Input
                id={ids.cost}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                readOnly={locked}
                aria-invalid={costError ? true : undefined}
                aria-describedby={[costError ? ids.costError : null, costOptional ? ids.costHelp : null, ids.costEstimate].filter(Boolean).join(" ")}
                value={costText}
                onChange={(event) => changeCost(event.target.value)}
                onBlur={() => {
                  setCostBlurred(true);
                  setCostText((current) => formatPriceInput(current));
                }}
                className="num pr-8"
              />
              <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
                원
              </span>
            </div>
            {costError && <FieldError id={ids.costError}>{costError}</FieldError>}
            {costOptional && (
              <p id={ids.costHelp} className="m-0 text-caption text-subtle">
                {`이 상품의 기본 매입가는 ${formatWon(defaultCost)}입니다. 값을 바꿀 수 있고, 비우면 기본 매입가를 씁니다.`}
              </p>
            )}
            {/* The estimate of what is typed (not saved, so not the server's number): 「예상」 and text-muted, read politely as it changes. */}
            <p id={ids.costEstimate} data-slot="receipt-estimate" role="status" aria-live="polite" className="m-0 flex flex-col gap-1">
              <span className="flex items-baseline gap-3 text-body-strong">
                <span className="text-muted">예상 금액</span>
                <span className="num font-normal text-muted">{estimate === null ? blankAmount : formatWon(estimate)}</span>
              </span>
              <span className="text-caption text-muted">{`수량 × 매입 단가 · ${vatCaption}. 저장하면 서버가 계산한 금액이 이력에 남습니다.`}</span>
            </p>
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

function serverProblems(errors: ServerErrors | null, ids: { sku: string; qty: string; cost: string }): InputProblem[] {
  if (!errors) return [];
  const list: InputProblem[] = [];
  if (errors.sku !== undefined) list.push({ label: "SKU", message: errors.sku, fieldId: ids.sku });
  if (errors.quantity !== undefined) list.push({ label: "수량", message: errors.quantity, fieldId: ids.qty });
  if (errors.unitCost !== undefined) list.push({ label: "매입 단가", message: errors.unitCost, fieldId: ids.cost });
  for (const message of errors.other) list.push({ label: "입력", message });
  return list;
}

// After a pick the screen reads the product's balance again, so "현재 실재고" is what the server says now and not what a page said
// a minute ago. While that read runs the helper says 「확인 중」. A failed read falls back to the numbers and the time of the
// modal's page, which are the server's too. Every pick reads again (the sequence number is in the key).
function useStockCheck(picked: Picked | null) {
  const scope = useQueryScope();
  const productId = picked?.product.id;
  const sku = picked?.product.sku;
  const query = useQuery({
    queryKey: queryKey(scope, "receipt-stock", productId ?? "", picked?.seq ?? 0),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(skuSearchPath(scope.orgId, sku ?? ""), { signal }), parseSkuPickerPage),
    enabled: picked !== null,
    refetchOnWindowFocus: false,
    gcTime: 60_000,
  });
  const row = query.data?.results.find((balance) => balance.product.id === productId);
  return {
    checking: picked !== null && query.isFetching,
    onHand: row?.onHand ?? picked?.onHand ?? 0,
    asOf: row && query.data ? query.data.asOf : (picked?.asOf ?? ""),
    // The default cost as the server says it now (undefined while the read runs or when it failed or found no row).
    defaultCost: row?.defaultCost,
  };
}
