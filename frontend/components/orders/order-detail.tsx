"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient, type QueryObserverResult } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { AccessState } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { Quantity } from "@/components/data/quantity";
import { ListError } from "@/components/data/list-states";
import { DirtyGuard } from "@/components/dirty-guard";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KoreaTime } from "@/components/data/time";
import { InvalidInputAlert, RequestMeta, type InputProblem } from "@/components/write-alerts";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, useValidationFeedback } from "@/components/validation-feedback";
import { apiFetch, type Problem } from "@/lib/api";
import { ordersPath } from "@/lib/auth";
import { parseOrderDetail, parseStockBalancePage, type CustomerRef, type OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, referenceSearchPath } from "@/lib/inventory";
import { blankAmount, formatWon, priceMessages, vatCaption } from "@/lib/money";
import {
  clientLineErrors,
  isDraftChanged,
  lineProblemList,
  lineProblemSentence,
  linesFromOrder,
  excessRowCount,
  inactiveMessage,
  inactiveRows,
  missingPriceRows,
  externalOrderNoTooLong,
  externalOrderNoTooLongMessage,
  normalizeExternalOrderNo,
  serverLineProblems,
  splitCustomerError,
  splitExternalOrderNoError,
  shortageMessage,
  shortageRows,
  updateRequestBody,
  activeLines,
  visibleLineErrors,
  type DraftLine,
  type MissingPriceRow,
  type ServerLineProblems,
  type Shortage,
} from "@/lib/order-lines";
import {
  awaitingShipOrdersHref,
  canCreateOrder,
  draftLeaveSummary,
  orderBackHref,
  orderDetailHref,
  orderPath,
  ordersListHref,
  peekOrderReturn,
  takeDraftFlash,
} from "@/lib/orders";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { useWrite, type WriteOutcome } from "@/lib/use-write";
import { remainingTotal, shipmentTotal, type shipRequestBody } from "@/lib/ship";
import { useCloseRemaining } from "./close-remaining";
import { useReturnOrder } from "./return-order";
import { LinesEditor, type LinesEditorHandle } from "./lines-editor";
import { OrderCustomerField, OrderCustomerLine } from "./order-customer-field";
import { OrderExternalNoField, OrderExternalNoLine, OrderHeaderFields } from "./order-external-no-field";
import { DraftSavedAlert } from "./draft-saved-alert";
import { OrderHistory, orderHistoryKey } from "./order-history";
import { useArrivalToast } from "./arrival-toast";
import { useOrderLifecycle } from "./order-lifecycle";
import { orderWriteLabels, WriteAlerts } from "./order-write-alerts";
import { OrderRecords } from "./order-records";
import { ShipDialog, type ShipConflictNotice } from "./ship-dialog";
import { InactiveProductAlert, MissingPriceAlert, ShipShortageAlert, ShortageAlert } from "./shortage-table";

// ERP-S07 주문 상세·수정 (화면정의서 ERP-S07, SB-ERP-S07-1440-draft-unsaved / -draft-saved / -confirmed / -shipped / -409 and -390,
// SB-09-1 number 4 수정 취소 확인, SB-09-2 and SB-09-4 쓰기 결과, SB-09-3 접근). One page for the three states of an order:
//   DRAFT      ADMIN and SALES: the S06 lines editor on the saved lines, [초안 저장] (PATCH with the version that was read),
//              [주문 확정] (POST confirm with the version of the last saved order) and [수정 취소]. Edits that are not saved block
//              [주문 확정] at every width and [초안 저장] is the accent (Q9; the sheets). WAREHOUSE sees the lines as text.
//   CONFIRMED  ADMIN과 WAREHOUSE: [출고]가 ERP-S08 대화상자(ShipDialog)를 연다. 대화상자는 주문을 다시 읽고 그 읽기의 `version`과 품목별 출고 수량을
//              보낸다. 돌아온 결과(성공, 상태 충돌, 결과 미확정, 오류)는 이 페이지가 그리고, 포커스는 제목이나 알림으로 간다
//              (SB-09-2, 9-4, DESIGN Dialog 포커스).
//   PARTIALLY_SHIPPED (일부 출고, 2.0 I-4) ADMIN과 WAREHOUSE: 주 동작은 [남은 수량 출고](같은 ShipDialog)이고 보조 [잔량 취소](useCloseRemaining)가 남은 예약을 풀고 CLOSED로 끝낸다.
//   SHIPPED    state, shipment records and history, no action.
//   CLOSED     (종결) state, shipment records (with the 「잔량 취소」 line) and history, no action except [반품 등록] (2.0 I-5: 이미 출고한 만큼은 반품할 수 있다).
// The order and its history are two reads: when only the history fails, the status and the lines stay and the history area has its
// own retry (OrderHistory). A 404 (or an order outside the organization) is the access state with nothing of the order on it.
// Every number on the page is the server's: after a save or a confirm the page reads the order and its history again.

const label = orderWriteLabels;

// 출고(ERP-S08)가 보낸 본문: version과, 수량이 잔량 전부가 아닐 때만 lines.
type ShipBody = ReturnType<typeof shipRequestBody>;

// 출고 직후의 알림이 말하는 것(SB-ERP-S07-1440-partial, -shipped): 일부 출고(n개를 출고, 나머지 m개 예약 유지), 남은 수량 출고(출고 완료가 됐다, 이번에 낸 품목),
// 처음부터 전량 출고. 서버가 돌려준 주문의 마지막 출고 건과 품목의 출고 누계에서 만든다. `status`는 그 출고가 만든 상태다.
type ShippedNote = {
  status: "PARTIALLY_SHIPPED" | "SHIPPED";
  mode: "partial" | "rest" | "all";
  total: number;
  rest: number;
  last: { sku: string; quantity: number }[];
};

function shippedNoteOf(order: Order): ShippedNote {
  const last = order.shipments[order.shipments.length - 1];
  const items = (last?.lines ?? []).map((line) => ({ sku: line.product.sku, quantity: line.quantity }));
  const total = last ? shipmentTotal(last.lines) : 0;
  if (order.status === "PARTIALLY_SHIPPED") {
    const rest = remainingTotal(order.lines.map((line) => ({ quantity: line.quantity, shipped: line.shippedQuantity })));
    return { status: "PARTIALLY_SHIPPED", mode: "partial", total, rest, last: items };
  }
  return { status: "SHIPPED", mode: order.shipments.length > 1 ? "rest" : "all", total, rest: 0, last: items };
}

// 409 ORDER_STATE_CONFLICT인데 주문이 아직 출고할 수 있는 상태다: 다른 사람이 먼저 출고해(또는 같은 주문을 고쳐) 버전만 달라졌다. 잔량이 달라졌을 수 있다.
function stillShippable(problem: Problem | undefined): boolean {
  if (problem?.code !== "ORDER_STATE_CONFLICT" || !problem.stateConflict) return false;
  return problem.stateConflict.currentStatus === "CONFIRMED" || problem.stateConflict.currentStatus === "PARTIALLY_SHIPPED";
}
// The summary link of the customer field (goTo moves the focus to the trigger).
const customerLink = "customer";
// The summary link of the original order number field (goTo moves the focus to the input).
const externalLink = "external-order-no";
// 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: the sentence the field shows (SB-ERP-S06-1440-external 3번; ERP-S07 draft uses the same field).
const externalTakenMessage = "이미 등록된 원본 주문번호입니다";
const wideBar = "flex items-center gap-2";

export const orderKey = (scope: { userId: string; orgId: string }, orderId: string) => queryKey(scope, "order", orderId);

export function OrderDetail({ orderId }: { orderId: string }) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const detail = useQuery({
    queryKey: orderKey(scope, orderId),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(orderPath(orgId, orderId), { signal }), parseOrderDetail),
  });

  const order = detail.data;
  const error = detail.error instanceof ReadError ? detail.error : null;
  const missing = !order && error?.kind === "problem" && (error.problem?.status === 404 || error.problem?.code === "NOT_FOUND");
  const listHref = ordersPath(organization);

  if (missing) {
    return <AccessState kind="not-found" href={listHref} linkLabel="주문 목록으로 돌아가기" />;
  }

  if (!order) {
    if (detail.isError) {
      return (
        <div className="flex min-w-0 max-w-items flex-col gap-6">
          <a
            href={listHref}
            className="inline-flex min-h-5.5 items-center gap-1 self-start text-caption pointer-coarse:min-h-11 max-md:min-h-11"
          >
            <Icon icon={ArrowLeft} />
            주문 목록
          </a>
          <h1 id="page-title" tabIndex={-1} className="text-page-title text-strong">
            주문 상세
          </h1>
          <ListError
            title="주문 상세를 불러오지 못했습니다"
            description={readFailureCause(error?.kind ?? "unavailable")}
            error={detail.error}
            occurredAt={detail.errorUpdatedAt || undefined}
            onRetry={() => void detail.refetch()}
            retrying={detail.isFetching}
          />
        </div>
      );
    }
    return (
      <div className="flex min-w-0 max-w-items flex-col gap-6" data-slot="order-detail-loading">
        <SkeletonGroup label="주문을 불러오는 중입니다" className="grid gap-4">
          <Skeleton className="w-20" />
          <Skeleton className="h-6 w-72" />
          <Skeleton className="w-56" />
          <Skeleton className="h-36 w-full" />
        </SkeletonGroup>
      </div>
    );
  }

  return (
    <OrderView
      key={order.id}
      order={order}
      orgId={orgId}
      userId={userId}
      orderId={orderId}
      refreshOrder={() => detail.refetch()}
    />
  );
}

// ---- the loaded order --------------------------------------------------------------------------------------------------

type ConflictState = {
  current: { status: Order["status"]; version: number };
  label: string;
  requestId?: string;
  droppedEdits: boolean;
  // The read that follows a conflict failed: the page still shows the order it had, and the person's edits stay. [다시 시도] reads again.
  stale: boolean;
  retry: { problem: Problem | undefined; which: "save" | "confirm" | "ship" };
};
type ShortageState = { rows: readonly Shortage[]; requestId?: string; code?: string; status?: number };
// 409 PRODUCT_INACTIVE: the SKUs of the products that are switched off (1.0 계획 D3, SB-ERP-S07-1440-inactive).
type InactiveState = { skus: readonly string[]; requestId?: string; code?: string; status?: number };
// 409 UNIT_PRICE_REQUIRED (1.0 기능 7): the lines without a unit price that the server named (SB-ERP-S07-1440-price-error).
type MissingPriceState = { rows: readonly MissingPriceRow[]; requestId?: string; code?: string; status?: number };

function useDetailLinks(orgId: string, userId: string, orderNo: string, fallback: string) {
  // The way back keeps the list's filter: the note the list left when this order was opened (ERP-S05).
  const [href, setHref] = useState(fallback);
  useEffect(() => {
    try {
      const note = peekOrderReturn(window.sessionStorage, { userId, orgId, now: Date.now(), orderNo });
      if (note) setHref(orderBackHref(ordersListHref(orgId), note));
    } catch {
      // No storage: the plain list.
    }
  }, [orgId, userId, orderNo]);
  return href;
}

function OrderView({
  order,
  orgId,
  userId,
  orderId,
  refreshOrder,
}: {
  order: Order;
  orgId: string;
  userId: string;
  orderId: string;
  refreshOrder: () => Promise<QueryObserverResult<Order>>;
}) {
  const { organization } = useShell();
  const role = organization.role;
  const scope = useQueryScope();
  const client = useQueryClient();
  const narrow = useNarrow();
  const editor = useRef<LinesEditorHandle>(null);
  const backHref = useDetailLinks(orgId, userId, order.orderNo, ordersPath(organization));

  const editable = order.status === "DRAFT" && canCreateOrder(role);
  const canShip = (order.status === "CONFIRMED" || order.status === "PARTIALLY_SHIPPED") && (role === "ADMIN" || role === "WAREHOUSE");

  // ---- the reference sellable numbers (판매 가능 (참고)): read every time the page opens, again by [재고 다시 읽기] -----------
  const refQueries = useQueries({
    queries: (editable ? order.lines : []).map((line) => ({
      queryKey: queryKey(scope, "order-line-stock", line.product.id),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        unwrapRead(await apiFetch(referenceSearchPath(orgId, line.product.sku), { signal }), parseStockBalancePage),
      // Read when the page opens (and by [재고 다시 읽기]), not again on a window focus.
      refetchOnMount: "always" as const,
      refetchOnWindowFocus: false,
    })),
  });
  const references: Record<string, number> = {};
  // Products the reference read says are switched off: the line says so before any confirm (the server refuses it with PRODUCT_INACTIVE).
  const switchedOff = new Set<string>();
  (editable ? order.lines : []).forEach((line, index) => {
    const found = refQueries[index]?.data?.results.find((balance) => balance.product.id === line.product.id);
    if (found) references[line.product.id] = found.available;
    if (found && !found.isActive) switchedOff.add(line.product.id);
  });
  const [rereading, setRereading] = useState(false);

  // ---- 출고 확인(ERP-S08)의 판매 가능 (참고): 대화상자를 열 때 읽는다(같은 쿼리 키라 초안의 읽기와 캐시를 나눈다) ---------------------------
  const [shipOpen, setShipOpen] = useState(false);
  const shipRefQueries = useQueries({
    queries: (canShip ? order.lines : []).map((line) => ({
      queryKey: queryKey(scope, "order-line-stock", line.product.id),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        unwrapRead(await apiFetch(referenceSearchPath(orgId, line.product.sku), { signal }), parseStockBalancePage),
      enabled: shipOpen,
      refetchOnMount: "always" as const,
      refetchOnWindowFocus: false,
    })),
  });
  const shipAvailable: Record<string, number | undefined> = {};
  (canShip ? order.lines : []).forEach((line, index) => {
    shipAvailable[line.product.id] = shipRefQueries[index]?.data?.results.find((balance) => balance.product.id === line.product.id)?.available;
  });

  // ---- the lines being edited ---------------------------------------------------------------------------------------
  const [lines, setLines] = useState<DraftLine[]>(() => linesFromOrder(order.lines));
  const linesRef = useRef(lines);
  linesRef.current = lines;
  // 1.0 기능 4: the customer the draft will be saved with (the saved order's own until the person picks or clears one).
  const [customer, setCustomer] = useState<CustomerRef | null>(order.customer);
  const customerRef = useRef(customer);
  customerRef.current = customer;
  const customerTriggerId = useId();
  // The server's sentence about the customer (400 /customer_id). A pick, a clear or a re-seed takes it away.
  const [customerError, setCustomerError] = useState<string | null>(null);
  function pickCustomer(next: CustomerRef | null) {
    setCustomer(next);
    setCustomerError(null);
  }
  // The customer id of the order as it was last seeded: a pick or a clear that differs from it is an unsaved edit.
  const baseCustomerId = useRef(order.customer?.id ?? null);
  // 2.0 I-1: the original order number the draft will be saved with (typed as is; the saved order's own until the person edits it).
  const [externalOrderNo, setExternalOrderNo] = useState(order.externalOrderNo ?? "");
  const externalRef = useRef(externalOrderNo);
  externalRef.current = externalOrderNo;
  const externalInputId = useId();
  // The server's sentence about the number: a 400 (/external_order_no) or the 409 that names the order that has it. Typing, a re-seed takes it away.
  const [externalError, setExternalError] = useState<string | null>(null);
  const [existingOrder, setExistingOrder] = useState<{ id: string; orderNo: string } | null>(null);
  function typeExternalOrderNo(next: string) {
    setExternalOrderNo(next);
    // Over the limit is told while typing (the field does not cut the text); any server sentence goes away.
    setExternalError(externalOrderNoTooLong(next) ? externalOrderNoTooLongMessage : null);
    setExistingOrder(null);
  }
  // The number of the order as it was last seeded (trimmed, null for none): a text that differs from it is an unsaved edit.
  const baseExternalOrderNo = useRef<string | null>(order.externalOrderNo);
  // The version the edits are based on: the saved order they were read from (a conflict drops the edits and takes the latest).
  const baseVersion = useRef(order.version);
  const reseedNext = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [touchedPrices, setTouchedPrices] = useState<ReadonlySet<string>>(() => new Set());
  const [server, setServer] = useState<ServerLineProblems | null>(null);
  const [shortage, setShortage] = useState<ShortageState | null>(null);
  const [inactive, setInactive] = useState<InactiveState | null>(null);
  const [missingPrice, setMissingPrice] = useState<MissingPriceState | null>(null);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [confirmedNote, setConfirmedNote] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  function resetMarks() {
    setSubmitted(false);
    setTouched(new Set());
    setTouchedPrices(new Set());
    setServer(null);
    setShortage(null);
    setInactive(null);
    setMissingPrice(null);
    setCleared(new Set());
  }

  function seed(from: Order) {
    setLines(linesFromOrder(from.lines, references));
    setCustomer(from.customer);
    setCustomerError(null);
    baseCustomerId.current = from.customer?.id ?? null;
    setExternalOrderNo(from.externalOrderNo ?? "");
    setExternalError(null);
    setExistingOrder(null);
    baseExternalOrderNo.current = from.externalOrderNo;
    baseVersion.current = from.version;
    reseedNext.current = false;
    resetMarks();
  }

  // The saved order moved (a save, a confirm, another tab) and nothing is edited: take it. Edits are never replaced by a read.
  useEffect(() => {
    if (!editable) return;
    if (
      reseedNext.current ||
      (order.version !== baseVersion.current &&
        !isDraftChanged(linesRef.current) &&
        (customerRef.current?.id ?? null) === baseCustomerId.current &&
        normalizeExternalOrderNo(externalRef.current) === baseExternalOrderNo.current)
    ) {
      seed(order);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order]);

  // The reference numbers read after the lines were made: put them on the saved lines. An added line keeps the number its search gave.
  const editorLines = lines.map((line) => (references[line.productId] !== undefined ? { ...line, available: references[line.productId] } : line));
  const customerChanged = editable && (customer?.id ?? null) !== (order.customer?.id ?? null);
  const externalChanged = editable && normalizeExternalOrderNo(externalOrderNo) !== order.externalOrderNo;
  const dirty = editable && (isDraftChanged(lines) || customerChanged || externalChanged);
  const shownCount = activeLines(lines).length;

  function editedLine(key: string) {
    setCleared((previous) => new Set(previous).add(key));
    setServer((previous) => {
      if (!previous || (previous.rows[key] === undefined && previous.prices[key] === undefined)) return previous;
      const rows = { ...previous.rows };
      delete rows[key];
      const prices = { ...previous.prices };
      delete prices[key];
      return { ...previous, rows, prices };
    });
  }

  function changeLines(next: DraftLine[]) {
    if (activeLines(next).length !== activeLines(lines).length) {
      setServer((previous) => (previous && previous.list ? { ...previous, list: null } : previous));
    }
    setLines(next);
  }

  // ---- the writes ---------------------------------------------------------------------------------------------------
  const update = useWrite({ action: "draft-update", target: orderId });
  // The screen's own check before [초안 저장] sends: no focus moves, an assertive line reads the problems once, the blocked fields
  // shake (DESIGN Decisions 145, 146).
  const validation = useValidationFeedback();
  const confirm = useWrite({ action: "confirm", target: orderId, readOrder: () => apiFetch(orderPath(orgId, orderId)) });
  // 출고(ERP-S08): 쓰기는 대화상자의 버튼이 보내지만 이 페이지가 쥔다. 대화상자를 닫아도 응답한 결과가 페이지에 남는다.
  const ship = useWrite({ action: "ship", target: orderId, readOrder: () => apiFetch(orderPath(orgId, orderId)) });
  const shipOpenRef = useRef(false);
  shipOpenRef.current = shipOpen;
  // 출고 직후의 알림: 이번 출고 건(부분이면 나머지 수량)을 담는다. 서버가 돌려준 주문에서 만든다(화면이 합을 새로 만들지 않는다).
  const [shippedNote, setShippedNote] = useState<ShippedNote | null>(null);
  // 다른 사람이 먼저 출고했다는 서버의 답(409): 출고 확인 대화상자가 열린 채 주문을 다시 읽고 알림을 보인다.
  const [shipConflict, setShipConflict] = useState<ShipConflictNotice | null>(null);
  const shipConflictToken = useRef(0);
  const [shipShortage, setShipShortage] = useState<ShortageState | null>(null);
  // 대화상자의 최신 읽기가 404나 403이라 주문이나 그 권한이 사라졌다.
  const [accessLost, setAccessLost] = useState<403 | 404 | null>(null);
  const shipAlert = useRef<HTMLDivElement>(null);
  const shipResults = useRef<HTMLDivElement>(null);
  const shipButton = useRef<HTMLButtonElement>(null);
  // 대화상자가 닫힌 뒤 포커스가 갈 곳: 버튼([취소], Esc), 제목(성공), 결과가 올린 알림.
  const closeTarget = useRef<"button" | "title" | "alert">("button");
  // 마지막 [출고]가 보낸 본문(version과 선택 lines). CSRF 실패 뒤 [다시 제출]에 쓴다.
  const lastShipBody = useRef<ShipBody | null>(null);
  // 확정 취소, 초안 삭제, 다시 작성(1.0 기능 1). 버튼, 알림, 대화상자는 이 훅이 주고 아래에서 자리에 놓는다.
  const lifecycle = useOrderLifecycle({
    order,
    orgId,
    userId,
    orderId,
    role,
    organizationName: organization.name,
    backHref,
    refreshOrder,
    takeServerOrder,
    focusTitle,
    keyConflictHref: orderDetailHref(orgId, orderId),
    // 이 주문의 저장, 확정, 출고가 날아가는 중이거나 결과를 모른다(locked가 둘 다 뜻한다).
    otherWriteHeld: update.locked || confirm.locked || ship.locked,
    shownLineCount: editable ? shownCount : order.lines.length,
    onStart: () => {
      setFlash(null);
      setConfirmedNote(false);
      setConflict(null);
      setShortage(null);
      setShipShortage(null);
      setShippedNote(null);
    },
  });
  // 잔량 취소(2.0 I-4): PARTIALLY_SHIPPED 주문의 남은 예약을 풀고 종결한다(ADMIN, WAREHOUSE). 버튼, 알림, 대화상자는 이 훅이 주고 아래에서 자리에 놓는다.
  const closing = useCloseRemaining({
    order,
    orgId,
    orderId,
    role,
    refreshOrder,
    takeServerOrder,
    keyConflictHref: orderDetailHref(orgId, orderId),
    otherWriteHeld: update.locked || confirm.locked || ship.locked || lifecycle.holdsOrder,
    onStart: () => {
      setFlash(null);
      setConfirmedNote(false);
      setConflict(null);
      setShortage(null);
      setShipShortage(null);
      setShippedNote(null);
    },
  });
  // 반품 등록(2.0 I-5, ERP-S17): 출고된 주문(SHIPPED, PARTIALLY_SHIPPED, CLOSED)에서 출고한 만큼을 실재고로 되돌린다(ADMIN, WAREHOUSE). 버튼, 알림, 대화상자는 이 훅이 주고 아래에서 자리에 놓는다.
  const returning = useReturnOrder({
    order,
    orgId,
    orderId,
    role,
    refreshOrder,
    takeServerOrder,
    keyConflictHref: orderDetailHref(orgId, orderId),
    otherWriteHeld: update.locked || confirm.locked || ship.locked || lifecycle.holdsOrder || closing.holdsOrder,
    onStart: () => {
      setFlash(null);
      setConfirmedNote(false);
      setConflict(null);
      setShortage(null);
      setShipShortage(null);
      setShippedNote(null);
    },
  });
  // 새 초안 상세로 오면(다시 작성) 이전 화면이 남긴 토스트를 한 번 알린다.
  useArrivalToast(userId, orgId);
  const updateAlert = useRef<HTMLDivElement>(null);
  const confirmAlert = useRef<HTMLDivElement>(null);
  const conflictAlert = useRef<HTMLDivElement>(null);
  const shortageAlert = useRef<HTMLDivElement>(null);
  const successAlert = useRef<HTMLDivElement>(null);
  const lastTry = useRef<"save" | "confirm">("save");

  const updateState = update.state;
  const confirmState = confirm.state;
  const updateKind = updateState.outcome?.classification.kind;
  const confirmKind = confirmState.outcome?.classification.kind;
  const updateChecking = updateState.status === "sending" && updateState.phase === "recheck";
  const confirmChecking = confirmState.status === "sending" && confirmState.phase === "recheck";
  const updateSending = updateState.status === "sending" && !updateChecking;
  const confirmSending = confirmState.status === "sending" && !confirmChecking;
  const updateUnconfirmed = updateState.status === "unconfirmed" || updateChecking;
  const confirmUnconfirmed = confirmState.status === "unconfirmed" || confirmChecking;
  const lastUpdatePending = useRef(updateState.pending);
  if (updateState.pending) lastUpdatePending.current = updateState.pending;
  const lastConfirmPending = useRef(confirmState.pending);
  if (confirmState.pending) lastConfirmPending.current = confirmState.pending;
  const updatePending = updateState.pending ?? lastUpdatePending.current;
  const confirmPending = confirmState.pending ?? lastConfirmPending.current;

  const shipState = ship.state;
  const shipKind = shipState.outcome?.classification.kind;
  const shipChecking = shipState.status === "sending" && shipState.phase === "recheck";
  const shipSending = shipState.status === "sending" && !shipChecking;
  const shipUnconfirmed = shipState.status === "unconfirmed" || shipChecking;
  const lastShipPending = useRef(shipState.pending);
  if (shipState.pending) lastShipPending.current = shipState.pending;
  const shipPending = shipState.pending ?? lastShipPending.current;
  // 결과를 모르는 요청(또는 다른 탭의 작업)은 이 주문의 [출고]를 막는다. 요청이 날아가는 중이면 버튼이 기록 중으로 막힌다.
  const shipHeld = (ship.locked && !shipSending) || lifecycle.holdsOrder || closing.holdsOrder || returning.holdsOrder;

  // A send of one action holds the other until it has an answer; an unconfirmed one holds only its own action (and a save of unknown
  // result also holds [주문 확정]: the latest saved version is not known).
  // An unconfirmed confirm holds the whole order (PendingOrderAlert: 「결과를 확인할 때까지 이 주문은 고칠 수 없습니다」): the editor
  // and [초안 저장] too, since the saved version a confirm may have used is not known.
  const confirmUnknown = confirm.locked || confirmUnconfirmed;
  const saveHeld = update.locked || confirmSending || confirmUnknown || lifecycle.holdsOrder;
  const confirmHeld = confirm.locked || updateSending || updateUnconfirmed || update.locked || lifecycle.holdsOrder;
  const editorLocked = update.locked || confirmSending || confirmUnknown || lifecycle.holdsOrder || !editable;

  const deniedByShip = accessLost !== null || shipKind === "access-denied";
  const denied =
    accessLost ??
    lifecycle.denied?.status ??
    closing.denied?.status ??
    returning.denied?.status ??
    (updateKind === "access-denied" ? updateState.outcome?.problem?.status
    : confirmKind === "access-denied" ? confirmState.outcome?.problem?.status
    : shipKind === "access-denied" ? shipState.outcome?.problem?.status
    : undefined);

  // The one-time note of a draft saved on ERP-S06 (the order id is the note's): taken once, on arrival.
  const flashTaken = useRef(false);
  useEffect(() => {
    if (flashTaken.current) return;
    flashTaken.current = true;
    try {
      const note = takeDraftFlash(window.sessionStorage, { userId, orgId, now: Date.now(), orderId });
      if (note) setFlash(note.orderNo);
    } catch {
      // No storage: no alert.
    }
  }, [userId, orgId, orderId]);

  // The focus goes to the alert a result puts up (DESIGN: 포커스는 알림). 400 goes to the first problem; a conflict waits for the read.
  useEffect(() => {
    if (!updateState.outcome) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(updateState.outcome.classification.kind)) {
      updateAlert.current?.focus();
    }
  }, [updateState.outcome]);
  useEffect(() => {
    if (!confirmState.outcome) return;
    if (["storage-busy", "not-sent", "rejected", "key-conflict", "unconfirmed"].includes(confirmState.outcome.classification.kind)) {
      confirmAlert.current?.focus();
    }
  }, [confirmState.outcome]);
  // 출고 결과: 성공이 아닌 모든 결과에서 알림이 포커스를 받는다. 대화상자가 아직 열려 있으면 대화상자가 포커스를 쥐고 있으므로
  // 닫힌 뒤 페이지가 옮긴다(afterShipClose). 상태 충돌과 재고 부족은 각자의 알림이 포커스를 받는다.
  useEffect(() => {
    if (!shipState.outcome || shipOpenRef.current) return;
    if (shipState.outcome.classification.kind !== "success") {
      (shipAlert.current ?? shipResults.current?.querySelector<HTMLElement>("[role=alert]"))?.focus();
    }
  }, [shipState.outcome]);
  useEffect(() => {
    if (shipShortage && !shipOpenRef.current) shipAlert.current?.focus();
  }, [shipShortage]);
  // 결과를 모르는 요청(페이지를 열 때 브라우저 저장소에서 찾은 것 포함)은 대화상자 아래가 아니라 페이지에 보인다.
  useEffect(() => {
    if (shipOpen && shipState.status === "unconfirmed") {
      closeTarget.current = "alert";
      setShipOpen(false);
    }
  }, [shipOpen, shipState.status]);
  useEffect(() => {
    if (shortage) shortageAlert.current?.focus();
  }, [shortage]);
  useEffect(() => {
    if (inactive) shortageAlert.current?.focus();
  }, [inactive]);
  // 409 UNIT_PRICE_REQUIRED: the focus goes to the unit price of the first named line (SB-ERP-S07-1440-price-error number 2).
  useEffect(() => {
    if (!missingPrice) return;
    const first = missingPriceRows(linesRef.current, missingPrice.rows)[0];
    if (first) editor.current?.focusPrice(first);
    else shortageAlert.current?.focus();
  }, [missingPrice]);
  useEffect(() => {
    if (conflict) (conflictAlert.current ?? document.getElementById("page-title"))?.focus();
  }, [conflict]);
  // The note shows once the page has read the confirmed order (the alert is not drawn over a draft), so the focus waits for it.
  // 확정 직후의 알림은 확정된(또는 그 뒤 출고된) 주문에만 보인다. 그 사이 다른 사람이 취소했으면 취소됨 상태만 보인다.
  const confirmedShown =
    confirmedNote && (order.status === "CONFIRMED" || order.status === "PARTIALLY_SHIPPED" || order.status === "SHIPPED" || order.status === "CLOSED");
  // 출고 직후의 알림은 그 출고가 만든 상태에서만 보인다(그 사이 다른 사람이 더 출고하거나 종결했으면 지금 상태가 알림과 다르다).
  const shippedShown = shippedNote !== null && order.status === shippedNote.status;
  useEffect(() => {
    if (confirmedShown) successAlert.current?.focus();
  }, [confirmedShown]);

  function focusTitle() {
    document.getElementById("page-title")?.focus();
  }

  function goTo(target: string | null) {
    if (target === null) return;
    if (target === "list") editor.current?.focusSearch();
    else if (target === customerLink) document.getElementById(customerTriggerId)?.focus();
    else if (target === externalLink) document.getElementById(externalInputId)?.focus();
    else if (target.startsWith("price:")) editor.current?.focusPrice(target.slice("price:".length));
    else editor.current?.focusQuantity(target);
  }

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

  // The server answered with the order (or the check read it): put it in the cache and read the order and its history again, so
  // the version, the status and the history on screen are the server's.
  async function takeServerOrder(data: unknown) {
    const parsed = parseOrderDetail(data);
    if (parsed) client.setQueryData(orderKey(scope, orderId), parsed);
    void client.invalidateQueries({ queryKey: orderHistoryKey(scope, orderId) });
    await refreshOrder();
  }

  // A conflict names the order as it is now. The page reads it again and shows it: the form takes the latest lines and the local
  // edits are dropped (user decision 2026-12-08), so no later save is sent on top of the latest version with old edits.
  // Only an order the read just returned is taken: when the read fails the cache is older than the conflict, so the edits stay, the
  // alert names the state the server's problem gave, and [다시 시도] reads again.
  async function stateConflict(problem: Problem | undefined, which: "save" | "confirm" | "ship") {
    const found = problem?.code === "ORDER_STATE_CONFLICT" ? problem.stateConflict : undefined;
    reseedNext.current = false;
    const result = await refreshOrder();
    const fresh = result.isSuccess ? result.data : undefined;
    const status = (fresh?.status ?? found?.currentStatus) as Order["status"] | undefined;
    const version = fresh?.version ?? found?.currentVersion;
    if (!status || version === undefined) return;
    const dropped = which === "save" && fresh?.status === "DRAFT";
    if (fresh && fresh.status === "DRAFT") seed(fresh);
    setConflict({
      current: { status, version },
      label: label[which],
      requestId: problem?.requestId,
      droppedEdits: dropped,
      stale: !fresh,
      retry: { problem, which },
    });
  }

  async function afterSave(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      reseedNext.current = true;
      resetMarks();
      setConflict(null);
      await takeServerOrder(result.data);
      focusTitle();
      return;
    }
    // 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS: nothing was saved. The field says so and links to the order that has the number; the input stays and the focus goes to the field.
    if (kind === "rejected" && result.problem?.code === "EXTERNAL_ORDER_NO_ALREADY_EXISTS") {
      setExternalError(externalTakenMessage);
      setExistingOrder(result.problem.existingOrder ?? null);
      document.getElementById(externalInputId)?.focus();
      return;
    }
    if (kind === "invalid-input" && result.problem?.code === "INVALID_INPUT") {
      const split = splitCustomerError(result.problem.errors);
      const external = splitExternalOrderNoError(split.rest);
      const found = serverLineProblems(external.rest, activeLines(lines));
      if (!found.list && Object.keys(found.rows).length === 0 && found.other.length === 0 && split.customer === null && external.externalOrderNo === null) {
        const fallback = result.problem.detail || result.problem.title;
        if (fallback) found.other.push(fallback);
      }
      setServer(found);
      setCustomerError(split.customer);
      setExternalError(external.externalOrderNo);
      setExistingOrder(null);
      // The customer field, then the number field, are above the lines: they are the first problem on screen.
      if (split.customer !== null) document.getElementById(customerTriggerId)?.focus();
      else if (external.externalOrderNo !== null) document.getElementById(externalInputId)?.focus();
      else focusFirst(found);
      return;
    }
    if (kind === "business-conflict") await stateConflict(result.problem, "save");
  }

  async function afterConfirm(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      resetMarks();
      setConflict(null);
      setConfirmedNote(true);
      await takeServerOrder(result.data);
      return;
    }
    if ((kind === "rejected" || kind === "business-conflict") && result.problem?.code === "PRODUCT_INACTIVE") {
      // The draft stays as it is. The lines of the named SKUs carry the message and the alert leads to them.
      setCleared(new Set());
      setInactive({
        skus: (result.problem.products ?? []).map((product) => product.sku),
        requestId: result.requestId,
        code: result.problem.code,
        status: result.problem.status,
      });
      return;
    }
    if ((kind === "rejected" || kind === "business-conflict") && result.problem?.code === "UNIT_PRICE_REQUIRED") {
      // The server checked before it reserved: nothing changed and the draft stays. The lines it named carry the message.
      setCleared(new Set());
      setMissingPrice({
        rows: result.problem.missingPrices ?? [],
        requestId: result.requestId,
        code: result.problem.code,
        status: result.problem.status,
      });
      return;
    }
    if (kind === "business-conflict") {
      if (result.problem?.code === "INSUFFICIENT_STOCK") {
        setCleared(new Set());
        setShortage({
          rows: result.problem.shortages ?? [],
          requestId: result.requestId,
          code: result.problem.code,
          status: result.problem.status,
        });
        return;
      }
      await stateConflict(result.problem, "confirm");
    }
  }

  // 출고: 쓰기의 응답을 처리한다. 성공이면 페이지가 서버가 돌려준 주문(또는 결과 확인이 읽은 주문)을 받아 주문과 이력을 다시
  // 읽고, 대화상자를 닫은 뒤 포커스를 제목으로 보낸다. 그 밖의 결과도 대화상자를 닫고 페이지가 그린다.
  // 다른 탭이 락을 쥐어 보내지 못한 경우(null)는 대화상자를 연 채 둔다. 락이 풀리면 대화상자가 주문을 다시 읽는다.
  // 다른 사람이 먼저 출고했다는 409(SHIP_QUANTITY_EXCEEDS_REMAINING, 또는 아직 출고할 수 있는 상태의 ORDER_STATE_CONFLICT)는 대화상자를 연 채 두고
  // 대화상자가 주문을 다시 읽어 알림을 보인다(SB-ERP-S08-1440-errors 4번).
  async function afterShip(result: WriteOutcome | null) {
    if (!result) return;
    const kind = result.classification.kind;
    if (kind === "success") {
      setConflict(null);
      setShipShortage(null);
      setShipConflict(null);
      const served = parseOrderDetail(result.data);
      setShippedNote(served ? shippedNoteOf(served) : { status: "SHIPPED", mode: "all", total: 0, rest: 0, last: [] });
      closeTarget.current = "title";
      void takeServerOrder(result.data);
      if (shipOpenRef.current) setShipOpen(false);
      else focusTitle();
      return;
    }
    if (kind === "business-conflict") {
      if (result.problem?.code === "INSUFFICIENT_STOCK") {
        setShipShortage({
          rows: result.problem.shortages ?? [],
          requestId: result.requestId,
          code: result.problem.code,
          status: result.problem.status,
        });
      } else if (result.problem?.code === "SHIP_QUANTITY_EXCEEDS_REMAINING" || stillShippable(result.problem)) {
        // 대화상자가 닫혀 있으면(결과 확인이 저장된 409를 되받았다) 다시 열어 같은 알림을 보인다. 아무것도 출고되지 않았다.
        shipConflictToken.current += 1;
        setShipConflict({ token: shipConflictToken.current, requestId: result.requestId, code: result.problem?.code, status: result.problem?.status });
        if (!shipOpenRef.current) setShipOpen(true);
        return;
      } else if (result.problem?.code === "ORDER_STATE_CONFLICT") {
        // 대화상자를 먼저 닫는다. 읽기를 기다리는 동안 포커스를 쥐고 있지 않게 하고, 알림이 뜨면 포커스가 거기로 간다.
        closeTarget.current = "alert";
        setShipOpen(false);
        await stateConflict(result.problem, "ship");
        return;
      }
    }
    closeTarget.current = "alert";
    setShipOpen(false);
  }

  // 대화상자가 방금 읽은 version과 입력한 수량이다(대화상자는 더 오래된 version을 보내지 않는다).
  async function shipOrder(body: ShipBody) {
    lastShipBody.current = body;
    setFlash(null);
    setConfirmedNote(false);
    setConflict(null);
    setShipShortage(null);
    setShippedNote(null);
    await afterShip(await ship.submit(body));
  }

  async function recheckShip() {
    await afterShip(await ship.recheck());
  }

  function openShip() {
    if (ship.locked) return;
    // 새 시도다. 지난 시도의 결과(서버 바쁨, 연결 끊김)는 그 뒤에 남겨 두지 않는다.
    ship.reset();
    setShipShortage(null);
    setShipConflict(null);
    closeTarget.current = "button";
    setShipOpen(true);
  }

  // 최신 읽기가 주문이 더는 출고할 수 있는 상태(CONFIRMED, PARTIALLY_SHIPPED)가 아니라고 한다. 닫고 지금 상태를 알린다(SB-ERP-S08-1440 6번, SB-09-2 3번).
  function shipStale(fresh: Order) {
    setConflict({
      current: { status: fresh.status, version: fresh.version },
      label: label.ship,
      droppedEdits: false,
      stale: false,
      retry: { problem: undefined, which: "ship" },
    });
    closeTarget.current = "alert";
    setShipOpen(false);
  }

  function shipLost(status: 403 | 404) {
    setAccessLost(status);
    setShipOpen(false);
  }

  // 대화상자가 닫혔다. 포커스는 페이지가 정한 곳으로 간다(Radix는 버튼으로 되돌린다).
  function afterShipClose(event: Event) {
    event.preventDefault();
    const which = closeTarget.current;
    closeTarget.current = "button";
    const target =
      which === "alert"
        ? (shipAlert.current ?? conflictAlert.current ?? shipResults.current?.querySelector<HTMLElement>("[role=alert]"))
        : which === "button" && shipButton.current?.isConnected
          ? shipButton.current
          : null;
    (target ?? document.getElementById("page-title"))?.focus();
  }

  async function save() {
    if (saveHeld || !editable) return;
    lastTry.current = "save";
    setFlash(null);
    setConfirmedNote(false);
    setConflict(null);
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
      validation.fail(lineProblemSentence(activeLines(lines), found), [], lineProblemList(activeLines(lines), found).length);
      editor.current?.shake(found);
      return;
    }
    validation.clear();
    // The number is sent only when it was edited (a key left out keeps it, so a save that did not touch it cannot clear what another save wrote).
    const body = updateRequestBody(lines, baseVersion.current, customer?.id ?? null, externalChanged ? externalOrderNo : undefined);
    if (!body) return;
    await afterSave(await update.submit(body));
  }

  async function confirmOrder() {
    if (confirmHeld || !editable || dirty) return;
    lastTry.current = "confirm";
    setFlash(null);
    setConfirmedNote(false);
    setConflict(null);
    setShortage(null);
    setInactive(null);
    setMissingPrice(null);
    await afterConfirm(await confirm.submit({ version: order.version }));
  }

  async function recheckSave() {
    await afterSave(await update.recheck());
  }

  async function recheckConfirm() {
    await afterConfirm(await confirm.recheck());
  }

  async function rereadStock() {
    setRereading(true);
    try {
      await Promise.all(refQueries.map((query) => query.refetch()));
    } finally {
      setRereading(false);
    }
  }

  // ---- 수정 취소 (SB-09-1 number 4) ---------------------------------------------------------------------------------
  const [discarding, setDiscarding] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);

  function discardEdits() {
    setDiscarding(false);
    seed(order);
    setConflict(null);
    // The edits the line spoke of are gone.
    validation.clear();
  }

  // What the checks say now, once a save was tried (and the server has no 400 of its own to show). The line follows the NUMBER of
  // problems while the person fixes the lines: it reads what is left when the number changes (the summary appears, grows or
  // shrinks), nothing for the press itself or for a new wording of the same number, and goes empty, silently, at zero.
  const localActive = submitted && !(server && updateKind === "invalid-input");
  const localErrors = visibleLineErrors(lines, { submitted, touched, touchedPrices, server });
  const localSentence = localActive ? lineProblemSentence(activeLines(lines), localErrors) : "";
  const localCount = localActive ? lineProblemList(activeLines(lines), localErrors).length : 0;
  useEffect(() => validation.sync(localSentence, localCount), [validation.sync, localSentence, localCount]);

  // ---- drawing ------------------------------------------------------------------------------------------------------
  if (denied === 403 || denied === 404) {
    return (
      <AccessState
        kind={denied === 403 ? "forbidden" : "not-found"}
        href={ordersPath(organization)}
        linkLabel="주문 목록으로 돌아가기"
        message={
          denied === 403
            ? deniedByShip
              ? "출고는 관리자와 창고 담당만 할 수 있습니다."
              : (closing.denied?.message ?? returning.denied?.message ?? lifecycle.denied?.message ?? "이 주문은 관리자와 영업 담당만 고칠 수 있습니다.")
            : undefined
        }
      />
    );
  }

  const excess = excessRowCount(editorLines);
  const shortageKeys = shortage ? shortageRows(lines, shortage.rows) : {};
  const shortageErrors: Record<string, string> = {};
  const tinted = new Set<string>();
  for (const [key, row] of Object.entries(shortageKeys)) {
    if (cleared.has(key)) continue;
    shortageErrors[key] = shortageMessage(row);
    tinted.add(key);
  }
  const inactiveKeys = inactive ? inactiveRows(lines, inactive.skus).filter((key) => !cleared.has(key)) : [];
  for (const key of inactiveKeys) {
    shortageErrors[key] = inactiveMessage;
    tinted.add(key);
  }
  for (const line of activeLines(lines)) {
    if (switchedOff.has(line.productId) && shortageErrors[line.key] === undefined) {
      shortageErrors[line.key] = inactiveMessage;
      tinted.add(line.key);
    }
  }
  // 1.0 기능 7: 「단가를 입력하세요.」 under the unit price of each line the 409 named (a line whose price was edited since is let go).
  const missingKeys = missingPrice ? missingPriceRows(lines, missingPrice.rows).filter((key) => !cleared.has(key)) : [];
  const priceNotes: Record<string, string> = {};
  for (const key of missingKeys) {
    priceNotes[key] = priceMessages.lineEmpty;
    tinted.add(key);
  }
  const base = visibleLineErrors(lines, { submitted, touched, touchedPrices, server });
  const errors = { list: base.list, rows: { ...base.rows, ...shortageErrors }, prices: base.prices };

  const serverSummary: InputProblem[] =
    server && updateKind === "invalid-input"
      ? lineProblemList(activeLines(lines), { list: server.list, rows: server.rows, prices: server.prices }, server.other, server.kinds).map((problem) => ({
          label: problem.label,
          message: problem.message,
          fieldId: problem.target ?? undefined,
        }))
      : [];
  if (externalError && server && updateKind === "invalid-input") serverSummary.unshift({ label: "원본 주문번호", message: externalError, fieldId: externalLink });
  if (customerError && server && updateKind === "invalid-input") serverSummary.unshift({ label: "거래처", message: customerError, fieldId: customerLink });
  const localSummary: InputProblem[] =
    submitted && serverSummary.length === 0
      ? lineProblemList(activeLines(lines), base).map((problem) => ({ label: problem.label, message: problem.message, fieldId: problem.target ?? undefined }))
      : [];

  const hintId = "order-save-hint";
  const excessId = "order-excess-caption";
  const confirmDescribedBy = dirty ? hintId : excess > 0 ? excessId : undefined;
  const stateLine =
    order.status === "DRAFT" ? (
      <>
        {`버전 ${order.version} · 마지막 저장 `}
        <KoreaTime value={order.updatedAt} style="detail" />
      </>
    ) : order.status === "CONFIRMED" && order.confirmedAt ? (
      <>
        {`버전 ${order.version} · 확정 `}
        <KoreaTime value={order.confirmedAt} style="detail" />
      </>
    ) : order.status === "PARTIALLY_SHIPPED" && order.shipments[0] ? (
      <>
        {`버전 ${order.version} · 첫 출고 `}
        <KoreaTime value={order.shipments[0].shippedAt} style="detail" />
      </>
    ) : order.status === "SHIPPED" && order.shippedAt ? (
      <>
        {`버전 ${order.version} · 출고 완료 `}
        <KoreaTime value={order.shippedAt} style="detail" />
      </>
    ) : order.status === "CLOSED" && order.closedAt ? (
      <>
        {`버전 ${order.version} · 종결 `}
        <KoreaTime value={order.closedAt} style="detail" />
      </>
    ) : order.status === "CANCELLED" && order.cancelledAt ? (
      <>
        {`버전 ${order.version} · 확정 취소 `}
        <KoreaTime value={order.cancelledAt} style="detail" />
        {order.cancelledBy ? ` · ${order.cancelledBy.displayName}` : ""}
      </>
    ) : (
      `버전 ${order.version}`
    );

  const saveButton = (
    <Button
      variant={dirty ? "primary" : "secondary"}
      onClick={() => void save()}
      loading={updateSending}
      loadingLabel="저장 중"
      disabled={!dirty || saveHeld}
      className="min-w-30 max-md:min-w-36"
    >
      초안 저장
    </Button>
  );
  const confirmButton = (
    <Button
      variant={dirty ? "secondary" : "primary"}
      onClick={() => void confirmOrder()}
      loading={confirmSending}
      loadingLabel="확정 중"
      disabled={dirty || confirmHeld}
      aria-describedby={confirmDescribedBy}
      className="min-w-30 max-md:min-w-36"
    >
      주문 확정
    </Button>
  );
  const cancelEditButton = (
    <Button ref={cancelButton} onClick={() => setDiscarding(true)} disabled={update.locked}>
      수정 취소
    </Button>
  );

  const actions = editable ? (
    narrow ? (
      <div data-bottom-bar className="bottom-bar flex items-center justify-between gap-2">
        {saveButton}
        {confirmButton}
      </div>
    ) : (
      <div className="flex flex-col items-end gap-1">
        <div className={wideBar}>
          {lifecycle.deleteButton}
          {!dirty && excess > 0 && (
            <span id={excessId} className="text-caption text-warning-text">
              {`판매 가능 초과 ${excess}행`}
            </span>
          )}
          {dirty && cancelEditButton}
          {confirmButton}
          {dirty && saveButton}
        </div>
        {dirty && (
          <p id={hintId} className="text-caption text-muted">
            저장 후 확정할 수 있습니다
          </p>
        )}
      </div>
    )
  ) : canShip || lifecycle.cancelButton || returning.button ? (
    <div data-bottom-bar className="bottom-bar flex items-center gap-2 max-md:justify-between">
      {/* 390px: 버튼이 둘이면 품목 수는 빼고 버튼이 폭을 나눈다(고정 바에 셋을 두면 좁다). */}
      {[canShip, lifecycle.cancelButton, returning.button].filter(Boolean).length < 2 && (
        <span className="hidden text-body-strong text-strong max-md:inline">{`품목 ${order.lines.length}개`}</span>
      )}
      {lifecycle.cancelButton}
      {/* 일부 출고(2.0 I-4): 위험 [잔량 취소], 주 [남은 수량 출고] 순이다. 390px는 바가 버튼 둘까지라 [잔량 취소]를 본문 끝의 전폭 보조 버튼에 둔다(SB-ERP-S07-390-partial 3번). */}
      {!narrow && closing.button}
      {/* 반품 등록(2.0 I-5): 보조 버튼이다. 일부 출고는 [잔량 취소] · [반품 등록] · [남은 수량 출고] 순(위험, 보조, 주), 출고 완료와 종결은 이것 하나다(SB-ERP-S07-1440-partial 3번). */}
      {returning.button}
      {canShip && (
        <Button
          ref={shipButton}
          variant="primary"
          aria-haspopup="dialog"
          onClick={openShip}
          loading={shipSending}
          loadingLabel="기록 중"
          disabled={shipHeld}
          className="min-w-30 max-md:min-w-36 max-md:flex-1"
        >
          {order.status === "PARTIALLY_SHIPPED" ? "남은 수량 출고" : "출고"}
        </Button>
      )}
    </div>
  ) : lifecycle.rewriteButton ? (
    <div data-bottom-bar className="bottom-bar flex items-center justify-end gap-2 max-md:justify-between">
      <span className="hidden text-body-strong text-strong max-md:inline">{`품목 ${order.lines.length}개`}</span>
      {lifecycle.rewriteButton}
    </div>
  ) : undefined;

  const keyConflictHref = orderDetailHref(orgId, orderId);
  // What the leave question names besides the lines: the customer and the original order number edits that would be lost.
  const editNotes: string[] = [];
  if (customerChanged) editNotes.push(customer ? `거래처 ${customer.name}` : "거래처 지움");
  if (externalChanged) {
    const number = normalizeExternalOrderNo(externalOrderNo);
    editNotes.push(number !== null ? `원본 주문번호 ${number}` : "원본 주문번호 지움");
  }
  const editNote = editNotes.length > 0 ? editNotes.join(", ") : null;
  const updateDetail = updateState.outcome?.problem;
  const confirmDetail = confirmState.outcome?.problem;

  return (
    <div className="flex min-w-0 max-w-items flex-col gap-6 max-md:gap-4">
      <DirtyGuard dirty={dirty && !updateUnconfirmed} summary={draftLeaveSummary(shownCount, editNote)} leaving={lifecycle.leaving} />
      <a
        href={backHref}
        className="inline-flex min-h-5.5 items-center gap-1 self-start text-caption pointer-coarse:min-h-11 max-md:min-h-11"
      >
        <Icon icon={ArrowLeft} />
        주문 목록
      </a>

      <div className="flex min-w-0 flex-col gap-2">
        <PageHead
          sticky={editable}
          title={
            <>
              {"주문 "}
              <span className="font-mono text-mono-title">{order.orderNo}</span>
              {" "}
              <StatusBadge status={order.status} className="align-middle" />
            </>
          }
          actions={actions}
        />
        <p role="status" aria-live="polite" data-slot="order-state-line" className="text-caption text-muted">
          {stateLine}
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        {editable && narrow && (dirty || lifecycle.deleteButton) && (
          <div className="flex items-center gap-3">
            {lifecycle.deleteButton}
            {dirty && cancelEditButton}
            {dirty && (
              <p id={hintId} className="text-caption text-muted">
                저장 후 확정할 수 있습니다
              </p>
            )}
          </div>
        )}
        {flash && <DraftSavedAlert orderNo={flash} />}
        {confirmedShown && (
          <InlineAlert ref={successAlert} tabIndex={-1} tone="success" data-slot="confirm-success-alert" title="주문을 확정했습니다" />
        )}
        {shippedShown && shippedNote && <ShippedAlert note={shippedNote} order={order} orgId={orgId} />}
        {lifecycle.alerts}
        {closing.alerts}
        {returning.alerts}
        {order.status === "CANCELLED" && order.cancelNote && (
          <p data-slot="cancel-note-line" className="m-0 text-body text-default">
            <span className="text-muted">사유 메모 </span>
            {order.cancelNote}
          </p>
        )}
        {conflict && (
          <StateConflictAlert
            conflict={conflict}
            alertRef={conflictAlert}
            onRetry={() => void stateConflict(conflict.retry.problem, conflict.retry.which)}
          />
        )}
        {shortage && (
          <ShortageAlert
            alertRef={shortageAlert}
            shortages={shortage.rows}
            requestId={shortage.requestId}
            code={shortage.code}
            status={shortage.status}
            rereading={rereading}
            onReread={() => void rereadStock()}
            onGoToSku={(sku) => {
              const line = activeLines(lines).find((candidate) => candidate.sku === sku);
              if (line) editor.current?.focusQuantity(line.key);
            }}
            onGoFirst={() => {
              const first = shortage.rows.map((row) => activeLines(lines).find((line) => line.sku === row.sku)).find(Boolean);
              if (first) editor.current?.focusQuantity(first.key);
            }}
          />
        )}
        {inactive && (
          <InactiveProductAlert
            alertRef={shortageAlert}
            count={inactiveKeys.length}
            requestId={inactive.requestId}
            code={inactive.code}
            status={inactive.status}
            onGoFirst={() => {
              if (inactiveKeys[0]) editor.current?.focusQuantity(inactiveKeys[0]);
            }}
          />
        )}
        {missingPrice && (
          <MissingPriceAlert
            alertRef={shortageAlert}
            count={missingKeys.length}
            requestId={missingPrice.requestId}
            code={missingPrice.code}
            status={missingPrice.status}
            onGoFirst={() => {
              if (missingKeys[0]) editor.current?.focusPrice(missingKeys[0]);
            }}
          />
        )}
        {serverSummary.length > 0 && <InvalidInputAlert problems={serverSummary} requestId={updateState.outcome?.requestId} onGo={goTo} />}
        {localSummary.length >= 2 && <InvalidInputAlert problems={localSummary} local onGo={goTo} />}

        <WriteAlerts
          action="save"
          write={update}
          kind={updateKind}
          pending={updatePending}
          unconfirmed={updateUnconfirmed}
          checking={updateChecking}
          alertRef={updateAlert}
          keyHref={keyConflictHref}
          problem={updateDetail}
          requestId={updateState.outcome?.requestId}
          onResubmit={() => void (lastTry.current === "save" ? save() : confirmOrder())}
          onRecheck={() => void recheckSave()}
        />
        <WriteAlerts
          action="confirm"
          write={confirm}
          kind={confirmKind}
          pending={confirmPending}
          unconfirmed={confirmUnconfirmed}
          checking={confirmChecking}
          alertRef={confirmAlert}
          keyHref={keyConflictHref}
          problem={confirmDetail}
          requestId={confirmState.outcome?.requestId}
          onResubmit={() => void (lastTry.current === "save" ? save() : confirmOrder())}
          onRecheck={() => void recheckConfirm()}
        />
        <div ref={shipResults} data-slot="ship-results" className="contents">
          {shipShortage && (
            <ShipShortageAlert
              alertRef={shipAlert}
              shortages={shipShortage.rows}
              requestId={shipShortage.requestId}
              code={shipShortage.code}
              status={shipShortage.status}
            />
          )}
          <WriteAlerts
            action="ship"
            write={ship}
            kind={shipKind}
            pending={shipPending}
            unconfirmed={shipUnconfirmed}
            checking={shipChecking}
            alertRef={shipAlert}
            keyHref={keyConflictHref}
            problem={shipState.outcome?.problem}
            requestId={shipState.outcome?.requestId}
            onResubmit={() => {
              if (lastShipBody.current !== null) void shipOrder(lastShipBody.current);
            }}
            onRecheck={() => void recheckShip()}
          />
        </div>

        {editable && dirty && (
          <InlineAlert tone="info" data-slot="unsaved-alert" title="저장하지 않은 수정이 있습니다">
            확정은 마지막으로 저장한 버전에서 진행됩니다. 먼저 초안을 저장하세요.
          </InlineAlert>
        )}

        {editable ? (
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
            aria-busy={updateSending || undefined}
          >
            <OrderHeaderFields>
              <OrderCustomerField
                value={customer}
                onPick={pickCustomer}
                onClear={() => pickCustomer(null)}
                locked={editorLocked}
                triggerId={customerTriggerId}
                error={customerError}
              />
              <OrderExternalNoField
                value={externalOrderNo}
                onChange={typeExternalOrderNo}
                locked={editorLocked}
                inputId={externalInputId}
                orgId={orgId}
                error={externalError}
                existing={existingOrder}
              />
            </OrderHeaderFields>
            <LinesEditor
              ref={editor}
              lines={editorLines}
              onChange={changeLines}
              errors={errors}
              serverTotal={order.orderTotal}
              priceNotes={priceNotes}
              locked={editorLocked}
              onEdit={editedLine}
              onLeave={(key) => setTouched((previous) => new Set(previous).add(key))}
              onLeavePrice={(key) => setTouchedPrices((previous) => new Set(previous).add(key))}
              tracking
              head="own"
              tinted={tinted}
              validation={validation}
            />
            <ValidationLive announcement={validation.announcement} />
          </form>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap gap-x-8 gap-y-2">
              <OrderCustomerLine customer={order.customer} />
              <OrderExternalNoLine value={order.externalOrderNo} />
            </div>
            <ReadOnlyLines order={order} narrow={narrow} />
            {narrow && closing.button && (
              <div data-slot="close-remaining-row" className="flex">
                {closing.button}
              </div>
            )}
            <OrderRecords order={order} narrow={narrow} />
          </>
        )}
      </div>

      <OrderHistory orgId={orgId} orderId={orderId} status={order.status} />

      {(role === "ADMIN" || role === "WAREHOUSE") && (
        <ShipDialog
          open={shipOpen}
          onOpenChange={(next) => {
            if (next) openShip();
            else {
              closeTarget.current = "button";
              setShipOpen(false);
            }
          }}
          orderNo={order.orderNo}
          lineCount={order.lines.length}
          read={refreshOrder}
          available={shipAvailable}
          sending={shipSending}
          blocked={shipHeld}
          conflict={shipConflict}
          onConfirm={(_, body) => void shipOrder(body)}
          onStale={shipStale}
          onLost={shipLost}
          onCloseAutoFocus={afterShipClose}
        />
      )}

      {lifecycle.dialogs}
      {closing.dialog}
      {returning.dialog}

      <AlertDialog open={discarding} onOpenChange={setDiscarding}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (cancelButton.current?.isConnected) cancelButton.current.focus();
            else focusTitle();
          }}
        >
          <DialogHeader>
            <AlertDialogTitle>저장하지 않은 수정을 버릴까요?</AlertDialogTitle>
          </DialogHeader>
          <DialogBody>
            <AlertDialogDescription>
              {`마지막으로 저장한 초안(버전 ${order.version})으로 되돌립니다. 고친 수량과 추가·삭제한 품목이 사라집니다.`}
            </AlertDialogDescription>
          </DialogBody>
          <DialogFooter>
            <AlertDialogCancel>계속 편집</AlertDialogCancel>
            <AlertDialogAction variant="danger" onClick={discardEdits}>
              수정 버리기
            </AlertDialogAction>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// 409 ORDER_STATE_CONFLICT (DESIGN 쓰기 table: warning + the current status badge + the version; the page has read the order again).
// The sentences are Claude's proposal: the sheets give the alert no words (listed in the Task 8 report).
function StateConflictAlert({ conflict, alertRef, onRetry }: { conflict: ConflictState; alertRef: React.Ref<HTMLDivElement>; onRetry: () => void }) {
  const sentence =
    conflict.current.status === "CONFIRMED"
      ? "이미 확정된 주문입니다."
      : conflict.current.status === "PARTIALLY_SHIPPED"
        ? "이미 일부 출고된 주문입니다."
        : conflict.current.status === "SHIPPED"
          ? "이미 출고된 주문입니다."
          : conflict.current.status === "CLOSED"
            ? "이미 종결된 주문입니다."
            : conflict.current.status === "CANCELLED"
              ? "이미 확정이 취소된 주문입니다."
              : conflict.stale
            ? "다른 곳에서 고쳐 버전이 달라졌습니다."
            : "다른 곳에서 고쳐 버전이 달라졌습니다. 최신 버전을 불러왔습니다.";
  return (
    <InlineAlert
      ref={alertRef}
      tone="warning"
      data-slot="state-conflict-alert"
      title="주문 상태가 바뀌었습니다"
      meta={<RequestMeta requestId={conflict.requestId} />}
      actions={conflict.stale ? <Button onClick={onRetry}>다시 시도</Button> : undefined}
    >
      <span className="inline-flex flex-wrap items-center gap-x-2">
        <span>현재 상태</span>
        <StatusBadge status={conflict.current.status} />
        <span>{`· 버전 ${conflict.current.version}`}</span>
      </span>
      <br />
      {`${sentence} ${conflict.label} 요청은 적용되지 않았습니다.`}
      {conflict.droppedEdits && (
        <>
          <br />
          다른 곳에서 먼저 저장해 최신 내용으로 바꿨습니다. 저장하지 않은 수정은 반영되지 않았습니다.
        </>
      )}
    </InlineAlert>
  );
}

// 출고 직후의 success 알림(SB-ERP-S07-1440-partial 4번, -shipped 3번). 일부 출고는 낸 수와 예약이 유지되는 나머지 수를, 남은 수량 출고는 출고 완료가 됐다는 것과 이번에 낸 품목을,
// 처음부터 전량 출고는 기존 문장을 말한다. 수는 모두 서버가 돌려준 주문에서 온다. [출고 대기 주문 목록으로]는 출고할 다음 주문으로 이어 준다.
function ShippedAlert({ note, order, orgId }: { note: ShippedNote; order: Order; orgId: string }) {
  const orderNo = <span className="font-mono text-mono">{order.orderNo}</span>;
  const listLink = (
    <Button asChild size="sm">
      <a href={awaitingShipOrdersHref(orgId)}>출고 대기 주문 목록으로</a>
    </Button>
  );
  if (note.mode === "partial") {
    return (
      <InlineAlert tone="success" tabIndex={-1} data-slot="ship-success-alert" title={`${formatCount(note.total)}개를 출고했습니다`}>
        {`나머지 ${formatCount(note.rest)}개는 예약이 유지됩니다. 아직 출고하지 않은 품목은 [남은 수량 출고]로 이어서 출고하세요.`}
      </InlineAlert>
    );
  }
  if (note.mode === "rest") {
    return (
      <InlineAlert tone="success" tabIndex={-1} data-slot="ship-success-alert" title="남은 수량을 출고했습니다" actions={listLink}>
        {orderNo}
        {` 주문이 출고 완료 상태가 됐습니다. 이번에 ${note.last.map((item) => `${item.sku} ${formatCount(item.quantity)}개`).join(" · ")}를 출고했습니다.`}
      </InlineAlert>
    );
  }
  return (
    <InlineAlert tone="success" tabIndex={-1} data-slot="ship-success-alert" title="전체 출고를 기록했습니다" actions={listLink}>
      {orderNo}
      {` 주문이 출고 완료 상태가 됐습니다. 품목 ${formatCount(order.lines.length)}개의 실재고와 예약을 차감했습니다.`}
    </InlineAlert>
  );
}

// ---- the lines as text (CONFIRMED, PARTIALLY_SHIPPED, SHIPPED, CLOSED, CANCELLED, and a draft seen by WAREHOUSE) ------------------------------------
// 1.0 기능 7 (SB-ERP-S07-1440-price-confirmed): the unit price and the amount are the server's saved numbers (text-strong, no 「예상」) and the
// price is text, not a field: after the confirm it cannot be changed (the server refuses). Everyone who can see the order sees them.

function ReadOnlyLines({ order, narrow }: { order: Order; narrow: boolean }) {
  const count = order.lines.length;
  // 2.0 I-4: 확정 뒤의 표는 「출고」 열(지금까지 나간 수량)이 있다. 반품 열은 반품(I-5)이 생긴 뒤에 더한다.
  const shipping = order.status !== "DRAFT";
  const unpriced = order.lines.filter((line) => line.unitPrice === null).length;
  const notes = [
    order.status === "DRAFT" ? null : "확정 뒤에는 단가를 바꿀 수 없습니다",
    unpriced > 0 ? `단가가 없는 ${formatCount(unpriced)}행은 합계에 넣지 않았습니다` : null,
    vatCaption,
  ].filter(Boolean);
  const total = (
    <div data-slot="order-total" className="flex flex-col items-end gap-1">
      <p className="m-0 flex items-baseline gap-3 text-body-strong">
        <span className="text-muted">주문 합계</span>
        <span className="num text-strong">{order.orderTotal === null ? blankAmount : formatWon(order.orderTotal)}</span>
      </p>
      <p className="m-0 text-caption text-muted">{notes.join(" · ")}</p>
    </div>
  );
  return (
    <section aria-labelledby="order-lines-title" data-slot="order-lines" className="flex min-w-0 flex-col gap-3">
      <h2 id="order-lines-title" className={narrow ? "sr-only" : "text-body-strong text-strong"}>
        {`품목 ${formatCount(count)}개`}
      </h2>
      {narrow && shipping ? (
        // 390px, 확정 뒤(SB-ERP-S07-390-partial 2번): 두 줄 카드. 첫 줄 SKU(mono)와 상품, 둘째 줄 「수량 n · 출고 n · 단가」(출고 0은 「-」), 오른쪽에 금액이다.
        <ul aria-label="품목 목록" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
          {order.lines.map((line) => (
            <li key={line.id} className="flex items-end justify-between gap-3 px-3 py-3">
              <div className="grid min-w-0 gap-1">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-mono text-mono text-strong">{line.product.sku}</span>
                  <span className="min-w-0 truncate text-caption text-muted" title={line.product.name}>
                    {line.product.name}
                  </span>
                </div>
                <p className="m-0 text-caption text-muted">
                  {`수량 ${formatCount(line.quantity)} · 출고 ${line.shippedQuantity === 0 ? blankAmount : formatCount(line.shippedQuantity)} · 반품 ${line.returnedQuantity === 0 ? blankAmount : formatCount(line.returnedQuantity)} · ${
                    line.unitPrice === null ? blankAmount : formatWon(line.unitPrice)
                  }`}
                </p>
              </div>
              <span className="num shrink-0 font-medium text-strong">{line.lineAmount === null ? blankAmount : formatWon(line.lineAmount)}</span>
            </li>
          ))}
        </ul>
      ) : narrow ? (
        <ul aria-label="품목 목록" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
          {order.lines.map((line) => (
            <li key={line.id} className="flex flex-col gap-1 px-3 py-3">
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 font-mono text-mono text-strong">{line.product.sku}</span>
                <span className="min-w-0 truncate text-caption text-muted" title={line.product.name}>
                  {line.product.name}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-caption text-muted">
                <span>수량(개)</span>
                <Quantity value={line.quantity} size="key" tone="strong" />
              </div>
              <div className="flex items-baseline justify-between gap-2 text-caption text-muted">
                <span>단가</span>
                <span className="num text-default">{line.unitPrice === null ? blankAmount : formatWon(line.unitPrice)}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-caption text-muted">
                <span>금액</span>
                <span className="num font-medium text-strong">{line.lineAmount === null ? blankAmount : formatWon(line.lineAmount)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Table label="품목 목록" className="max-w-items">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-14">#</TableHead>
              <TableHead className="w-48">SKU</TableHead>
              <TableHead>상품</TableHead>
              <TableHead className="num w-40">수량</TableHead>
              {shipping && <TableHead className="num w-28">출고</TableHead>}
              {shipping && <TableHead className="num w-28">반품</TableHead>}
              <TableHead className="num w-44">단가</TableHead>
              <TableHead className="num w-48">금액</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {order.lines.map((line, index) => (
              <TableRow key={line.id}>
                <TableCell className="num text-muted">{index + 1}</TableCell>
                <TableCell className="font-mono text-mono text-default">{line.product.sku}</TableCell>
                {/* 상품 열은 min-w-40(160px) 밑으로 줄지 않는다. 다른 열 폭의 합이 900px 본문보다 크면 46px로 줄었다(이슈 #82). */}
                <TableCell className="max-w-0 min-w-40 truncate text-default" title={line.product.name}>
                  {line.product.name}
                </TableCell>
                <TableCell className="num">
                  <Quantity value={line.quantity} size="key" tone="strong" />
                </TableCell>
                {shipping && (
                  // 지금까지 나간 수량(서버가 센 누계). 0은 「-」다. 수량보다 눈에 띄지 않게 text-default다(기준 문장: 판매 가능 숫자가 주인공).
                  <TableCell className="num text-default" data-slot="shipped-quantity">
                    {line.shippedQuantity === 0 ? <span className="text-muted">{blankAmount}</span> : formatCount(line.shippedQuantity)}
                  </TableCell>
                )}
                {shipping && (
                  // 지금까지 되돌아온 수량(서버가 센 누계, 2.0 I-5). 0은 「-」다. 출고 열과 같은 모양이다(수량보다 눈에 띄지 않는다).
                  <TableCell className="num text-default" data-slot="returned-quantity">
                    {line.returnedQuantity === 0 ? <span className="text-muted">{blankAmount}</span> : formatCount(line.returnedQuantity)}
                  </TableCell>
                )}
                <TableCell className="num text-default">{line.unitPrice === null ? blankAmount : formatWon(line.unitPrice)}</TableCell>
                <TableCell className="num font-medium text-strong">{line.lineAmount === null ? blankAmount : formatWon(line.lineAmount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {total}
    </section>
  );
}
