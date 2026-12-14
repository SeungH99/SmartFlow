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
import { parseProductPage, type Page, type ProductRow } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, type ReadFailureKind } from "@/lib/inventory";
import { initialListState, isCursorRejected, isInitialList, replaceListUrl, toApiQuery, withFilterChange, type ListState } from "@/lib/list-query";
import {
  productListSchema,
  productStatusLabel,
  productStatusOptions,
  productsListHref,
  productsListPath,
  productsTotalPath,
} from "@/lib/products";
import { queryKey, ReadError, refreshAfterWrite, unwrapRead, useQueryScope } from "@/lib/query";
import { ProductDialog, type ProductResult } from "./product-dialog";
import { ProductsTable } from "./products-table";

// ERP-S10 상품 (화면정의서 ERP-S10, SB-ERP-S10-1440, -1440-create, -1440-edit, -390, Decisions 155, 159).
// 목록(상품명 · SKU · 상태 · 등록일, 50행, 최신 등록순)과 페이지 머리의 [상품 등록]. 등록과 수정은 대화상자(390px는 전체 화면 시트)이고 상품명
// 링크와 행의 [수정]이 같은 수정 대화상자를 연다. 쓰기 결과: 등록 「상품을 등록했습니다」, 수정 「상품을 수정했습니다」(토스트).
// 목록의 읽기 규칙은 주문 목록과 같다(ERP-S05): 첫 읽기는 서버가 하고 주소의 q, status, cursor가 목록 상태이며, 사람이 시작한 읽기는 aria-busy를 달고
// 300ms가 넘으면 스켈레톤을 보인다. 검색은 입력이 멈춘 250ms 뒤에 보낸다.

export type ProductsInitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<ProductRow> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = {
  initialState: ListState;
  initial: ProductsInitialRead;
};

const wideColumns = [
  { header: "상품명", width: 200 },
  { header: "SKU", width: 104 },
  { header: "상태", width: 64 },
  { header: "등록일", width: 80 },
  { header: <span className="sr-only">수정</span>, width: 32 },
];
const narrowColumns = [
  { header: "상품 · SKU", width: 144, subWidth: 120 },
  { header: "상태", width: 64 },
  { header: <span className="sr-only">열기</span>, width: 16 },
];

function describeFilter(list: ListState): string {
  const parts: string[] = [];
  if (list.search) parts.push(`상품 검색: ${list.search}`);
  const label = productStatusLabel(list.filters.status);
  if (label) parts.push(`상태: ${label}`);
  return parts.join(" · ");
}

function filterName(list: ListState): string {
  const parts = [productStatusLabel(list.filters.status) ?? "전체"];
  if (list.search) parts.push(`상품 검색: ${list.search}`);
  return parts.join(" · ");
}

function focusPressedSegment() {
  document.querySelector<HTMLElement>("[data-slot='toggle-group-item'][data-state='on']")?.focus();
}

type DialogState = { mode: "create" | "edit"; product: ProductRow | null; token: number };

export function ProductsScreen({ initialState, initial }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const schema = productListSchema;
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
    queryKey: queryKey(scope, "products", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(productsListPath(orgId, list), { signal }), parseProductPage),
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
    queryKey: queryKey(scope, "products-total"),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(productsTotalPath(orgId), { signal }), parseProductPage),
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
    requestAnimationFrame(focusPressedSegment);
  }

  useEffect(() => {
    if (resetNotice && data && !busy && !query.isFetching) {
      toast(`필터를 초기화했습니다. ${formatCount(data.count)}개`);
      setResetNotice(false);
      if (document.activeElement === document.body) focusPressedSegment();
    }
  }, [resetNotice, data, busy, query.isFetching, toast]);

  // ---- the dialog ----------------------------------------------------------------------------------------------
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // What had the focus when the dialog opened: the focus goes back to it when it closes (the row's link or [수정], [상품 등록]).
  const opener = useRef<HTMLElement | null>(null);
  const tokens = useRef(0);

  function openDialog(mode: "create" | "edit", product: ProductRow | null) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    tokens.current += 1;
    setDialog({ mode, product, token: tokens.current });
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
    // The opener can be gone (a deleted row, a list that moved): the page title takes the focus then.
    (target?.isConnected ? target : document.getElementById("page-title"))?.focus();
  }

  // 쓰기 뒤 목록을 다시 읽는다. 등록한 상품은 맨 위에 보이도록 필터와 검색을 처음으로 되돌린다(최신 등록순).
  function refreshList(resetToFirst: boolean) {
    touched.current = true;
    setHeld(false);
    if (resetToFirst && !isInitialList(schema, list)) {
      commit(initialListState(schema));
    } else if (resetToFirst && list.cursor !== null) {
      commit({ ...list, cursor: null });
    }
    // 날아가는 읽기는 쓰기보다 먼저 보낸 것이라 답에 지운 행이 남아 있을 수 있다: 취소하고 쓰기 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    void refreshAfterWrite(queryClient, [queryKey(scope, "products"), queryKey(scope, "products-total")]);
  }

  function handleResult(result: ProductResult) {
    if (result.kind === "created") {
      toast("상품을 등록했습니다");
      refreshList(true);
      setDialogOpen(false);
    } else if (result.kind === "updated") {
      toast("상품을 수정했습니다");
      refreshList(false);
      setDialogOpen(false);
    } else if (result.kind === "deleted") {
      toast("상품을 삭제했습니다");
      refreshList(false);
      setDialogOpen(false);
    } else if (result.kind === "missing") {
      // 다른 곳에서 지운 상품이다. 대화상자는 그 사실을 알리며 열어 두고 목록만 새로 읽는다.
      refreshList(false);
    } else {
      // 사용 여부를 바꿨다. 대화상자는 열어 두고(이름을 더 고칠 수 있다) 목록만 새로 읽는다.
      toast(result.active ? "상품을 사용으로 바꿨습니다" : "상품을 사용 안 함으로 바꿨습니다");
      refreshList(false);
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------------
  const statusLabel = productStatusLabel(list.filters.status);
  const status = busy ? (
    "상품 목록을 불러오는 중입니다"
  ) : data && !failure ? (
    <ListStatus label={data.count === 0 && atFirstFilter ? undefined : statusLabel} count={data.count} at={query.dataUpdatedAt} />
  ) : undefined;

  const importButton = (className?: string) => (
    <Button onClick={openImport} className={className}>
      엑셀로 등록
    </Button>
  );

  const createButton = (className?: string) => (
    <Button variant="primary" onClick={() => openDialog("create", null)} className={className}>
      <Icon icon={Plus} className="max-md:hidden" />
      상품 등록
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6 max-md:gap-4">
      <PageHead
        title="상품"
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
          label: "상품 검색",
          placeholder: "SKU 앞부분 또는 상품명",
          mode: "debounce",
          value: list.search,
          onSubmit: (search) => commit(withFilterChange(list, { search })),
        }}
        segment={{
          label: "상태",
          options: productStatusOptions,
          value: list.filters.status ?? "ALL",
          onChange: (next) => commit(withFilterChange(list, { filters: { status: next } })),
        }}
        status={status}
      />

      <div data-slot="product-list" className="min-w-0">
        {failure ? (
          <ListError
            title="상품 목록을 불러오지 못했습니다"
            description={`${readFailureCause(failure.kind)} 조직과 현재 필터(${filterName(list)})는 그대로입니다.`}
            error={failure}
            occurredAt={failedAt || undefined}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : data && data.count === 0 ? (
          atFirstFilter ? (
            <ListEmpty title="아직 상품이 없습니다" description="첫 상품은 [상품 등록]으로 만듭니다. 등록한 상품은 여기에 표시됩니다." />
          ) : (
            <ListNoResults
              title="조건에 맞는 상품이 없습니다"
              summary={total.data ? `${describeFilter(list)} · ${formatCount(total.data.count)}개 중 0개` : describeFilter(list)}
              onReset={resetFilters}
            />
          )
        ) : (
          <BusyRegion
            busy={busy || (!data && query.isFetching)}
            fallback={<ListLoading tableLabel="상품 목록" columns={listColumns} label={false} />}
          >
            {data && !emptyPastCursor ? (
              <>
                <ProductsTable rows={data.results} href={productsListHref(orgId)} onOpen={(product) => openDialog("edit", product)} />
                <Pagination
                  count={data.count}
                  previousCursor={data.previousCursor}
                  nextCursor={data.nextCursor}
                  unit="개"
                  onCursorChange={(cursor) => commit({ ...list, cursor })}
                />
              </>
            ) : (
              <ListLoading tableLabel="상품 목록" columns={listColumns} label={false} />
            )}
          </BusyRegion>
        )}
      </div>

      {dialog && (
        <ProductDialog
          key={dialog.token}
          mode={dialog.mode}
          product={dialog.product}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCloseAutoFocus={afterClose}
          onResult={handleResult}
        />
      )}

      {importer && (
        <ImportDialog
          key={importer.token}
          kind="products"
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

// 「48개 · 12-10 09:30 기준」, 「사용 안 함 3개 · ...」. With no rows the line is the count alone.
function ListStatus({ label, count, at }: { label: string | undefined; count: number; at: number }) {
  const lead = `${label ? `${label} ` : ""}${formatCount(count)}개`;
  if (count === 0) return <span>{lead}</span>;
  return (
    <span>
      {`${lead} · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
