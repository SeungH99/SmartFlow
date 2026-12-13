"use client";

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { AccessState, CsrfAlert } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { DirtyGuard, leaveTo } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { SelectChevron, purchaseOrderKey } from "@/components/purchasing/purchase-order-detail";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import {
  InvalidInputAlert,
  KeyConflictAlert,
  LostRequestAlert,
  NotSentAlert,
  RejectedAlert,
  RequestMeta,
  StorageBusyAlert,
  type InputProblem,
} from "@/components/write-alerts";
import { apiFetch } from "@/lib/api";
import { parsePurchaseOrderDetail, parseReceipt, type PurchaseOrderDetail, type PurchaseOrderLine } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { receiptLeaveSummary } from "@/lib/inventory";
import {
  blankAmount,
  cleanPriceInput,
  estimateAmount,
  formatPriceInput,
  formatWon,
  parsePrice,
  priceInputText,
  vatCaption,
} from "@/lib/money";
import {
  exceedsRemainingMessage,
  purchaseOrderDetailHref,
  purchaseOrderPath,
  remainingHelp,
  savePoReceiptFlash,
  unitCostFilledHelp,
} from "@/lib/purchasing";
import { cleanQuantityInput, formatQuantityInput, parseQuantity } from "@/lib/quantity";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { PendingReceiptAlert } from "./pending-receipt-alert";

// ERP-S04 입고 등록, 발주에서 들어온 모양 (2.0 I-7, SB-ERP-S04-1440-from-po, -from-po-states, -390-from-po, DR-3).
// S16의 [입고 등록]이 쿼리로 발주 id를 넘겨 연다(/receipts/new?purchase_order={id}). 1.0 화면(receipt-form.tsx)과 달리 상품 칸(SKU 선택 모달) 자리에
// 그 발주의 잔량이 남은 품목만 담은 선택 상자(품목이 최대 20개)가 온다. 수량의 기본값은 잔량, 매입 단가의 기본값은 발주 단가다(비우면 서버가 발주 단가를 쓴다).
// 쓰기는 useWrite({ action: "receipt", target: 발주 id }) 하나다: 키, 보관한 요청, 분류, 한 번의 [결과 확인]은 훅이 쥐고, 발주 없는 입고의 보관 요청과 섞이지 않게 target을 발주로 나눈다.
//   saved         서버가 확인했다: 발주 상세로 돌아가 한 번 보이는 성공 알림(sessionStorage 쪽지, 서버 값만)을 남긴다.
//   409 PO_RECEIPT_EXCEEDS_REMAINING  수량 칸 아래에 잔량, 맨 위에 경고 알림(요청 ID, 지원 정보), 발주를 다시 읽어 잔량 도움말이 바뀐다. 입력은 그대로다.
//   409 PO_STATE_CONFLICT             발주가 이제 입고를 받을 수 없다: 알림과 발주를 다시 읽는다.
//   그 밖의 결과(400, CSRF, 503, 응답 없음, 보내지 못함, 키 충돌)는 1.0 입고 화면과 같다.

const label = "입고";
type ServerErrors = { line?: string; quantity?: string; unitCost?: string; other: string[] };
type Exceeded = { kind: "remaining"; remaining: number } | { kind: "state" };

const stateWords: Record<string, string> = {
  DRAFT: "아직 초안이라",
  CLOSED: "잔량을 종료해",
  CANCELLED: "취소돼",
  RECEIVED: "입고가 끝나",
};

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

function readServerErrors(outcome: WriteOutcome): ServerErrors | null {
  const problem = outcome.problem;
  if (!problem || problem.code !== "INVALID_INPUT") return null;
  const errors: ServerErrors = { other: [] };
  for (const error of problem.errors) {
    if (error.field === "/quantity" && errors.quantity === undefined) errors.quantity = error.message;
    else if (error.field === "/unit_cost" && errors.unitCost === undefined) errors.unitCost = error.message;
    else if ((error.field === "/product_id" || error.field === "/purchase_order_line_id") && errors.line === undefined) errors.line = error.message;
    else if (error.message) errors.other.push(error.message);
  }
  if (errors.quantity === undefined && errors.unitCost === undefined && errors.line === undefined && errors.other.length === 0) {
    const fallback = problem.detail || problem.title;
    if (fallback) errors.other.push(fallback);
  }
  return errors;
}

export function PoReceiptForm({ purchaseOrderId }: { purchaseOrderId: string }) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const narrow = useNarrow();
  const ids = {
    line: useId(),
    lineLabel: useId(),
    lineHelp: useId(),
    lineError: useId(),
    qty: useId(),
    qtyHelp: useId(),
    qtyError: useId(),
    cost: useId(),
    costError: useId(),
    costHelp: useId(),
    costEstimate: useId(),
  };

  // ---- 발주를 읽는다 ------------------------------------------------------------------------------------------------
  const query = useQuery({
    queryKey: purchaseOrderKey(scope, purchaseOrderId),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrderPath(orgId, purchaseOrderId), { signal }), parsePurchaseOrderDetail),
    refetchOnWindowFocus: false,
    // 입고 화면은 늘 지금의 잔량을 본다(상세에서 캐시한 값을 쓰지 않는다).
    staleTime: 0,
  });
  const po: PurchaseOrderDetail | undefined = query.data;
  const failure = query.error instanceof ReadError ? query.error : query.isError ? new ReadError("unavailable") : null;
  const receivable = po !== undefined && (po.status === "ORDERED" || po.status === "PARTIALLY_RECEIVED");
  const open: PurchaseOrderLine[] = useMemo(() => (po && receivable ? po.lines.filter((line) => line.remainingQuantity > 0) : []), [po, receivable]);

  // ---- 입력 ---------------------------------------------------------------------------------------------------------
  const [lineId, setLineId] = useState<string>("");
  const [qtyText, setQtyText] = useState("");
  const [qtyTouched, setQtyTouched] = useState(false);
  const [qtyBlurred, setQtyBlurred] = useState(false);
  const [costText, setCostText] = useState("");
  const [costTouched, setCostTouched] = useState(false);
  const [costBlurred, setCostBlurred] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<ServerErrors | null>(null);
  const [exceeded, setExceeded] = useState<Exceeded | null>(null);

  // 고른 품목: 읽기가 끝나면 첫 품목이다. 고른 품목이 사라지면(다른 사람이 다 채웠다) 첫 품목으로 옮긴다.
  const line = open.find((row) => row.id === lineId) ?? open[0] ?? null;
  // 기본값(수량 = 잔량, 단가 = 발주 단가)은 effect로 채우지 않고 입력하지 않은 동안의 표시 값으로 계산한다: 읽기가 끝나는 순간에 입력이 들어와도 섞이지 않는다.
  // 사람이 고친 값(touched)은 그대로 남는다. 저장을 누르면 그때 보이던 값으로 굳힌다(409 뒤 다시 읽어도 입력은 그대로).
  const qtyValue = qtyTouched ? qtyText : line ? formatQuantityInput(String(line.remainingQuantity)) : "";
  const costValue = costTouched ? costText : line ? priceInputText(line.unitCost) : "";

  function choose(row: PurchaseOrderLine) {
    setLineId(row.id);
    setQtyTouched(false);
    setQtyBlurred(false);
    setCostTouched(false);
    setCostBlurred(false);
    setServerErrors(null);
    setExceeded(null);
  }

  const remaining = line?.remainingQuantity ?? 0;
  const quantity = parseQuantity(qtyValue);
  const overRemaining = quantity.ok && line !== null && quantity.value > remaining;
  const qtyClientError =
    (submitted || (qtyBlurred && qtyValue !== "")) && !quantity.ok ? quantity.message : (submitted || qtyBlurred) && overRemaining ? exceedsRemainingMessage(remaining) : null;
  // 서버가 거절한 수량 문장(409의 잔량)은 잔량이 더 줄어든 지금 값으로 다시 쓴다.
  const exceededError = exceeded?.kind === "remaining" && line ? exceedsRemainingMessage(Math.min(exceeded.remaining, remaining)) : null;
  const qtyError = serverErrors?.quantity ?? exceededError ?? qtyClientError;
  const cost = parsePrice(costValue);
  const costClientError = (submitted || (costBlurred && costValue !== "")) && !cost.ok ? cost.message : null;
  const costError = serverErrors?.unitCost ?? costClientError;
  const estimate = estimateAmount(quantity.ok ? quantity.value : null, cost.ok ? (cost.value ?? line?.unitCost ?? null) : null);
  const lineError = serverErrors?.line ?? null;

  // ---- 쓰기 ---------------------------------------------------------------------------------------------------------
  const write = useWrite({ action: "receipt", target: purchaseOrderId });
  const alertRef = useRef<HTMLDivElement>(null);
  const [href, setHref] = useState<string | null>(null);
  const [focusField, setFocusField] = useState<{ id: string; token: number } | null>(null);
  const validation = useValidationFeedback();
  const clientProblems =
    submitted && !serverErrors
      ? [qtyClientError && `수량: ${qtyClientError}`, costClientError && `매입 단가: ${costClientError}`].filter(Boolean)
      : [];
  const clientSentence = clientProblems.join(" ");
  const clientCount = clientProblems.length;
  useEffect(() => validation.sync(clientSentence, clientCount), [validation.sync, clientSentence, clientCount]);

  const state = write.state;
  const outcome = state.outcome;
  const kind = outcome?.classification.kind;
  const checking = state.status === "sending" && state.phase === "recheck";
  const sendingFirst = state.status === "sending" && state.phase !== "recheck";
  const elsewhere = state.status === "elsewhere";
  const lastPending = useRef(state.pending);
  if (state.pending) lastPending.current = state.pending;
  const unconfirmed = state.status === "unconfirmed" || checking;
  const pendingInfo = state.pending ?? lastPending.current;
  const locked = write.locked || href !== null;
  const denied = kind === "access-denied" ? outcome?.problem?.status : undefined;

  const [lost, setLost] = useState<{ sentAt: number; requestId?: string } | null>(null);
  const markerChecked = useRef(false);
  useEffect(() => {
    if (!write.ready || markerChecked.current) return;
    markerChecked.current = true;
    if (!write.marker) return;
    setLost({ sentAt: write.marker.sentAt, requestId: write.marker.requestId });
    write.dismissMarker();
  }, [write.ready, write.marker, write.dismissMarker]);

  useEffect(() => {
    if (href) leaveTo(href);
  }, [href]);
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

  const detailHref = purchaseOrderDetailHref(orgId, purchaseOrderId);

  // 서버가 입고를 확인했다(첫 요청이나 한 번의 확인): 발주 상세에 한 번 보일 쪽지(서버 값)와 이동.
  function saved(result: WriteOutcome) {
    const receipt = parseReceipt(result.data);
    if (receipt && line) {
      const afterRemaining = receipt.purchaseOrder?.line.remainingQuantity ?? Math.max(0, line.remainingQuantity - receipt.quantity);
      try {
        savePoReceiptFlash(window.sessionStorage, {
          userId,
          orgId,
          purchaseOrderId,
          receiptNo: receipt.receiptNo,
          sku: receipt.product.sku,
          quantity: receipt.quantity,
          remaining: afterRemaining,
          status: receipt.purchaseOrder?.status === "RECEIVED" ? "RECEIVED" : "PARTIALLY_RECEIVED",
          savedAt: Date.now(),
        });
      } catch {
        // 저장소가 없으면 발주 상세만 열린다(알림 없이).
      }
    }
    setHref(detailHref);
  }

  function handle(result: WriteOutcome | null) {
    if (!result) return;
    const resultKind = result.classification.kind;
    if (resultKind === "success") {
      saved(result);
      return;
    }
    if (resultKind === "invalid-input") {
      const errors = readServerErrors(result);
      setServerErrors(errors);
      if (errors?.line !== undefined) focusFirst(ids.line);
      else if (errors?.quantity !== undefined) focusFirst(ids.qty);
      else if (errors?.unitCost !== undefined) focusFirst(ids.cost);
      return;
    }
    if (resultKind === "business-conflict") {
      const problem = result.problem;
      if (problem?.code === "PO_RECEIPT_EXCEEDS_REMAINING") {
        setExceeded({ kind: "remaining", remaining: problem.remaining ?? remaining });
        focusFirst(ids.qty);
      } else if (problem?.code === "PO_STATE_CONFLICT") {
        setExceeded({ kind: "state" });
      }
      // 화면은 발주를 다시 읽어 잔량(과 상태)을 서버의 지금 값으로 바꾼다. 입력은 그대로 둔다.
      void query.refetch();
    }
  }

  async function attempt() {
    if (locked || !line) return;
    setSubmitted(true);
    setServerErrors(null);
    setExceeded(null);
    // 보낸 값을 굳힌다: 보내는 동안이나 409 뒤 발주를 다시 읽어도 입력은 그대로 남는다.
    setQtyText(qtyValue);
    setQtyTouched(true);
    setCostText(costValue);
    setCostTouched(true);
    if (!quantity.ok || !cost.ok || overRemaining) {
      const empty = [qtyValue.trim() === "" && ids.qty].filter((id): id is string => Boolean(id));
      const messages = [
        !quantity.ok && `수량: ${quantity.message}`,
        quantity.ok && overRemaining && `수량: ${exceedsRemainingMessage(remaining)}`,
        !cost.ok && `매입 단가: ${cost.message}`,
      ].filter(Boolean);
      validation.fail(messages.join(" "), empty, messages.length);
      if (quantity.ok && overRemaining) focusFirst(ids.qty);
      return;
    }
    validation.clear();
    // 단가를 비우면(값 없음) unit_cost를 보내지 않는다: 서버가 발주 단가를 쓴다.
    handle(
      await write.submit({
        product_id: line.product.id,
        quantity: quantity.value,
        purchase_order_line_id: line.id,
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

  // 결과 미확정 알림이 말할 보관 요청의 내용(고른 품목과 수량).
  const quantityValue = quantity.ok ? quantity.value : null;
  const request = useMemo(() => (line && quantityValue !== null ? { sku: line.product.sku, quantity: quantityValue } : null), [line, quantityValue]);

  // ---- 그리기 -------------------------------------------------------------------------------------------------------
  const backHref = detailHref;
  if (denied === 403 || denied === 404) {
    return <AccessState kind={denied === 403 ? "forbidden" : "not-found"} href={backHref} linkLabel="발주로 돌아가기" message="입고 등록은 관리자와 창고 담당만 할 수 있습니다." />;
  }
  if (failure?.problem?.status === 404 || failure?.problem?.status === 403) {
    return <AccessState kind={failure.problem.status === 404 ? "not-found" : "forbidden"} href={`/o/${encodeURIComponent(orgId)}/purchase-orders`} linkLabel="발주 목록으로 돌아가기" />;
  }

  const hasInput = qtyTouched || costTouched || (line !== null && line.id !== open[0]?.id);
  const dirty = hasInput && !unconfirmed;
  const problems: InputProblem[] = serverErrors
    ? [
        ...(serverErrors.line !== undefined ? [{ label: "발주 품목", message: serverErrors.line, fieldId: ids.line }] : []),
        ...(serverErrors.quantity !== undefined ? [{ label: "수량", message: serverErrors.quantity, fieldId: ids.qty }] : []),
        ...(serverErrors.unitCost !== undefined ? [{ label: "매입 단가", message: serverErrors.unitCost, fieldId: ids.cost }] : []),
        ...serverErrors.other.map((message) => ({ label: "입력", message })),
      ]
    : [];
  const status = state.status;
  const reading = !po && !failure;
  const none = po !== undefined && open.length === 0;

  return (
    <>
      <DirtyGuard dirty={dirty} leaving={href !== null} summary={receiptLeaveSummary(line?.product.sku ?? null, qtyValue)} />
      <PageHead title="입고 등록" />
      <div className="flex max-w-form flex-col gap-4">
        {/* DR-3: 발주에서 들어왔다는 한 줄. 번호는 그 발주(S16)로 돌아가는 링크다. */}
        <p data-slot="po-receipt-origin" className="text-body text-default">
          발주{" "}
          <a href={detailHref} className="font-mono text-mono">
            {po?.poNo ?? "…"}
          </a>
          에서 입고
          {po && <span className="text-muted">{` · ${po.supplier.name}`}</span>}
        </p>

        {lost && (
          <LostRequestAlert
            label={label}
            sentAt={lost.sentAt}
            requestId={lost.requestId}
            advice="발주 상세에서 반영됐는지 확인한 후 다시 등록하세요."
            link={{ href: detailHref, label: "발주로 돌아가기" }}
            onClose={() => setLost(null)}
          />
        )}
        {status === "settled" && kind === "csrf-failed" && <CsrfAlert onResubmit={() => void attempt()} loading={false} />}
        {status === "settled" && kind === "invalid-input" && problems.length > 0 && (
          <InvalidInputAlert problems={problems} requestId={outcome?.requestId} onGo={focusFirst} />
        )}
        {status === "settled" && kind === "business-conflict" && exceeded?.kind === "remaining" && (
          <InlineAlert
            ref={alertRef}
            tone="warning"
            data-slot="po-receipt-conflict"
            title="남은 수량이 줄었습니다"
            meta={<RequestMeta requestId={outcome?.requestId} code={outcome?.problem?.code} status={outcome?.problem?.status} />}
          >
            {`다른 사람이 방금 이 품목을 입고했습니다. 발주 잔량은 ${formatCount(Math.min(exceeded.remaining, remaining))}개입니다. 수량을 확인하고 다시 저장하세요.`}
          </InlineAlert>
        )}
        {status === "settled" && kind === "business-conflict" && exceeded?.kind === "state" && (
          <InlineAlert
            ref={alertRef}
            tone="warning"
            data-slot="po-receipt-conflict"
            title="발주 상태가 바뀌었습니다"
            meta={<RequestMeta requestId={outcome?.requestId} code={outcome?.problem?.code} status={outcome?.problem?.status} />}
          >
            {po && !receivable ? `이 발주는 ${stateWords[po.status] ?? "바뀌어"} 더 입고할 수 없습니다.` : "발주의 상태가 바뀌었습니다. 현재 상태를 다시 읽었습니다."}
          </InlineAlert>
        )}
        {status === "settled" && kind === "storage-busy" && <StorageBusyAlert alertRef={alertRef} label={label} requestId={outcome?.requestId} />}
        {status === "settled" && kind === "not-sent" && <NotSentAlert alertRef={alertRef} label={label} />}
        {status === "settled" && kind === "rejected" && (
          <RejectedAlert alertRef={alertRef} detail={outcome?.problem?.detail} requestId={outcome?.requestId} code={outcome?.problem?.code} status={outcome?.problem?.status} />
        )}
        {(status === "settled" || status === "unconfirmed") && kind === "key-conflict" && (
          <KeyConflictAlert
            alertRef={alertRef}
            label={label}
            verb="등록"
            href={detailHref}
            requestId={outcome?.requestId}
            code={outcome?.problem?.code}
            status={outcome?.problem?.status}
          />
        )}
        {unconfirmed && kind !== "key-conflict" && pendingInfo && (
          <PendingReceiptAlert
            place="form"
            alertRef={alertRef}
            sku={request?.sku ?? null}
            quantity={request?.quantity ?? null}
            sentAt={pendingInfo.sentAt}
            requestId={pendingInfo.requestId}
            canRecheck={pendingInfo.canRecheck}
            checking={checking}
            notSent={kind === "not-sent"}
            onRecheck={() => void recheck()}
          />
        )}

        {failure && !po ? (
          <InlineAlert
            tone="danger"
            title="발주를 불러오지 못했습니다"
            meta={failure.problem?.requestId ? <RequestMeta requestId={failure.problem.requestId} /> : undefined}
            actions={
              <>
                <Button onClick={() => void query.refetch()} loading={query.isFetching} loadingLabel="불러오는 중">
                  다시 불러오기
                </Button>
                <Button asChild>
                  <a href={backHref}>발주로 돌아가기</a>
                </Button>
              </>
            }
          >
            잠시 뒤 다시 시도하세요.
          </InlineAlert>
        ) : none ? (
          <InlineAlert
            tone="info"
            data-slot="po-receipt-none"
            title="입고할 품목이 남지 않았습니다"
            actions={
              <Button asChild>
                <a href={backHref}>발주로 돌아가기</a>
              </Button>
            }
          >
            {receivable || po?.status === "RECEIVED" ? "이 발주의 모든 품목이 입고됐습니다." : `이 발주는 ${stateWords[po?.status ?? ""] ?? "바뀌어"} 더 입고할 수 없습니다.`}
          </InlineAlert>
        ) : (
          <form noValidate onSubmit={submit} aria-busy={reading || sendingFirst || href !== null || undefined} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <label id={ids.lineLabel} htmlFor={ids.line} className="text-label text-muted">
                발주 품목 <span className="ml-1 font-normal text-subtle">필수</span>
              </label>
              {reading ? (
                <Skeleton className="h-9 w-full max-md:h-11" />
              ) : (
                <div className="relative">
                  <select
                    id={ids.line}
                    value={line?.id ?? ""}
                    disabled={locked}
                    aria-invalid={lineError ? true : undefined}
                    aria-describedby={lineError ? `${ids.lineHelp} ${ids.lineError}` : ids.lineHelp}
                    onChange={(event) => {
                      const next = open.find((row) => row.id === event.target.value);
                      if (next) choose(next);
                    }}
                    className="min-h-9 w-full appearance-none rounded-sm border border-control bg-surface-1 pr-8 pl-3 text-body text-default transition-colors hover:border-control-hover focus-visible:border-control-hover focus-visible:focus-ring aria-invalid:border-invalid disabled:border-hairline disabled:bg-canvas disabled:text-disabled pointer-coarse:min-h-11 max-md:min-h-11 max-md:text-panel-title"
                  >
                    {open.map((row) => (
                      <option key={row.id} value={row.id}>
                        {narrow ? `${row.product.sku} · 잔량 ${formatCount(row.remainingQuantity)}` : `${row.product.sku} · ${row.product.name} · 잔량 ${formatCount(row.remainingQuantity)}`}
                      </option>
                    ))}
                  </select>
                  <SelectChevron />
                </div>
              )}
              <p id={ids.lineHelp} className="m-0 text-caption text-subtle">
                잔량이 남은 품목만 보입니다.
              </p>
              {lineError && <FieldError id={ids.lineError}>{lineError}</FieldError>}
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
                  disabled={reading}
                  aria-invalid={qtyError ? true : undefined}
                  aria-describedby={[qtyError ? ids.qtyError : null, line ? ids.qtyHelp : null].filter(Boolean).join(" ") || undefined}
                  value={qtyValue}
                  onChange={(event) => {
                    setQtyTouched(true);
                    setQtyText(cleanQuantityInput(event.target.value));
                    setServerErrors((previous) => (previous ? { ...previous, quantity: undefined } : previous));
                    setExceeded(null);
                  }}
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
              {line && (
                <p id={ids.qtyHelp} className="m-0 text-caption text-subtle max-md:hidden">
                  {remainingHelp(line)}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <label htmlFor={ids.cost} className="text-label text-muted">
                매입 단가 <span className="ml-1 font-normal text-subtle">선택 · 원</span>
              </label>
              <div data-shake className="relative flex max-w-50 items-center">
                <Input
                  id={ids.cost}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  readOnly={locked}
                  disabled={reading}
                  aria-invalid={costError ? true : undefined}
                  aria-describedby={[costError ? ids.costError : null, line ? ids.costHelp : null, ids.costEstimate].filter(Boolean).join(" ")}
                  value={costValue}
                  onChange={(event) => {
                    setCostTouched(true);
                    setCostText(cleanPriceInput(event.target.value));
                    setServerErrors((previous) => (previous ? { ...previous, unitCost: undefined } : previous));
                  }}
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
              {line && (
                <p id={ids.costHelp} className="m-0 text-caption text-subtle">
                  {narrow ? "이 발주의 단가가 채워졌습니다." : unitCostFilledHelp(line.unitCost)}
                </p>
              )}
              {/* 입력한 값으로 계산한 예상(저장 전이라 서버 값이 아니다): 「예상」과 text-muted. */}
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
                disabled={reading || unconfirmed || elsewhere}
                className="min-w-30 max-md:flex-1"
              >
                입고 저장
              </Button>
              <Button asChild>
                <a href={backHref}>발주로 돌아가기</a>
              </Button>
            </div>
            <p role="status" aria-live="polite" className="sr-only">
              {sendingFirst || href !== null ? "입고를 저장하는 중입니다" : ""}
            </p>
            <ValidationLive announcement={validation.announcement} />
          </form>
        )}
      </div>
    </>
  );
}
