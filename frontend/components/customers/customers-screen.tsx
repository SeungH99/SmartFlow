"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { BusyRegion } from "@/components/data/busy-region";
import { FilterBar } from "@/components/data/filter-bar";
import { ListEmpty, ListError, ListLoading, ListNoResults } from "@/components/data/list-states";
import { Pagination } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { ImportDialog } from "@/components/imports/import-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { apiFetch, type Problem } from "@/lib/api";
import { customerListSchema, customersListHref, customersListPath, customersTotalPath } from "@/lib/customers";
import { parseCustomerPage, type CustomerRow, type Page } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, type ReadFailureKind } from "@/lib/inventory";
import { initialListState, isCursorRejected, isInitialList, replaceListUrl, toApiQuery, withFilterChange, type ListState } from "@/lib/list-query";
import { queryKey, ReadError, refreshAfterWrite, unwrapRead, useQueryScope } from "@/lib/query";
import { CustomerDialog, type CustomerResult } from "./customer-dialog";
import { CustomersTable } from "./customers-table";

// ERP-S11 거래처 (화면정의서 ERP-S11, SB-ERP-S11-1440, -1440-dialog, -390, Decisions 157, 159). 상품 화면(ERP-S10)과 같은 틀이다.
// 목록(이름 · 담당자 · 연락처 메모 · 사용 여부, 50행, 최신 등록순)과 페이지 머리의 [거래처 등록]. 등록과 수정은 대화상자(390px는 전체 화면
// 시트)이고 이름 링크와 행의 [수정]이 같은 수정 대화상자를 연다. 쓰기 결과 토스트: 「거래처를 등록했습니다」, 「거래처를 수정했습니다」.
// 사용 여부 필터는 두지 않는다(사용 안 함 거래처도 목록에 함께 보이고 배지로 구분한다). 목록의 읽기 규칙은 주문 목록과 같다(ERP-S05): 첫 읽기는
// 서버가 하고 주소의 q, cursor가 목록 상태이며, 사람이 시작한 읽기는 aria-busy를 달고 300ms가 넘으면 스켈레톤을 보인다. 검색은 입력이 멈춘
// 250ms 뒤에 보낸다.

export type CustomersInitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<CustomerRow> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = {
  initialState: ListState;
  initial: CustomersInitialRead;
};

const wideColumns = [
  { header: "이름", width: 160 },
  { header: "담당자", width: 80 },
  { header: "연락처 메모", width: 200 },
  { header: "사용 여부", width: 64 },
  { header: <span className="sr-only">수정</span>, width: 32 },
];
const narrowColumns = [
  { header: "이름 · 담당자", width: 144, subWidth: 120 },
  { header: "사용 여부", width: 64 },
  { header: <span className="sr-only">열기</span>, width: 16 },
];

function describeFilter(list: ListState): string {
  return list.search ? `거래처 검색: ${list.search}` : "";
}

type DialogState = { mode: "create" | "edit"; customer: CustomerRow | null; token: number };

export function CustomersScreen({ initialState, initial }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const schema = customerListSchema;
  const scope = useQueryScope();
  const queryClient = useQueryClient();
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
    queryKey: queryKey(scope, "customers", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(customersListPath(orgId, list), { signal }), parseCustomerPage),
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
  // The API refused the address's cursor (an old or altered link): the list starts again from the first page, not an error screen.
  const cursorRejected = list.cursor !== null && rawFailure !== null && isCursorRejected(rawFailure.problem);
  const failure = cursorRejected ? null : rawFailure;
  const failedAt = holding ? initial.at : query.errorUpdatedAt;

  const atFirstFilter = isInitialList(schema, list);
  const noRows = data !== undefined && data.count === 0;
  const total = useQuery({
    queryKey: queryKey(scope, "customers-total"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(customersTotalPath(orgId), { signal }), parseCustomerPage),
    enabled: !atFirstFilter && noRows,
  });

  useEffect(() => {
    if (cursorRejected) commit({ ...list, cursor: null }, { user: false });
  }, [cursorRejected]);

  // A valid cursor whose page came back empty (the rows after it were deleted meanwhile): move to the previous page or the first.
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
    requestAnimationFrame(() => document.getElementById("page-title")?.focus());
  }

  useEffect(() => {
    if (resetNotice && data && !busy && !query.isFetching) {
      toast(`검색을 지웠습니다. ${formatCount(data.count)}곳`);
      setResetNotice(false);
    }
  }, [resetNotice, data, busy, query.isFetching, toast]);

  // ---- the dialog ----------------------------------------------------------------------------------------------
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // What had the focus when the dialog opened: the focus goes back to it when it closes (the row's link or [수정], [거래처 등록]).
  const opener = useRef<HTMLElement | null>(null);
  const tokens = useRef(0);

  function openDialog(mode: "create" | "edit", customer: CustomerRow | null) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    tokens.current += 1;
    setDialog({ mode, customer, token: tokens.current });
    setDialogOpen(true);
  }

  // 엑셀로 등록(ERP-S18). 같은 대화상자 자리와 같은 되돌아갈 곳(여는 버튼)을 쓴다.
  const [importer, setImporter] = useState<{ token: number } | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  function openImport() {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    tokens.current += 1;
    setImporter({ token: tokens.current });
    setImportOpen(true);
  }

  function afterClose(event: Event) {
    event.preventDefault();
    const target = opener.current;
    // The opener can be gone (a list that moved): the page title takes the focus then.
    (target?.isConnected ? target : document.getElementById("page-title"))?.focus();
  }

  // 쓰기 뒤 목록을 다시 읽는다. 등록한 거래처는 맨 위에 보이도록 검색을 처음으로 되돌린다(최신 등록순).
  function refreshList(resetToFirst: boolean) {
    touched.current = true;
    setHeld(false);
    if (resetToFirst && !isInitialList(schema, list)) {
      commit(initialListState(schema));
    } else if (resetToFirst && list.cursor !== null) {
      commit({ ...list, cursor: null });
    }
    // 날아가는 읽기는 쓰기보다 먼저 보낸 것이라 답에 낡은 행이 남아 있을 수 있다: 취소하고 쓰기 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    // 주문의 거래처 선택 모달이 낡은 쪽을 보이지 않게 하는 customer-picker도 같다.
    void refreshAfterWrite(queryClient, [
      queryKey(scope, "customers"),
      queryKey(scope, "customers-total"),
      queryKey(scope, "customer-picker"),
    ]);
  }

  function handleResult(result: CustomerResult) {
    if (result.kind === "created") {
      toast("거래처를 등록했습니다");
      refreshList(true);
      setDialogOpen(false);
    } else if (result.kind === "updated") {
      toast("거래처를 수정했습니다");
      refreshList(false);
      setDialogOpen(false);
    } else {
      // 다른 곳에서 사라진 거래처다. 대화상자는 그 사실을 알리며 열어 두고 목록만 새로 읽는다.
      refreshList(false);
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------------
  const status = busy ? (
    "거래처 목록을 불러오는 중입니다"
  ) : data && !failure ? (
    <ListStatus count={data.count} at={query.dataUpdatedAt} />
  ) : undefined;

  const importButton = (className?: string) => (
    <Button onClick={openImport} className={className}>
      엑셀로 등록
    </Button>
  );

  const createButton = (className?: string) => (
    <Button variant="primary" onClick={() => openDialog("create", null)} className={className}>
      <Icon icon={Plus} className="max-md:hidden" />
      거래처 등록
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6 max-md:gap-4">
      <PageHead
        title="거래처"
        actions={narrow ? undefined : <div className="flex items-center gap-2">{importButton()}{createButton()}</div>}
      />
      {narrow && (
        <div className="flex flex-col gap-3">
          {createButton("w-full")}
          {importButton("w-full")}
        </div>
      )}

      <FilterBar
        search={{
          label: "거래처 검색",
          placeholder: "거래처 이름",
          mode: "debounce",
          value: list.search,
          onSubmit: (search) => commit(withFilterChange(list, { search })),
        }}
        status={status}
      />

      <div data-slot="customer-list" className="min-w-0">
        {failure ? (
          <ListError
            title="거래처 목록을 불러오지 못했습니다"
            description={`${readFailureCause(failure.kind)} 조직과 현재 검색${list.search ? `(${list.search})` : ""}은 그대로입니다.`}
            error={failure}
            occurredAt={failedAt || undefined}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : data && data.count === 0 ? (
          atFirstFilter ? (
            <ListEmpty title="아직 거래처가 없습니다" description="첫 거래처는 [거래처 등록]으로 만듭니다. 등록한 거래처는 주문 초안에서 고를 수 있습니다." />
          ) : (
            <ListNoResults
              title="조건에 맞는 거래처가 없습니다"
              summary={total.data ? `${describeFilter(list)} · ${formatCount(total.data.count)}곳 중 0곳` : describeFilter(list)}
              onReset={resetFilters}
            />
          )
        ) : (
          <BusyRegion
            busy={busy || (!data && query.isFetching)}
            fallback={<ListLoading tableLabel="거래처 목록" columns={listColumns} label={false} />}
          >
            {data && !emptyPastCursor ? (
              <>
                <CustomersTable rows={data.results} href={customersListHref(orgId)} onOpen={(customer) => openDialog("edit", customer)} />
                <Pagination
                  count={data.count}
                  previousCursor={data.previousCursor}
                  nextCursor={data.nextCursor}
                  unit="곳"
                  onCursorChange={(cursor) => commit({ ...list, cursor })}
                />
              </>
            ) : (
              <ListLoading tableLabel="거래처 목록" columns={listColumns} label={false} />
            )}
          </BusyRegion>
        )}
      </div>

      {dialog && (
        <CustomerDialog
          key={dialog.token}
          mode={dialog.mode}
          customer={dialog.customer}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCloseAutoFocus={afterClose}
          onResult={handleResult}
        />
      )}

      {importer && (
        <ImportDialog
          key={importer.token}
          kind="customers"
          open={importOpen}
          onOpenChange={setImportOpen}
          onCloseAutoFocus={afterClose}
          // 닫을 때 목록을 맨 위부터 다시 읽는다. 등록한 행은 최신 등록순으로 맨 위에 있다.
          onImported={() => {
            refreshList(true);
            setImportOpen(false);
          }}
        />
      )}
    </div>
  );
}

// 「23곳 · 12-10 09:30 기준」. With no rows the line is the count alone.
function ListStatus({ count, at }: { count: number; at: number }) {
  const lead = `${formatCount(count)}곳`;
  if (count === 0) return <span>{lead}</span>;
  return (
    <span>
      {`${lead} · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
