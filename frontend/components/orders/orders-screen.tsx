"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHead } from "@/components/app-shell/page-head";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { useShell } from "@/components/app-shell/shell-context";
import { useNarrow } from "@/components/use-narrow";
import { BusyRegion } from "@/components/data/busy-region";
import { ExportAlert, ExportButton, useExport } from "@/components/data/export-button";
import { FilterBar } from "@/components/data/filter-bar";
import { ListEmpty, ListError, ListLoading, ListNoResults } from "@/components/data/list-states";
import { Pagination } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { apiFetch, type Problem } from "@/lib/api";
import { parseOrderPage, type OrderSummary, type Page } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, type ReadFailureKind } from "@/lib/inventory";
import {
  initialListState,
  isCursorRejected,
  isInitialList,
  orderListSchema,
  replaceListUrl,
  toApiQuery,
  withFilterChange,
  type ListState,
} from "@/lib/list-query";
import {
  awaitingShipStatus,
  canCreateOrder,
  orderNewHref,
  ordersExportPath,
  ordersListPath,
  ordersTotalPath,
  saveOrderReturn,
  statusFilterLabel,
  takeOrderReturn,
} from "@/lib/orders";
import { queryKey, ReadError, refreshAfterWrite, unwrapRead, useQueryScope } from "@/lib/query";
import { useArrivalToast } from "./arrival-toast";
import { useBatchShip } from "./batch-ship";
import { OrdersTable } from "./orders-table";

// ERP-S05 주문 목록 (화면정의서 ERP-S05, SB-ERP-S05-*). 일괄 출고(T6)의 선택 열, 선택 바, 확인 대화상자는 batch-ship.tsx의
// useBatchShip이 쥔다(768px 이상, 확정 필터, ADMIN·WAREHOUSE). 필터, 검색, 페이지를 바꾸면 선택과 지난 결과를 지운다.
//
// The page (server) reads the first list with the person's cookie and hands it over as `initial` (D20). If that read failed the
// screen starts in the list error state with the organization and the filter kept, and reads again only when the person
// presses [다시 시도] (or changes the list). The address is the source of truth for the list (G12): status, q, cursor.
// Reading rules (G16): a request the person starts (filter, search, cursor, retry) puts aria-busy on the list for its whole
// time and shows the skeleton after 300ms.
// Search is sent 250ms after typing stops, or at once by Enter, with no [검색] button (the sheet; user decision 2026-12-08). ERP-S03 keeps Enter or [검색].
// A new search changes the query key, so the request still running for the old text is cancelled (the queryFn passes its signal).

export type OrdersInitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<OrderSummary> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = {
  initialState: ListState;
  initial: OrdersInitialRead;
};

// 2.0 I-4 (SB-ERP-S05-1440-external, E2-10): eight options. 「출고 대기」 is the confirmed and the partly shipped orders together (not a status of its own), 「확정」 and
// 「일부 출고」 are each one status. Below 768px they are a select.
const statusOptions = [
  { value: "ALL", label: "전체" },
  { value: "DRAFT", label: "초안" },
  { value: awaitingShipStatus, label: "출고 대기" },
  { value: "CONFIRMED", label: "확정" },
  { value: "PARTIALLY_SHIPPED", label: "일부 출고" },
  { value: "SHIPPED", label: "출고 완료" },
  { value: "CLOSED", label: "종결" },
  { value: "CANCELLED", label: "취소됨" },
] as const;

// The skeleton has the columns of the table on screen: seven from 768px, three below (SB S05 390).
const wideColumns = [
  { header: "주문 번호", width: 112 },
  { header: "상태", width: 64 },
  // The table column is 180px (w-45) with 12px of padding at each side: a 156px bar makes the skeleton column the same width.
  { header: "거래처", width: 156 },
  // 2.0 I-1: the column is 170px (w-42.5), the bar 146px.
  { header: "원본 주문번호", width: 146 },
  { header: "품목", width: 200 },
  { header: "총 수량", width: 40, align: "right" as const },
  { header: "최종 변경", width: 88 },
];
const narrowColumns = [
  { header: "주문 · 거래처", width: 112, subWidth: 144 },
  { header: "상태 · 최종 변경", width: 64, subWidth: 80 },
  { header: <span className="sr-only">상세</span>, width: 16 },
];

// What the list is narrowed by, for the error text (「현재 필터(확정)」) and the no-results text (「상태: 출고 완료」).
function filterName(list: ListState): string {
  const parts = [statusFilterLabel(list.filters.status) ?? "전체"];
  if (list.search) parts.push(`주문 검색: ${list.search}`);
  return parts.join(" · ");
}

function describeFilter(list: ListState): string {
  const parts: string[] = [];
  if (list.search) parts.push(`주문 검색: ${list.search}`);
  const label = statusFilterLabel(list.filters.status);
  if (label) parts.push(`상태: ${label}`);
  return parts.join(" · ");
}

// 초기화 뒤 포커스는 필터 그룹의 눌린 버튼이다(Decisions 51). The [필터 초기화] button is gone by then, so the focus is put there.
function focusPressedSegment() {
  // Below 768px the status filter is a select (2.0 I-4), which takes the focus the same way.
  document.querySelector<HTMLElement>("[data-slot='toggle-group-item'][data-state='on'], [data-slot='filter-bar'] select")?.focus();
}

export function OrdersScreen({ initialState, initial }: Props) {
  const { organization, userId } = useShell();
  const orgId = organization.id;
  const role = organization.role;
  const schema = useMemo(() => orderListSchema(role), [role]);
  const scope = useQueryScope();
  const queryClient = useQueryClient();
  const toast = useToast();
  // 초안을 지우고 오면(ERP-S07) 「초안을 삭제했습니다」를 한 번 알린다.
  useArrivalToast(userId, organization.id);
  const narrow = useNarrow();
  const listColumns = narrow ? narrowColumns : wideColumns;

  // ---- the list ------------------------------------------------------------------------------------------------
  const [list, setList] = useState<ListState>(initialState);
  // 2.0 I-10: [엑셀로 내보내기] gets the search and the status as they are now. ADMIN and SALES get the price columns; the server decides, not this screen.
  const exporter = useExport({
    path: ordersExportPath(orgId, role, list),
    fallbackName: "주문.xlsx",
    fallbackDescription: "파일을 만들지 못했습니다. 필터는 그대로입니다.",
  });
  const apiQuery = toApiQuery(schema, list);
  const serverQuery = useRef(toApiQuery(schema, initialState));
  // The server's read failed: stay in the error state until the person retries or changes the list.
  const [held, setHeld] = useState(initial.failure !== null);
  const holding = held && apiQuery === serverQuery.current;
  const [armed, setArmed] = useState(false);
  // False until the person changes the list or retries: the rows the server sent are not read again on mount.
  const touched = useRef(false);

  const query = useQuery({
    queryKey: queryKey(scope, "orders", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(ordersListPath(orgId, role, list), { signal }), parseOrderPage),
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

  // The unfiltered count, for 「N건 중 0건」 in the filter-found-nothing state only.
  const atFirstFilter = isInitialList(schema, list);
  const noRows = data !== undefined && data.count === 0;
  const total = useQuery({
    queryKey: queryKey(scope, "orders-total"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(ordersTotalPath(orgId), { signal }), parseOrderPage),
    enabled: !atFirstFilter && noRows,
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

  // ---- 일괄 출고 (T6) ------------------------------------------------------------------------------------------
  const batchEnabled = !narrow && list.filters.status === "CONFIRMED" && (role === "ADMIN" || role === "WAREHOUSE");
  // 일괄 출고의 결과 뒤 목록을 다시 읽는다. 사람이 시작한 읽기처럼 목록에 aria-busy를 달고 300ms가 넘으면 스켈레톤을 보인다.
  async function rereadList(): Promise<readonly OrderSummary[] | null> {
    touched.current = true;
    setHeld(false);
    setArmed(true);
    // 날아가는 읽기는 출고보다 먼저 보낸 것이다. 그 키에 데이터가 아직 없으면 refetch도 그 읽기를 돌려받아 옛 목록이 마지막 답이 된다:
    // 취소하고 출고 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    await refreshAfterWrite(queryClient, [queryKey(scope, "orders")]);
    const state = queryClient.getQueryState<Page<OrderSummary>>(queryKey(scope, "orders", apiQuery));
    return state?.status === "success" && state.data ? state.data.results : null;
  }
  const batch = useBatchShip({ enabled: batchEnabled, rows: failure ? undefined : data?.results, reread: rereadList });

  // ---- changing the list ---------------------------------------------------------------------------------------
  const [resetNotice, setResetNotice] = useState(false);

  function commit(next: ListState, options: { user: boolean } = { user: true }) {
    setList(next);
    replaceListUrl(window, schema, next);
    if (options.user) {
      // 목록을 바꾸면 고른 주문과 지난 일괄 출고의 결과를 지운다(DESIGN 일괄 출고 선택). 거절된 cursor를 버리고 첫 쪽으로 돌아가는 것(user: false)은 지우지 않는다.
      batch.dismiss();
      touched.current = true;
      // A list the person chose is read, even if it is the one the server failed on (change a filter and back).
      setHeld(false);
      setArmed(true);
    }
  }

  const [retryFocus, setRetryFocus] = useState(false);

  function retry() {
    touched.current = true;
    setHeld(false);
    setArmed(true);
    setRetryFocus(true);
    void query.refetch();
  }

  // A retry that worked moves the focus to the title of the list (Decisions 52).
  useEffect(() => {
    if (retryFocus && query.isSuccess && !query.isFetching) {
      document.getElementById("page-title")?.focus();
      setRetryFocus(false);
    }
  }, [retryFocus, query.isSuccess, query.isFetching]);

  function resetFilters() {
    commit(initialListState(schema));
    setResetNotice(true);
    requestAnimationFrame(focusPressedSegment);
  }

  // 「필터 초기화」 tells the count it ended up with (SB-09-5 number 4) once the list is read.
  useEffect(() => {
    if (resetNotice && data && !busy && !query.isFetching) {
      toast(`필터를 초기화했습니다. ${formatCount(data.count)}건`);
      setResetNotice(false);
      // The first press of the frame may have come before the list state was applied; the focus is not left on the page body.
      if (document.activeElement === document.body) focusPressedSegment();
    }
  }, [resetNotice, data, busy, query.isFetching, toast]);

  // ---- the way back from a detail ------------------------------------------------------------------------------
  // The row link wrote the order number when the person opened it. The filter, the search and the page came back with the
  // address, so the row is there when it is still on that page, and its link takes the focus. A note is for one arrival.
  // This effect runs after the page title's (children first), so the link wins over the title.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    let orderNo: string | null = null;
    try {
      orderNo = takeOrderReturn(window.sessionStorage, { userId, orgId, now: Date.now() });
    } catch {
      return;
    }
    if (orderNo) document.querySelector<HTMLElement>(`[data-order-link="${CSS.escape(orderNo)}"]`)?.focus();
  }, []);

  function rememberOrder(order: OrderSummary) {
    try {
      // The query of this list goes with the note: the detail's way back reopens the list with it (peekOrderReturn).
      saveOrderReturn(window.sessionStorage, { userId, orgId, orderNo: order.orderNo, savedAt: Date.now(), search: window.location.search });
    } catch {
      // The way back then opens with the title focused, as on any other arrival.
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------------
  // Until the draft page (S06) exists its address would answer with the in-shell 404, so the button waits for it (as 입고 등록).
  const newOrderButton = (className?: string) =>
    availableRoutes.ordersNew && canCreateOrder(role) ? (
      <Button asChild variant="primary" className={className}>
        <a href={orderNewHref(orgId)}>
          <Icon icon={Plus} className="max-md:hidden" />
          주문 초안 작성
        </a>
      </Button>
    ) : null;
  const statusLabel = statusFilterLabel(list.filters.status);
  const status = busy ? (
    "주문 목록을 불러오는 중입니다"
  ) : data && !failure ? (
    // The sheets: 「0건」 when the list is at its first filter and empty (also for WAREHOUSE on 확정), 「출고 완료 0건」 for a filter that found nothing.
    <ListStatus label={data.count === 0 && atFirstFilter ? undefined : statusLabel} count={data.count} at={query.dataUpdatedAt} />
  ) : undefined;

  // 일괄 출고를 막은 접근 상태(403, 404)는 화면 본문을 대체한다.
  if (batch.accessState) return batch.accessState;

  return (
    <div className="flex min-w-0 flex-col gap-6 max-md:gap-4">
      {/* SB-ERP-S05-1440-external 2번: [엑셀로 내보내기] (보조) 다음에 [주문 초안 작성](accent, ADMIN과 SALES). 390px는 머리 아래 전폭 44px 버튼(accent가 위). */}
      <PageHead
        title="주문"
        actions={
          narrow ? undefined : (
            <div className="flex items-center gap-2">
              <ExportButton state={exporter} />
              {newOrderButton()}
            </div>
          )
        }
      />
      {/* 실패 알림은 머리 바로 아래다. 390px에서는 전폭 버튼 둘보다 위다(SB-ERP-S03-390-lowstock 세 번째 그림과 같다). */}
      <ExportAlert state={exporter} />
      {narrow && (
        <div className="flex flex-col gap-2">
          {newOrderButton("w-full")}
          <ExportButton state={exporter} className="w-full" />
        </div>
      )}


      <FilterBar
        search={{
          label: "주문 검색",
          // 2.0 I-1 (SB-ERP-S05-1440-external, -390-external): the original order number is searched too; below 768px the shorter text.
          placeholder: narrow ? "주문 번호 · 원본 주문번호 · SKU" : "주문 번호 · 원본 주문번호 · SKU · 거래처",
          mode: "debounce",
          value: list.search,
          onSubmit: (search) => commit(withFilterChange(list, { search })),
        }}
        segment={{
          label: "주문 상태",
          options: statusOptions,
          narrowAsSelect: true,
          value: list.filters.status ?? "ALL",
          onChange: (next) => commit(withFilterChange(list, { filters: { status: next } })),
        }}
        status={status}
      />

      {batch.alerts}
      {!failure && data && data.count > 0 && batch.bar}

      <div data-slot="order-list" className="min-w-0">
        {failure ? (
          <ListError
            title="주문 목록을 불러오지 못했습니다"
            description={`${readFailureCause(failure.kind)} 조직과 현재 필터(${filterName(list)})는 그대로입니다.`}
            error={failure}
            occurredAt={failedAt || undefined}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : data && data.count === 0 ? (
          batch.succeeded && list.filters.status === "CONFIRMED" ? (
            // 일괄 출고가 확정 주문을 모두 출고했다(SB-ERP-S05-1440-batch-ship 4번의 표 자리).
            <ListEmpty title="출고할 확정 주문이 없습니다" />
          ) : atFirstFilter ? (
            <ListEmpty
              title="아직 주문이 없습니다"
              description={
                canCreateOrder(role)
                  ? "첫 주문은 [주문 초안 작성]으로 만듭니다. 만든 주문은 여기에 표시됩니다."
                  : "영업 담당이 주문을 확정하면 출고할 주문이 여기에 표시됩니다."
              }
            />
          ) : (
            <ListNoResults
              title="조건에 맞는 주문이 없습니다"
              summary={total.data ? `${describeFilter(list)} · ${formatCount(total.data.count)}건 중 0건` : describeFilter(list)}
              onReset={resetFilters}
            />
          )
        ) : (
          // The pager is inside the region: the skeleton replaces table and pager together (the sheet draws a footer skeleton).
          <BusyRegion
            busy={busy || (!data && query.isFetching)}
            fallback={<ListLoading tableLabel="주문 목록" columns={listColumns} label={false} />}
          >
            {data && !emptyPastCursor ? (
              <>
                <OrdersTable
                  rows={data.results}
                  orgId={orgId}
                  onOpenOrder={rememberOrder}
                  selectionHead={batchEnabled ? batch.head : undefined}
                  selectionCell={batchEnabled ? batch.cell : undefined}
                  selectedIds={batch.selected}
                />
                <Pagination
                  count={data.count}
                  previousCursor={data.previousCursor}
                  nextCursor={data.nextCursor}
                  unit="건"
                  onCursorChange={(cursor) => commit({ ...list, cursor })}
                />
              </>
            ) : (
              <ListLoading tableLabel="주문 목록" columns={listColumns} label={false} />
            )}
          </BusyRegion>
        )}
      </div>

      {batchEnabled && batch.dialog}
    </div>
  );
}

// 「확정 3건 · 12-03 14:31 기준」, 「128건 · ...」. With no rows the line is the count alone (「0건」, 「출고 완료 0건」).
function ListStatus({ label, count, at }: { label: string | undefined; count: number; at: number }) {
  const lead = `${label ? `${label} ` : ""}${formatCount(count)}건`;
  // One inline box: the status line is a flex container, which would trim the spaces around loose text.
  if (count === 0) return <span>{lead}</span>;
  return (
    <span>
      {`${lead} · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
