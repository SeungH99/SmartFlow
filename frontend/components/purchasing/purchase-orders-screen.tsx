"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { BusyRegion } from "@/components/data/busy-region";
import { FilterBar } from "@/components/data/filter-bar";
import { ListEmpty, ListError, ListLoading, ListNoResults } from "@/components/data/list-states";
import { Pagination } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useNarrow } from "@/components/use-narrow";
import { apiFetch, type Problem } from "@/lib/api";
import { canApprovePurchasing, canWritePurchasing } from "@/lib/auth";
import { parsePurchaseOrderPage, type Page, type PurchaseOrderSummary } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, type ReadFailureKind } from "@/lib/inventory";
import { initialListState, isCursorRejected, isInitialList, replaceListUrl, toApiQuery, withFilterChange, type ListState } from "@/lib/list-query";
import {
  purchaseOrderFilterLabel,
  purchaseOrderListSchema,
  purchaseOrderNewHref,
  purchaseOrderStatusOptions,
  purchaseOrdersListPath,
  purchaseOrdersTotalPath,
} from "@/lib/purchasing";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { ApprovalThresholdDialog } from "./approval-threshold-dialog";
import { PurchaseOrdersTable } from "./purchase-orders-table";

// ERP-S15 발주 목록 (화면정의서 ERP-S15, SB-ERP-S15-1440, -1440-states, -390). 주문 목록(ERP-S05)과 같은 읽기 규칙이다: 첫 읽기는 서버가 하고
// 주소의 status, q, cursor가 목록 상태이며, 사람이 시작한 읽기는 aria-busy를 달고 300ms가 넘으면 스켈레톤을 보인다. 검색은 입력이 멈춘 250ms 뒤에 보낸다.
// 쓰기 역할(관리자, 창고 담당)에는 [발주 만들기]가 있고 영업 담당은 읽기만 한다. 발주가 하나도 없을 때는 머리의 버튼을 숨기고 빈 상태의 버튼 하나만 둔다
// (accent 버튼은 한 화면에 하나). 2.0 I-8: 관리자에게만 머리의 [승인 기준](보조 버튼, 390px에서는 [발주 만들기] 아래 전폭)이 있고 승인 대기와 반려 필터가 더해졌다.

export type PurchaseOrdersInitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<PurchaseOrderSummary> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = { initialState: ListState; initial: PurchaseOrdersInitialRead };

const wideColumns = [
  { header: "발주 번호", width: 112 },
  { header: "상태", width: 64 },
  { header: "공급처", width: 160 },
  { header: "합계", width: 80, align: "right" as const },
  { header: "입고 진행", width: 96 },
  { header: "최종 변경", width: 88 },
];
const narrowColumns = [
  { header: "발주 · 공급처", width: 112, subWidth: 144 },
  { header: "상태 · 최종 변경", width: 64, subWidth: 80 },
  { header: <span className="sr-only">상세</span>, width: 16 },
];

function describeFilter(list: ListState): string {
  const parts: string[] = [];
  if (list.search) parts.push(`발주 검색: ${list.search}`);
  const label = purchaseOrderFilterLabel(list.filters.status);
  if (label) parts.push(`상태: ${label}`);
  return parts.join(" · ");
}

function filterName(list: ListState): string {
  const parts = [purchaseOrderFilterLabel(list.filters.status) ?? "전체"];
  if (list.search) parts.push(`발주 검색: ${list.search}`);
  return parts.join(" · ");
}

function focusPressedSegment() {
  document.querySelector<HTMLElement>("[data-slot='toggle-group-item'][data-state='on'], [data-slot='filter-bar'] select")?.focus();
}

export function PurchaseOrdersScreen({ initialState, initial }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const canWrite = canWritePurchasing(organization.role);
  const canApprove = canApprovePurchasing(organization.role);
  const [thresholdOpen, setThresholdOpen] = useState(false);
  const thresholdButton = useRef<HTMLButtonElement>(null);
  const schema = purchaseOrderListSchema;
  const scope = useQueryScope();
  const toast = useToast();
  const narrow = useNarrow();
  const listColumns = narrow ? narrowColumns : wideColumns;

  // ---- the list ------------------------------------------------------------------------------------------------
  const [list, setList] = useState<ListState>(initialState);
  const apiQuery = toApiQuery(schema, list);
  const serverQuery = useRef(toApiQuery(schema, initialState));
  const [held, setHeld] = useState(initial.failure !== null);
  const holding = held && apiQuery === serverQuery.current;
  const [armed, setArmed] = useState(false);
  const touched = useRef(false);

  const query = useQuery({
    queryKey: queryKey(scope, "purchase-orders", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrdersListPath(orgId, list), { signal }), parsePurchaseOrderPage),
    enabled: !holding,
    initialData: apiQuery === serverQuery.current && initial.page ? initial.page : undefined,
    initialDataUpdatedAt: initial.at,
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
  const cursorRejected = list.cursor !== null && rawFailure !== null && isCursorRejected(rawFailure.problem);
  const failure = cursorRejected ? null : rawFailure;
  const failedAt = holding ? initial.at : query.errorUpdatedAt;

  const atFirstFilter = isInitialList(schema, list);
  const noRows = data !== undefined && data.count === 0;
  const total = useQuery({
    queryKey: queryKey(scope, "purchase-orders-total"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(purchaseOrdersTotalPath(orgId), { signal }), parsePurchaseOrderPage),
    enabled: !atFirstFilter && noRows,
  });

  useEffect(() => {
    if (cursorRejected) commit({ ...list, cursor: null }, { user: false });
  }, [cursorRejected]);

  const emptyPastCursor = !!data && !query.isPlaceholderData && list.cursor !== null && data.count > 0 && data.results.length === 0;
  useEffect(() => {
    if (emptyPastCursor && data) commit({ ...list, cursor: data.previousCursor }, { user: false });
  }, [emptyPastCursor]);

  // ---- changing the list ---------------------------------------------------------------------------------------
  const [resetNotice, setResetNotice] = useState(false);

  function commit(next: ListState, options: { user: boolean } = { user: true }) {
    setList(next);
    replaceListUrl(window, schema, next);
    if (options.user) {
      touched.current = true;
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

  useEffect(() => {
    if (resetNotice && data && !busy && !query.isFetching) {
      toast(`필터를 초기화했습니다. ${formatCount(data.count)}건`);
      setResetNotice(false);
      if (document.activeElement === document.body) focusPressedSegment();
    }
  }, [resetNotice, data, busy, query.isFetching, toast]);

  // ---- drawing -------------------------------------------------------------------------------------------------
  const statusLabel = purchaseOrderFilterLabel(list.filters.status);
  const status = busy ? (
    "발주 목록을 불러오는 중입니다"
  ) : data && !failure ? (
    <ListStatus label={data.count === 0 && atFirstFilter ? undefined : statusLabel} count={data.count} at={query.dataUpdatedAt} />
  ) : undefined;

  const showEmptyCreate = canWrite && !failure && data !== undefined && data.count === 0 && atFirstFilter;
  const createButton = (className?: string) => (
    <Button asChild variant="primary" className={className}>
      <a href={purchaseOrderNewHref(orgId)}>
        <Icon icon={Plus} className="max-md:hidden" />
        발주 만들기
      </a>
    </Button>
  );

  // [승인 기준]은 관리자에게만 있다(서버가 PATCH를 ADMIN만 받는다). 발주 만들기 왼쪽의 보조 버튼이고 390px에서는 아래 줄 전폭이다.
  const thresholdTrigger = (className?: string) => (
    <Button ref={thresholdButton} type="button" className={className} onClick={() => setThresholdOpen(true)}>
      승인 기준
    </Button>
  );
  const headActions =
    !narrow && (canApprove || (canWrite && !showEmptyCreate)) ? (
      <div className="flex items-center gap-2">
        {canApprove && thresholdTrigger()}
        {canWrite && !showEmptyCreate && createButton()}
      </div>
    ) : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-6 max-md:gap-4">
      <PageHead title="발주" actions={headActions} />
      {canWrite && narrow && !showEmptyCreate && createButton("w-full")}
      {canApprove && narrow && thresholdTrigger("w-full")}
      {canApprove && (
        <ApprovalThresholdDialog
          open={thresholdOpen}
          onOpenChange={setThresholdOpen}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            thresholdButton.current?.focus();
          }}
        />
      )}

      <FilterBar
        search={{
          label: "발주 검색",
          placeholder: "발주 번호 · 공급처",
          mode: "debounce",
          value: list.search,
          onSubmit: (search) => commit(withFilterChange(list, { search })),
        }}
        segment={{
          label: "발주 상태",
          options: purchaseOrderStatusOptions,
          narrowAsSelect: true,
          value: list.filters.status ?? "ALL",
          onChange: (next) => commit(withFilterChange(list, { filters: { status: next } })),
        }}
        status={status}
      />

      <div data-slot="purchase-order-list" className="min-w-0">
        {failure ? (
          <ListError
            title="발주 목록을 불러오지 못했습니다"
            description={`${readFailureCause(failure.kind)} 조직과 현재 필터(${filterName(list)})는 그대로입니다.`}
            error={failure}
            occurredAt={failedAt || undefined}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : data && data.count === 0 ? (
          atFirstFilter ? (
            <ListEmpty
              title="아직 발주가 없습니다"
              description={canWrite ? "공급처에 주문할 품목을 모아 발주를 만들면 여기에 표시됩니다." : "발주는 관리자나 창고 담당이 만듭니다."}
            >
              {showEmptyCreate ? createButton() : null}
            </ListEmpty>
          ) : (
            <ListNoResults
              title="조건에 맞는 발주가 없습니다"
              summary={total.data ? `${describeFilter(list)} · ${formatCount(total.data.count)}건 중 0건` : describeFilter(list)}
              onReset={resetFilters}
            />
          )
        ) : (
          <BusyRegion
            busy={busy || (!data && query.isFetching)}
            fallback={<ListLoading tableLabel="발주 목록" columns={listColumns} label={false} />}
          >
            {data && !emptyPastCursor ? (
              <>
                <PurchaseOrdersTable rows={data.results} orgId={orgId} />
                <Pagination
                  count={data.count}
                  previousCursor={data.previousCursor}
                  nextCursor={data.nextCursor}
                  unit="건"
                  onCursorChange={(cursor) => commit({ ...list, cursor })}
                />
              </>
            ) : (
              <ListLoading tableLabel="발주 목록" columns={listColumns} label={false} />
            )}
          </BusyRegion>
        )}
      </div>
    </div>
  );
}

// 「발주됨 3건 · 12-12 09:30 기준」. With no rows the line is the count alone.
function ListStatus({ label, count, at }: { label: string | undefined; count: number; at: number }) {
  const lead = `${label ? `${label} ` : ""}${formatCount(count)}건`;
  if (count === 0) return <span>{lead}</span>;
  return (
    <span>
      {`${lead} · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
