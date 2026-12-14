"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { PageHead } from "@/components/app-shell/page-head";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { useShell } from "@/components/app-shell/shell-context";
import { BusyRegion } from "@/components/data/busy-region";
import { ExportAlert, ExportButton, useExport } from "@/components/data/export-button";
import { FilterBar } from "@/components/data/filter-bar";
import { ListEmpty, ListError, ListLoading, ListNoResults } from "@/components/data/list-states";
import { Pagination } from "@/components/data/pagination";
import { useRowMarks } from "@/components/data/row-mark";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { apiFetch, type Problem } from "@/lib/api";
import { canAdjustStock, canRegisterReceipt } from "@/lib/auth";
import { parseReceipt, parseStockBalancePage, type Page, type Receipt, type StockAdjustment, type StockBalance } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import {
  lowStockAfter,
  readFailureCause,
  stockBalancesPath,
  stockExportPath,
  stockTotalPath,
  takeReceiptFlash,
  type ReadFailureKind,
  type ReceiptFlash,
} from "@/lib/inventory";
import {
  initialListState,
  inventoryListSchema,
  isCursorRejected,
  isInitialList,
  replaceListUrl,
  replaceQuery,
  toApiQuery,
  withFilterChange,
  type ListState,
} from "@/lib/list-query";
import { queryKey, ReadError, refreshAfterWrite, unwrapRead, useQueryScope } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useWrite } from "@/lib/use-write";
import { browserWriteStore } from "@/lib/write-store";
import { currentPanelMode, HistoryPanel, usePanelMode } from "./history-panel";
import { PendingReceiptAlert, ReceiptCheckFailedAlert } from "./pending-receipt-alert";
import { ReceiptSavedAlert } from "./receipt-saved-alert";
import { StockTable } from "./stock-table";

// ERP-S03 재고 목록과 이력 패널 (화면정의서 ERP-S03, SB-ERP-S03-*).
//
// The page (server) reads the first list with the person's cookie and hands it over as `initial` (D20). If that read failed the
// screen starts in the list error state with the organization and the filter kept, and reads again only when the person
// presses [다시 시도] (or changes the filter). The address is the source of truth for the list (G12): sku, stock_state, cursor.
// Reading rules (G16): a request the person starts (filter, search, cursor, retry) puts aria-busy on the list for its whole
// time and shows the skeleton after 300ms; a refresh nobody asked for (window focus, after a write) is not busy.

export type InitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<StockBalance> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = {
  initialState: ListState;
  initial: InitialRead;
  // ?product= from ERP-S04: the row to select and open (G11).
  productId: string | null;
};

const stockStates = [
  { value: "ALL", label: "전체" },
  { value: "AVAILABLE", label: "판매 가능" },
  { value: "OUT_OF_STOCK", label: "판매 불가" },
] as const;

const stateLabels: Record<string, string> = { AVAILABLE: "판매 가능", OUT_OF_STOCK: "판매 불가" };

const listColumns = [
  { header: "상품 · SKU", width: 168, subWidth: 96 },
  { header: "판매 가능", width: 48, align: "right" as const },
  { header: "실재고", width: 48, align: "right" as const },
  { header: "예약", width: 40, align: "right" as const },
  { header: <span className="sr-only">이력</span>, width: 44 },
];

// 「SKU 앞부분: TWL · 상태: 판매 가능 · 부족」. The [부족] toggle (2.0 기능 3) is written as the word 부족 at the end (SB-ERP-S03-1440-lowstock).
function describeFilter(list: ListState): string {
  const parts: string[] = [];
  if (list.search) parts.push(`SKU 앞부분: ${list.search}`);
  const state = list.filters.stock_state;
  if (state) parts.push(`상태: ${stateLabels[state]}`);
  if (list.filters.low_stock === "1") parts.push("부족");
  return parts.join(" · ");
}

function focusHistoryButton(productId: string) {
  document.querySelector<HTMLElement>(`[data-history-button="${CSS.escape(productId)}"]`)?.focus();
}

type Panel = { row: StockBalance; open: boolean; token: number };

export function InventoryScreen({ initialState, initial, productId }: Props) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const scope = useQueryScope();
  const queryClient = useQueryClient();
  const toast = useToast();
  const marks = useRowMarks();
  const mode = usePanelMode();
  // ADMIN and WAREHOUSE only. Like the navigation item, the button waits for the receipt page (S04) to exist: until
  // availableRoutes.receipts is set, its address would answer with the in-shell 404.
  const canReceipt = availableRoutes.receipts && canRegisterReceipt(organization.role);
  const narrow = useNarrow();

  // ---- the list ------------------------------------------------------------------------------------------------
  const [list, setList] = useState<ListState>(initialState);
  const apiQuery = toApiQuery(inventoryListSchema, list);
  // 2.0 I-10: [엑셀로 내보내기] gets the list as filtered now (every role; the stock file has no money column).
  const exporter = useExport({
    path: stockExportPath(orgId, list),
    fallbackName: "재고.xlsx",
    fallbackDescription: "파일을 만들지 못했습니다. 잠시 뒤 다시 시도하세요.",
  });
  const serverQuery = useRef(toApiQuery(inventoryListSchema, initialState));
  // The server's read failed: stay in the error state until the person retries or changes the list.
  const [held, setHeld] = useState(initial.failure !== null);
  const holding = held && apiQuery === serverQuery.current;
  const [armed, setArmed] = useState(false);
  // False until the person changes the list or retries: the rows the server sent are not read again on mount.
  const touched = useRef(false);

  const query = useQuery({
    queryKey: queryKey(scope, "stock-balances", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(stockBalancesPath(orgId, list), { signal }), parseStockBalancePage),
    enabled: !holding,
    initialData: apiQuery === serverQuery.current && initial.page ? initial.page : undefined,
    initialDataUpdatedAt: initial.at,
    // The rows the server already sent are not read again on mount (a second request nobody asked for). Once the person
    // works with the list, a cached list they open again is read again.
    refetchOnMount: () => touched.current,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const busy = armed && query.isFetching;

  useEffect(() => {
    if (armed && !query.isFetching) setArmed(false);
  }, [armed, query.isFetching]);

  const rawFailure = useMemo<ReadError | null>(() => {
    if (holding && initial.failure) return new ReadError(initial.failure.kind, initial.failure.problem);
    if (query.isError && !data && query.error instanceof ReadError) return query.error;
    if (query.isError && !data) return new ReadError("unavailable");
    return null;
  }, [holding, initial.failure, query.isError, query.error, data]);
  // The API refused the address's cursor (an old or altered link): that is not an error screen, the list starts again from
  // the first page (Decisions 143). The cursor leaves the address as well.
  const cursorRejected = list.cursor !== null && rawFailure !== null && isCursorRejected(rawFailure.problem);
  const failure = cursorRejected ? null : rawFailure;
  const failedAt = holding ? initial.at : query.errorUpdatedAt;

  const lowStock = list.filters.low_stock === "1";

  // The unfiltered count, for 「N건 중 0건」 in the filter-found-nothing state only.
  const filtered = !isInitialList(inventoryListSchema, list);
  const noRows = data !== undefined && data.count === 0;
  const total = useQuery({
    queryKey: queryKey(scope, "stock-balances-total"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(stockTotalPath(orgId), { signal }), parseStockBalancePage),
    enabled: filtered && noRows,
  });

  useEffect(() => {
    if (cursorRejected) commit({ ...list, cursor: null }, { user: false });
  }, [cursorRejected]);

  // A valid cursor whose page came back empty (every row after it left meanwhile: a batch ship, a stale link) never draws an empty
  // table: the list moves to the response's previous_cursor, or to the first page when that is null.
  const emptyPastCursor = !!data && !query.isPlaceholderData && list.cursor !== null && data.count > 0 && data.results.length === 0;
  useEffect(() => {
    if (emptyPastCursor && data) commit({ ...list, cursor: data.previousCursor }, { user: false });
  }, [emptyPastCursor]);

  // ---- the panel -----------------------------------------------------------------------------------------------
  const [panel, setPanel] = useState<Panel | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const restore = useRef<string | null>(null);

  const closePanel = useCallback((options: { restoreFocus: boolean }) => {
    setPanel((current) => (current ? { ...current, open: false } : current));
    setSelectedId(null);
    if (new URLSearchParams(window.location.search).has("product")) replaceQuery(window, { product: null });
    if (!options.restoreFocus) restore.current = null;
  }, []);

  // A docked panel is gone at once, so the row's button takes the focus now. A Sheet hands it back when it has closed
  // (HistoryPanel onRestoreFocus).
  function closeFromPanel() {
    const target = restore.current;
    closePanel({ restoreFocus: true });
    if (mode !== "sheet" && target) queueMicrotask(() => focusHistoryButton(target));
  }

  function openHistory(row: StockBalance) {
    if (panel?.open && panel.row.product.id === row.product.id) {
      closeFromPanel();
      return;
    }
    restore.current = row.product.id;
    setSelectedId(row.product.id);
    setPanel((current) => ({ row, open: true, token: (current?.token ?? 0) + 1 }));
  }

  const panelRow = useMemo(() => {
    if (!panel) return null;
    // The numbers of the open panel follow the list (a re-read, a confirmed receipt), the snapshot covers a row that left the page.
    return data?.results.find((row) => row.product.id === panel.row.product.id) ?? panel.row;
  }, [panel, data]);

  // ---- changing the list ---------------------------------------------------------------------------------------
  const [notice, setNotice] = useState<string | null>(null);
  const [resetNotice, setResetNotice] = useState(false);

  function commit(next: ListState, options: { user: boolean } = { user: true }) {
    setList(next);
    replaceListUrl(window, inventoryListSchema, next);
    if (options.user) {
      touched.current = true;
      // A list the person chose is read, even if it is the one the server failed on (change a filter and back).
      setHeld(false);
      setArmed(true);
      setNotice(null);
      // The panel belongs to a row of the list on screen; a different list closes it where the person is working.
      if (panel?.open) closePanel({ restoreFocus: false });
    }
  }

  function retry() {
    touched.current = true;
    setHeld(false);
    setArmed(true);
    setRetryFocus(true);
    void query.refetch();
  }

  const [retryFocus, setRetryFocus] = useState(false);
  useEffect(() => {
    if (retryFocus && query.isSuccess && !query.isFetching) {
      document.getElementById("page-title")?.focus();
      setRetryFocus(false);
    }
  }, [retryFocus, query.isSuccess, query.isFetching]);

  function resetFilters() {
    commit(initialListState(inventoryListSchema));
    setResetNotice(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-slot='toggle-group-item'][data-state='on']")?.focus());
  }

  // 「필터 초기화」 tells the count it ended up with (SB-09-5 number 4) once the list is read.
  useEffect(() => {
    if (resetNotice && data && !busy && !query.isFetching) {
      toast(`필터를 초기화했습니다. ${formatCount(data.count)}개 SKU`);
      setResetNotice(false);
    }
  }, [resetNotice, data, busy, query.isFetching, toast]);

  // ---- the receipt hand-off and the unconfirmed receipt --------------------------------------------------------
  const [flash, setFlash] = useState<ReceiptFlash | null>(null);
  const [saved, setSaved] = useState<Pick<ReceiptFlash, "sku" | "quantity" | "available" | "amount"> | null>(null);
  const [checkFailed, setCheckFailed] = useState<{ kind: "key-conflict" | "rejected"; requestId?: string; code?: string; status?: number } | null>(null);
  const arrived = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    // The mode now, not the hook's value: while the page hydrates the hook still says "wide".
    const modeAtArrival = currentPanelMode();
    // Reading window.sessionStorage can throw (blocked storage, SecurityError): then there is no note and the page opens as usual.
    let taken: ReceiptFlash | null = null;
    try {
      taken = takeReceiptFlash(window.sessionStorage, { userId, orgId, productId, now: Date.now() });
    } catch {
      taken = null;
    }
    if (taken) setFlash(taken);
    if (!productId) return;
    const row = data?.results.find((candidate) => candidate.product.id === productId);
    if (!row) return;
    setSelectedId(productId);
    restore.current = productId;
    // The receipt that took the person here is the person's own confirmed write: its row is marked once (G23). A visit
    // with ?product= and no note is not a write, so nothing is marked.
    if (taken) marks.mark([productId]);
    // Below 1024px the panel is a modal Sheet and would cover the alert the person is sent to, so with the alert the row is
    // selected and the panel waits for the history button.
    if (taken && modeAtArrival === "sheet") return;
    setPanel({ row, open: true, token: 1 });
  }, []);

  const write = useWrite({ action: "receipt" });
  const lastPending = useRef(write.state.pending);
  if (write.state.pending) lastPending.current = write.state.pending;
  const writing = write.state.status === "unconfirmed" || (write.state.status === "sending" && write.state.phase === "recheck");
  const checking = write.state.status === "sending" && write.state.phase === "recheck";

  // What the stored request was for: the product and the quantity of its body (nothing about the result).
  const [request, setRequest] = useState<{ productId: string; quantity: number } | null>(null);
  const sentAt = write.state.pending?.sentAt;
  useEffect(() => {
    if (!writing || !userId) {
      setRequest(null);
      return;
    }
    const record = browserWriteStore().load({ userId, orgId, action: "receipt", target: "collection" });
    const body = record?.body;
    if (typeof body === "object" && body !== null) {
      const { product_id: product, quantity } = body as Record<string, unknown>;
      if (typeof product === "string" && typeof quantity === "number") {
        setRequest({ productId: product, quantity });
        return;
      }
    }
    setRequest(null);
  }, [writing, sentAt, userId, orgId]);

  const pendingInfo = write.state.pending ?? lastPending.current;
  const pendingRow = request ? data?.results.find((row) => row.product.id === request.productId) : undefined;
  const pendingMark = useMemo(
    () => (writing && request ? { productId: request.productId, state: checking ? ("checking" as const) : ("unconfirmed" as const) } : null),
    [writing, request, checking],
  );

  async function recheck() {
    const outcome = await write.recheck();
    if (!outcome) return;
    const result = outcome.classification;
    setCheckFailed(null);
    if (result.kind === "success") {
      const receipt: Receipt | null = parseReceipt(outcome.data);
      if (!receipt) {
        // A 2xx the screen cannot read: the server did answer, so the list is read again and nothing is made up.
        void refreshAfterWrite(queryClient, [queryKey(scope, "stock-balances")]);
        return;
      }
      confirmReceipt(receipt);
      return;
    }
    if (result.kind === "key-conflict" || result.kind === "rejected" || result.kind === "invalid-input" || result.kind === "business-conflict") {
      setCheckFailed({
        kind: result.kind === "key-conflict" ? "key-conflict" : "rejected",
        requestId: outcome.requestId,
        code: outcome.problem?.code,
        status: outcome.problem?.status,
      });
    }
  }

  // The server confirmed a stock adjustment (1.0 기능 3): the row's numbers become the server's at once, the lists and the open history are
  // read again behind it (the adjustment row is at the top of the history), the row is marked and the status line says so.
  function confirmAdjustment(adjustment: StockAdjustment | null, adjustedId: string) {
    if (adjustment) applyServerBalance(adjustedId, adjustment.balance);
    // 날아가는 읽기는 쓰기보다 먼저 보낸 것이라 옛 수량이 마지막 답이 될 수 있다: 취소하고 쓰기 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    void refreshAfterWrite(queryClient, [queryKey(scope, "stock-balances"), queryKey(scope, "stock-movements", adjustedId)]);
    marks.mark([adjustedId]);
    toast("재고를 조정했습니다");
  }

  // The server's numbers for one product (a confirmed adjustment, or the current ones a 409 STOCK_CHANGED carried): every cached list and
  // the open panel's own row take them at once. The panel keeps a snapshot of its row for when a re-read drops the row (a filter, a page),
  // so the snapshot is set too: otherwise the next save would send the old on-hand and meet a second 409.
  function applyServerBalance(productId: string, numbers: { onHand: number; reserved: number }) {
    const { onHand, reserved } = numbers;
    const available = onHand - reserved;
    queryClient.setQueriesData<Page<StockBalance>>({ queryKey: queryKey(scope, "stock-balances") }, (old) =>
      old
        ? { ...old, results: old.results.map((row) => (row.product.id === productId ? { ...row, onHand, reserved, available, isLowStock: lowStockAfter(row, available) } : row)) }
        : old,
    );
    setPanel((current) =>
      current && current.row.product.id === productId ? { ...current, row: { ...current.row, onHand, reserved, available, isLowStock: lowStockAfter(current.row, available) } } : current,
    );
  }

  // 409 STOCK_CHANGED: the dialog already shows the new numbers; the list and the panel follow, and both are read again behind it. Without
  // the server's numbers (null) they are only read again.
  function stockChanged(changedId: string, current: { onHand: number; reserved: number } | null) {
    if (current) applyServerBalance(changedId, current);
    void refreshAfterWrite(queryClient, [queryKey(scope, "stock-balances"), queryKey(scope, "stock-movements", changedId)]);
  }

  // The server confirmed the receipt: the two numbers become the confirmed ones at once, the lists are read again
  // behind it (not busy), the row is marked, and the status line says so.
  function confirmReceipt(receipt: Receipt) {
    const { onHand, reserved, available } = receipt.balance;
    queryClient.setQueriesData<Page<StockBalance>>({ queryKey: queryKey(scope, "stock-balances") }, (old) =>
      old
        ? { ...old, results: old.results.map((row) => (row.product.id === receipt.product.id ? { ...row, onHand, reserved, available, isLowStock: lowStockAfter(row, available) } : row)) }
        : old,
    );
    // 날아가는 읽기는 쓰기보다 먼저 보낸 것이라 옛 수량이 마지막 답이 될 수 있다: 취소하고 쓰기 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    void refreshAfterWrite(queryClient, [queryKey(scope, "stock-balances"), queryKey(scope, "stock-movements", receipt.product.id)]);
    marks.mark([receipt.product.id]);
    setNotice("수량을 다시 읽었습니다");
    setFlash(null);
    // The amount is the server's (the receipt answer of the check); a replay from before prices has none.
    setSaved({ sku: receipt.product.sku, quantity: receipt.quantity, available, ...(receipt.amount !== null ? { amount: receipt.amount } : {}) });
  }

  // The alert the person was sent to takes the focus (the hand-off) and so does the result of [결과 확인].
  useEffect(() => {
    if (flash || saved || checkFailed) alertRef.current?.focus();
  }, [flash, saved, checkFailed]);

  // ---- drawing -------------------------------------------------------------------------------------------------
  const receiptButton = (className?: string) =>
    canReceipt ? (
      <Button asChild variant="primary" className={className}>
        <a href={`/o/${encodeURIComponent(orgId)}/receipts/new`}>
          <Icon icon={Download} />
          입고 등록
        </a>
      </Button>
    ) : null;
  const status = busy
    ? "재고를 불러오는 중"
    : (notice ?? (data && !failure ? <ListStatus count={data.count} at={query.dataUpdatedAt} lowStock={lowStock} /> : undefined));
  const initialList = !filtered;
  const showFlash = flash ?? saved;
  // The docked 440px panel is drawn (not the narrow 360px one, not the Sheet, and not after it was closed).
  const wideDockedOpen = !!panel?.open && !!panelRow && mode === "wide";

  return (
    <div className="flex items-start gap-6">
      <div
        data-slot="stock-column"
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-6 max-md:gap-4",
          // Docked wide and open: data-history-open makes the shell lift <main>'s content-max (the panel sticks to the window's
          // edge), so this column keeps the width it has inside content-max: content-max minus the panel and main's p-6 on both
          // sides (2 * space-6) (Decisions 144). Narrow mode needs no cap: main is below content-max there.
          wideDockedOpen && "max-w-[calc(var(--content-max)-var(--panel-width)-var(--space-6)*2)]",
        )}
      >
        {/* SB-ERP-S03-1440-lowstock 2번: [엑셀로 내보내기] (보조) 다음에 [입고 등록](accent). 390px는 머리 아래 전폭 44px 버튼 둘(accent가 위). */}
        <PageHead
          title="재고"
          actions={
            narrow ? undefined : (
              <div className="flex items-center gap-2">
                <ExportButton state={exporter} />
                {receiptButton()}
              </div>
            )
          }
        />
        {/* 실패 알림은 머리 바로 아래다. 390px에서는 전폭 버튼 둘보다 위다(SB-ERP-S03-390-lowstock 세 번째 그림). */}
        <ExportAlert state={exporter} />
        {narrow && (
          <div className="flex flex-col gap-2">
            {receiptButton("w-full")}
            <ExportButton state={exporter} className="w-full" />
          </div>
        )}

        {showFlash && (
          <ReceiptSavedAlert
            alertRef={alertRef}
            sku={showFlash.sku}
            quantity={showFlash.quantity}
            available={showFlash.available}
            amount={showFlash.amount}
            orgId={orgId}
          />
        )}
        {checkFailed && !showFlash && (
          <ReceiptCheckFailedAlert alertRef={alertRef} {...checkFailed} />
        )}
        {writing && pendingInfo && !showFlash && (
          <PendingReceiptAlert
            sku={pendingRow?.product.sku ?? null}
            quantity={request?.quantity ?? null}
            sentAt={pendingInfo.sentAt}
            requestId={pendingInfo.requestId}
            canRecheck={pendingInfo.canRecheck}
            checking={checking}
            notSent={write.state.outcome?.classification.kind === "not-sent"}
            onRecheck={() => void recheck()}
          />
        )}

        <FilterBar
          search={{
            label: "SKU 검색",
            placeholder: "예: TWL-4080",
            help: "SKU 앞부분",
            value: list.search,
            onSubmit: (search) => commit(withFilterChange(list, { search })),
          }}
          segment={{
            label: "재고 상태",
            options: stockStates,
            value: list.filters.stock_state ?? "ALL",
            onChange: (next) => commit(withFilterChange(list, { filters: { stock_state: next === "ALL" ? undefined : next } })),
          }}
          toggle={{
            label: "안전재고",
            text: "부족",
            pressed: lowStock,
            onChange: (pressed) => commit(withFilterChange(list, { filters: { low_stock: pressed ? "1" : undefined } })),
          }}
          status={status}
        />

        <div data-slot="stock-list" className="min-w-0">
          {failure ? (
            <ListError
              title="재고 목록을 불러오지 못했습니다"
              description={`${readFailureCause(failure.kind)} 조직과 현재 필터는 그대로입니다.`}
              error={failure}
              occurredAt={failedAt || undefined}
              onRetry={retry}
              retrying={query.isFetching}
            />
          ) : data && data.count === 0 ? (
            initialList ? (
              <ListEmpty
                title="입고할 수 있는 SKU가 없습니다"
                description="상품이 준비되어야 합니다. 준비된 상품이 있으면 SKU별 재고가 여기에 표시됩니다."
              />
            ) : (
              <ListNoResults
                title={lowStock ? "조건에 맞는 재고가 없습니다" : "조건에 맞는 SKU가 없습니다"}
                summary={noResultsSummary(list, lowStock, total.data?.count)}
                onReset={resetFilters}
              />
            )
          ) : (
            <>
              {/* The pager is inside the region: the skeleton replaces table and pager together (the sheet draws a footer skeleton). */}
              <BusyRegion
                busy={busy || (!data && query.isFetching)}
                fallback={<ListLoading tableLabel="재고 목록" columns={listColumns} label={false} />}
              >
                {data && !emptyPastCursor ? (
                  <>
                    <StockTable
                      rows={data.results}
                      selectedId={selectedId}
                      pending={pendingMark}
                      marks={marks}
                      onOpenHistory={openHistory}
                    />
                    <Pagination
                      count={data.count}
                      previousCursor={data.previousCursor}
                      nextCursor={data.nextCursor}
                      unit="개"
                      totalLabel={lowStock ? "부족" : undefined}
                      onCursorChange={(cursor) => commit({ ...list, cursor })}
                    />
                  </>
                ) : (
                  <ListLoading tableLabel="재고 목록" columns={listColumns} label={false} />
                )}
              </BusyRegion>
            </>
          )}
        </div>
      </div>

      {panel && panelRow && (
        <HistoryPanel
          open={panel.open}
          row={panelRow}
          pending={pendingMark?.productId === panelRow.product.id ? pendingMark.state : undefined}
          orgId={orgId}
          mode={mode}
          focusToken={panel.token}
          onClose={closeFromPanel}
          onRestoreFocus={() => {
            if (restore.current) focusHistoryButton(restore.current);
          }}
          canAdjust={canAdjustStock(organization.role)}
          baseAt={query.dataUpdatedAt}
          onAdjusted={confirmAdjustment}
          onStockChanged={stockChanged}
        />
      )}
    </div>
  );
}

// 「안전재고 아래인 상품이 없습니다. 상태: 판매 가능 · 부족 · 1,284개 중 0개」 while [부족] is on (SB-ERP-S03-1440-lowstock), the older wording otherwise.
function noResultsSummary(list: ListState, lowStock: boolean, total: number | undefined): string {
  if (!lowStock) return total !== undefined ? `${describeFilter(list)} · ${formatCount(total)}건 중 0건` : describeFilter(list);
  const rest = [describeFilter(list), total !== undefined ? `${formatCount(total)}개 중 0개` : ""].filter(Boolean).join(" · ");
  return ["안전재고 아래인 상품이 없습니다.", rest].filter(Boolean).join(" ");
}

function ListStatus({ count, at, lowStock }: { count: number; at: number; lowStock: boolean }) {
  return (
    // One inline box: the status line is a flex container, which would trim the spaces around loose text.
    <span>
      {lowStock ? `부족 ${formatCount(count)}개 · ` : `${formatCount(count)}개 SKU · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
