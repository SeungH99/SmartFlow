"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, RotateCw } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { TopBars, TrendChart, TrendTable, chartHeight, seriesNames } from "@/components/data/dashboard-charts";
import { ListEmpty, ListError, ListLoading } from "@/components/data/list-states";
import { Quantity } from "@/components/data/quantity";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge, isStatus } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { apiFetch } from "@/lib/api";
import { canManageProducts } from "@/lib/auth";
import {
  compareText,
  dashboardApiPath,
  excludedCaption,
  formatMetricValue,
  isQuiet,
  parseDashboard,
  parsePeriod,
  rangeText,
  stockProductHref,
  trendTitle,
  type Area,
  type Block,
  type Dashboard,
  type LowStockRow,
  type Metric,
  type OrderRow,
  type PendingApprovalRow,
  type Period,
  type StockRow,
  type Unavailable,
} from "@/lib/dashboard";
import { formatCount } from "@/lib/format";
import { lowStockAreaHref } from "@/lib/inventory";
import { formatWon } from "@/lib/money";
import { purchaseOrderDetailHref, purchaseOrdersListHref } from "@/lib/purchasing";
import { awaitingShipStatus, itemSummary, orderDetailHref } from "@/lib/orders";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import { skeletonDelayMs, useDelayedFlag } from "@/lib/use-delayed-flag";

// ERP-S09 대시보드 (화면정의서 ERP-S09, SB-ERP-S09-*, DESIGN Decisions 151~153, 162~171).
// 위에서 아래: 페이지 머리 -> 기간 줄 -> KPI 줄 -> 추세 그래프 -> 상품별 상위 5 -> 할 일 표 영역들.
// 기간(?period=30|90)은 KPI, 추세, 상위 5에만 걸리고 할 일 표는 기간과 무관하다. 모든 숫자는 서버가 한 스냅숏으로 보낸 값이다.
// 읽기: 들어올 때(서버가 첫 읽기를 해 넘긴다)와 창에 다시 포커스가 올 때, 기간을 바꿀 때 읽는다. 읽는 동안 이전 값을 두고 aria-busy를 건다.
// 자동 갱신과 [다시 읽기] 버튼은 없다(영역이 실패했을 때의 [다시 읽기]만 있다).

export type InitialRead = { at: number; data: Dashboard | null };

type Props = { initialPeriod: Period; initial: InitialRead };

const kpiLabels = {
  money: ["매출", "매입", "출고 주문 수"],
  quantity: ["출고 수량", "입고 수량", "출고 주문 수"],
} as const;

export function DashboardScreen({ initialPeriod, initial }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const role = organization.role;
  const money = role !== "WAREHOUSE";
  const scope = useQueryScope();
  const narrow = useNarrow();

  const [period, setPeriod] = useState<Period>(initialPeriod);
  // false until the person changes the period: the answer the server sent is not read again on mount (a second request nobody asked for).
  const touched = useRef(false);
  const query = useQuery({
    queryKey: queryKey(scope, "dashboard", period),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(dashboardApiPath(orgId, period), { signal }), (data) => parseDashboard(data, money)),
    initialData: period === initialPeriod && initial.data ? initial.data : undefined,
    initialDataUpdatedAt: initial.at,
    refetchOnMount: () => touched.current,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const busy = query.isFetching && data !== undefined;

  // The period is in the address (?period=), and Back restores it.
  useEffect(() => {
    function restore() {
      touched.current = true;
      setPeriod(parsePeriod(new URLSearchParams(window.location.search).get("period")));
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function changePeriod(next: Period) {
    if (next === period) return;
    touched.current = true;
    setPeriod(next);
    const url = new URL(window.location.href);
    url.searchParams.set("period", String(next));
    window.history.pushState(null, "", url);
  }

  const head = (
    <PageHead
      title="대시보드"
      actions={
        data && (
          <span role="status" aria-live="polite" className="text-caption whitespace-nowrap text-muted tabular-nums">
            <KoreaTime value={data.asOf} style="list" /> 기준
          </span>
        )
      }
    />
  );

  // The first read has not come yet, or failed with nothing to show: a skeleton while it runs, the list-style error when it failed.
  if (!data) {
    if (query.isError) {
      const error = query.error;
      return (
        <>
          {head}
          <ListError
            title="대시보드를 불러오지 못했습니다"
            description="조직과 기간은 그대로입니다. 잠시 뒤 다시 시도하세요."
            error={error instanceof ReadError ? error : undefined}
            occurredAt={query.errorUpdatedAt || undefined}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </>
      );
    }
    return (
      <>
        {head}
        <div className="flex flex-col gap-8" aria-busy="true">
          <PeriodRow period={period} onChange={changePeriod} range={null} />
          <KpiSkeleton money={money} />
          <PanelSkeleton title={trendTitle(period, money)} height={chartHeight.wide} />
          <PanelSkeleton title={money ? "상품별 매출 상위 5" : "상품별 출고 수량 상위 5"} height={5 * 44} />
          {areaOrder(role).map((key) => (
            <AreaSkeleton key={key} title={areaTitles[key]} />
          ))}
        </div>
      </>
    );
  }

  if (!data.hasProducts) {
    const canRegister = canManageProducts(role);
    return (
      <>
        {head}
        <ListEmpty
          title="아직 상품이 없습니다"
          description={
            canRegister
              ? "상품을 등록하면 매출·매입 지표와 출고 대기, 판매 불가, 초안 주문이 여기에 표시됩니다."
              : "관리자가 상품을 등록하면 여기에 지표와 할 일이 표시됩니다."
          }
        >
          {canRegister && (
            <Button asChild>
              <a href={`/o/${encodeURIComponent(orgId)}/products`}>상품 등록</a>
            </Button>
          )}
        </ListEmpty>
      </>
    );
  }

  const retry = () => void query.refetch();
  return (
    <>
      {head}
      <div data-slot="dashboard" aria-busy={busy ? true : undefined} className="flex flex-col gap-8">
        <PeriodRow period={period} onChange={changePeriod} range={data.range} />
        <div className="flex flex-col gap-3">
          <Kpis data={data} money={money} onRetry={retry} retrying={query.isFetching} />
          {money && data.excluded?.ok && <p className="text-caption text-muted">{excludedCaption(data.excluded.value)}</p>}
          {/* 단가 없는 건수를 못 읽었으면 합계가 모자란지 알 수 없다: 완전한 것처럼 그리지 않고 그 자리에 알림을 둔다. */}
          {money && data.excluded && !data.excluded.ok && (
            <AreaError
              title="단가 없는 건수를 불러오지 못했습니다"
              body="금액에서 빠진 출고·입고 건수를 알 수 없어 합계가 전부가 아닐 수 있습니다. 잠시 뒤 다시 읽어 주세요."
              problem={data.excluded.problem}
              onRetry={retry}
              retrying={query.isFetching}
            />
          )}
        </div>
        <TrendPanel data={data} money={money} narrow={narrow} onRetry={retry} retrying={query.isFetching} />
        <TopPanel data={data} money={money} orgId={orgId} narrow={narrow} onRetry={retry} retrying={query.isFetching} />
        {areaOrder(role).map((key) => (
          <TodoArea key={key} kind={key} data={data} orgId={orgId} onRetry={retry} retrying={query.isFetching} />
        ))}
      </div>
    </>
  );
}

// ---- 기간 줄 ----------------------------------------------------------------------------------------------------------------

function PeriodRow({ period, onChange, range }: { period: Period; onChange: (period: Period) => void; range: { start: string; end: string } | null }) {
  return (
    <div className="flex items-center justify-between gap-3 max-md:flex-col max-md:items-stretch">
      <div className="flex items-center gap-3 max-md:flex-col max-md:items-stretch max-md:gap-2">
        <span className="text-caption text-muted">기간</span>
        <ToggleGroup
          type="single"
          aria-label="기간"
          value={String(period)}
          onValueChange={(value) => {
            // 선택된 칸을 다시 누르면 Radix가 빈 값을 준다. 기간은 항상 하나다.
            if (value === "30" || value === "90") onChange(Number(value) as Period);
          }}
        >
          <ToggleGroupItem value="30">최근 30일</ToggleGroupItem>
          <ToggleGroupItem value="90">최근 90일</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {range && <span className="text-caption text-muted tabular-nums">{rangeText(range.start, range.end)}</span>}
    </div>
  );
}

// ---- 영역이 못 읽혔을 때 ------------------------------------------------------------------------------------------------------

// 서버가 한 영역만 못 구했다고 알린 경우(unavailable). 그 영역 안에서만 danger 알림과 [다시 읽기]를 둔다.
function AreaError({ title, body, problem, onRetry, retrying }: { title: string; body: string; problem: Unavailable; onRetry: () => void; retrying: boolean }) {
  return (
    <InlineAlert
      tone="danger"
      title={title}
      meta={
        <>
          <span>
            요청 ID <span className="font-mono text-mono-sm">{problem.requestId}</span>
          </span>
          <SupportInfo code={problem.code} status={problem.status} />
        </>
      }
      actions={
        <Button onClick={onRetry} loading={retrying}>
          <Icon icon={RotateCw} />
          다시 읽기
        </Button>
      }
    >
      {body}
    </InlineAlert>
  );
}

// ---- KPI 줄 ----------------------------------------------------------------------------------------------------------------

function KpiSkeleton({ money }: { money: boolean }) {
  return (
    <div role="status" className="grid grid-cols-3 gap-4 max-md:grid-cols-1">
      <span className="sr-only">불러오는 중입니다</span>
      {kpiLabels[money ? "money" : "quantity"].map((label) => (
        <KpiFrame key={label} label={label}>
          <Skeleton className="h-7 w-32" />
          <Skeleton className="w-44" />
        </KpiFrame>
      ))}
    </div>
  );
}

function KpiFrame({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div data-slot="kpi" className="flex min-w-0 flex-col gap-1 rounded-md border border-panel bg-surface-1 p-4">
      <span className="text-caption text-muted">{label}</span>
      {children}
    </div>
  );
}

function Kpi({ label, metric, kind, period }: { label: string; metric: Metric; kind: "money" | "quantity" | "orders"; period: Period }) {
  const compare = compareText(metric, period, kind);
  return (
    <div data-slot="kpi" className="flex min-w-0 flex-col gap-1 rounded-md border border-panel bg-surface-1 p-4">
      {/* 390px: 라벨과 값은 한 줄이고 비교 줄은 그 아래다. */}
      <div className="flex items-baseline justify-between gap-3 md:flex-col md:items-start md:gap-1">
        <span className="text-caption text-muted">{label}</span>
        <span className="text-num-lg text-strong tabular-nums">{formatMetricValue(kind, metric.value)}</span>
      </div>
      <span className="inline-flex items-center gap-1 text-caption text-muted">
        {compare.direction && <Icon icon={compare.direction === "up" ? ArrowUp : ArrowDown} />}
        {compare.text}
      </span>
    </div>
  );
}

function Kpis({ data, money, onRetry, retrying }: { data: Dashboard; money: boolean; onRetry: () => void; retrying: boolean }) {
  const block = data.metrics;
  if (!block) return null;
  if (!block.ok) {
    return <AreaError title="요약 지표를 불러오지 못했습니다" body="다른 영역은 그대로입니다. 잠시 뒤 다시 읽어 주세요." problem={block.problem} onRetry={onRetry} retrying={retrying} />;
  }
  const { first, second, shippedOrders } = block.value;
  const [firstLabel, secondLabel, ordersLabel] = kpiLabels[money ? "money" : "quantity"];
  const kind = money ? "money" : "quantity";
  return (
    <div className="grid grid-cols-3 gap-4 max-md:grid-cols-1">
      <Kpi label={firstLabel} metric={first} kind={kind} period={data.period} />
      <Kpi label={secondLabel} metric={second} kind={kind} period={data.period} />
      <Kpi label={ordersLabel} metric={shippedOrders} kind="orders" period={data.period} />
    </div>
  );
}

// ---- 패널(추세, 상위 5) ------------------------------------------------------------------------------------------------------

const panel = "flex flex-col gap-3 rounded-md border border-panel bg-surface-1 p-4";

function PanelSkeleton({ title, height }: { title: string; height: number }) {
  return (
    <section className={panel} aria-hidden="true">
      <h2 className="text-panel-title text-strong">{title}</h2>
      <Skeleton style={{ height }} className="w-full" />
    </section>
  );
}

function TrendPanel({ data, money, narrow, onRetry, retrying }: { data: Dashboard; money: boolean; narrow: boolean; onRetry: () => void; retrying: boolean }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const block = data.trend;
  const title = trendTitle(data.period, money);
  if (!block) return null;
  if (!block.ok) {
    return (
      <section className={panel} aria-labelledby="dashboard-trend">
        <h2 id="dashboard-trend" className="text-panel-title text-strong">{title}</h2>
        <AreaError title={`${title} 그래프를 불러오지 못했습니다`} body="요약 지표와 다른 영역은 그대로입니다. 잠시 뒤 다시 읽어 주세요." problem={block.problem} onRetry={onRetry} retrying={retrying} />
      </section>
    );
  }
  const trend = block.value;
  const names = seriesNames(money);
  const metrics = data.metrics?.ok ? data.metrics.value : null;
  const summary = metrics
    ? `최근 ${data.period}일 ${names.first} ${formatMetricValue(money ? "money" : "quantity", metrics.first.value)}, ${names.second} ${formatMetricValue(money ? "money" : "quantity", metrics.second.value)}. 자세한 값은 표 보기에서 읽습니다.`
    : `최근 ${data.period}일 ${title}. 자세한 값은 표 보기에서 읽습니다.`;
  return (
    <section className={panel} aria-labelledby="dashboard-trend">
      <div className="flex items-center justify-between gap-3">
        <h2 id="dashboard-trend" className="text-panel-title text-strong">{title}</h2>
        <ToggleGroup
          type="single"
          aria-label="보기 방식"
          value={view}
          onValueChange={(value) => {
            if (value === "chart" || value === "table") setView(value);
          }}
          className="max-md:w-auto"
        >
          <ToggleGroupItem value="chart">그래프</ToggleGroupItem>
          <ToggleGroupItem value="table">표</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {isQuiet(trend) && <p className="text-caption text-muted">이 기간에 출고·입고가 없습니다.</p>}
      {view === "chart" ? (
        <TrendChart trend={trend} money={money} narrow={narrow} summary={summary} />
      ) : (
        <TrendTable trend={trend} money={money} narrow={narrow} label={`${title} 표`} />
      )}
    </section>
  );
}

function TopPanel({ data, money, orgId, narrow, onRetry, retrying }: { data: Dashboard; money: boolean; orgId: string; narrow: boolean; onRetry: () => void; retrying: boolean }) {
  const block = data.topProducts;
  const title = money ? "상품별 매출 상위 5" : "상품별 출고 수량 상위 5";
  if (!block) return null;
  return (
    <section className={panel} aria-labelledby="dashboard-top">
      <h2 id="dashboard-top" className="text-panel-title text-strong">{title}</h2>
      {!block.ok ? (
        <AreaError title={`${title}를 불러오지 못했습니다`} body="다른 영역은 그대로입니다. 잠시 뒤 다시 읽어 주세요." problem={block.problem} onRetry={onRetry} retrying={retrying} />
      ) : block.value.length === 0 ? (
        <p className="text-muted">이 기간에 출고가 없습니다.</p>
      ) : (
        <TopBars rows={block.value} money={money} narrow={narrow} hrefFor={(row) => stockProductHref(orgId, row.sku, row.productId)} />
      )}
    </section>
  );
}

// ---- 할 일 표 영역 ----------------------------------------------------------------------------------------------------------

type AreaKey = "pendingApproval" | "awaitingShip" | "lowStock" | "outOfStock" | "drafts";

// 역할마다 첫째가 그 역할의 다음 행동이다(Decisions 153, 186): WAREHOUSE 출고 대기 -> 재고 부족 -> 판매 불가, SALES 판매 불가 -> 재고 부족 -> 초안,
// ADMIN 승인 대기 -> 출고 대기 -> 재고 부족 -> 판매 불가 -> 초안(승인 대기 발주 영역은 2.0 I-8이 맨 앞에 더했고 ADMIN의 응답에만 있다).
function areaOrder(role: string): AreaKey[] {
  if (role === "WAREHOUSE") return ["awaitingShip", "lowStock", "outOfStock"];
  if (role === "SALES") return ["outOfStock", "lowStock", "drafts"];
  return ["pendingApproval", "awaitingShip", "lowStock", "outOfStock", "drafts"];
}

const areaTitles: Record<AreaKey, string> = { pendingApproval: "승인 대기", awaitingShip: "출고 대기", lowStock: "재고 부족", outOfStock: "판매 불가", drafts: "초안 주문" };
const areaUnits: Record<AreaKey, string> = { pendingApproval: "건", awaitingShip: "건", lowStock: "개", outOfStock: "개", drafts: "건" };
const areaEmpty: Record<AreaKey, string> = {
  pendingApproval: "승인을 기다리는 발주가 없습니다",
  awaitingShip: "출고를 기다리는 주문이 없습니다.",
  lowStock: "안전재고 아래인 상품이 없습니다.",
  outOfStock: "판매 가능 수량이 0인 상품이 없습니다.",
  drafts: "확정을 기다리는 초안이 없습니다.",
};

function areaListHref(kind: AreaKey, orgId: string): string {
  const id = encodeURIComponent(orgId);
  // 출고 대기: confirmed and partly shipped orders together (2.0 I-4, E2-10).
  if (kind === "awaitingShip") return `/o/${id}/orders?status=${awaitingShipStatus}`;
  // 승인 대기 전체 보기: S15의 승인 대기 필터다(Decisions 186).
  if (kind === "pendingApproval") return `${purchaseOrdersListHref(orgId)}?status=PENDING_APPROVAL`;
  if (kind === "drafts") return `/o/${id}/orders?status=DRAFT`;
  if (kind === "lowStock") return lowStockAreaHref(orgId);
  return `/o/${id}/inventory?stock_state=OUT_OF_STOCK`;
}

function AreaHead({ kind, count, href }: { kind: AreaKey; count: number | null; href: string | null }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-3">
      <h2 id={`dashboard-${kind}`} className="text-panel-title text-strong">
        {areaTitles[kind]}
        {count !== null && <span className="ml-2 tabular-nums">{`${formatCount(count)}${areaUnits[kind]}`}</span>}
      </h2>
      {href && <a href={href}>{`${areaTitles[kind]} 전체 보기`}</a>}
    </div>
  );
}

// 읽기 시작 300ms까지는 제목만, 넘으면 행 5개 스켈레톤이다.
const orderColumns = [
  { header: "주문 번호", width: 112 },
  { header: "품목 요약", width: 200 },
  { header: "총 수량", width: 40, align: "right" as const },
  { header: "시각", width: 88 },
];

function AreaSkeleton({ title }: { title: string }) {
  const show = useDelayedFlag(true, skeletonDelayMs);
  return (
    <section aria-busy="true" aria-label={title}>
      <h2 className="mb-3 text-panel-title text-strong">{title}</h2>
      {show && <ListLoading tableLabel={`${title} 불러오는 중`} columns={orderColumns} rows={5} foot={false} label={`${title}을 불러오는 중입니다`} />}
    </section>
  );
}

function TodoArea({ kind, data, orgId, onRetry, retrying }: { kind: AreaKey; data: Dashboard; orgId: string; onRetry: () => void; retrying: boolean }) {
  const block = data[kind] as Block<Area<OrderRow | StockRow | LowStockRow | PendingApprovalRow>> | null;
  if (!block) return null;
  const title = areaTitles[kind];
  if (!block.ok) {
    return (
      <section aria-labelledby={`dashboard-${kind}`}>
        <AreaHead kind={kind} count={null} href={null} />
        <AreaError title={`${title} 목록을 불러오지 못했습니다`} body="다른 영역은 그대로입니다. 잠시 뒤 다시 읽어 주세요." problem={block.problem} onRetry={onRetry} retrying={retrying} />
      </section>
    );
  }
  const { count, rows } = block.value;
  return (
    <section data-area={kind} aria-labelledby={`dashboard-${kind}`}>
      <AreaHead kind={kind} count={count} href={count > 0 ? areaListHref(kind, orgId) : null} />
      {rows.length === 0 ? (
        <p className="text-muted">{areaEmpty[kind]}</p>
      ) : kind === "pendingApproval" ? (
        <PendingApprovalTable rows={rows as PendingApprovalRow[]} orgId={orgId} />
      ) : kind === "lowStock" ? (
        <LowStockTable rows={rows as LowStockRow[]} orgId={orgId} />
      ) : kind === "outOfStock" ? (
        <OutOfStockTable rows={rows as StockRow[]} orgId={orgId} />
      ) : (
        <OrderTable kind={kind} rows={rows as OrderRow[]} orgId={orgId} />
      )}
    </section>
  );
}

const linkClass = "inline-block rounded-xs text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring";

// 승인 대기 영역(2.0 I-8, SB-ERP-S09-1440-areas 2번, SB-ERP-S09-390-areas): 발주 번호(링크, S16으로) · 공급처 · 합계 · 요청자 · 요청 시각. 요청이 오래된 순이다.
// 합계는 서버가 계산한 값이다. 768px 미만은 번호 아래에 공급처, 오른쪽에 합계와 요청 시각을 둔 두 줄 행이다.
function PendingApprovalTable({ rows, orgId }: { rows: PendingApprovalRow[]; orgId: string }) {
  return (
    <Table label="승인 대기 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>발주 번호</TableHead>
          <TableHead className="max-md:hidden">공급처</TableHead>
          <TableHead className="num">합계</TableHead>
          <TableHead className="max-md:hidden">요청자</TableHead>
          <TableHead className="w-35 max-md:hidden">요청 시각</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="max-md:relative">
            <TableCell className="max-md:py-2">
              <a href={purchaseOrderDetailHref(orgId, row.id)} className={`${linkClass} font-mono text-mono-sm whitespace-nowrap max-md:after:absolute max-md:after:inset-0`}>
                {row.poNo}
              </a>
              <span className="block max-w-60 truncate text-caption leading-4 text-muted md:hidden">{`${row.supplierName} · ${row.requestedBy}`}</span>
            </TableCell>
            <TableCell className="max-w-0 truncate text-default max-md:hidden" title={row.supplierName}>
              {row.supplierName}
            </TableCell>
            <TableCell className="num max-md:py-2">
              {formatWon(row.totalAmount)}
              <KoreaTime value={row.at} style="list" className="block pt-1 text-caption leading-4 text-muted md:hidden" />
            </TableCell>
            <TableCell className="max-md:hidden">{row.requestedBy}</TableCell>
            <TableCell className="text-muted tabular-nums max-md:hidden">
              <KoreaTime value={row.at} style="list" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function OrderTable({ kind, rows, orgId }: { kind: "awaitingShip" | "drafts"; rows: OrderRow[]; orgId: string }) {
  const awaiting = kind === "awaitingShip";
  const title = areaTitles[kind];
  return (
    <Table label={`${title} 목록`}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>주문 번호</TableHead>
          {awaiting && <TableHead className="w-30">상태</TableHead>}
          <TableHead className="max-md:hidden">품목 요약</TableHead>
          <TableHead className="num max-md:hidden">총 수량</TableHead>
          <TableHead className="w-35 max-md:hidden">{awaiting ? "확정 시각" : "최종 변경"}</TableHead>
          {!awaiting && <TableHead className="w-px md:hidden">최종 변경</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const summary = itemSummary(row.firstProductName, row.lineCount);
          return (
            <TableRow key={row.id} className="max-md:relative">
              <TableCell className="max-md:py-2">
                <a href={orderDetailHref(orgId, row.id)} className={`${linkClass} font-mono text-mono-sm whitespace-nowrap max-md:after:absolute max-md:after:inset-0`}>
                  {row.orderNo}
                </a>
                <span className="block max-w-60 truncate text-caption leading-4 text-muted md:hidden">{summary}</span>
              </TableCell>
              {awaiting && (
                <TableCell className="max-md:py-2">
                  {/* The row names its status: 확정 or 일부 출고 (a row from before the field existed is a confirmed order). */}
                  <StatusBadge status={row.status !== null && isStatus(row.status) ? row.status : "CONFIRMED"} />
                  <KoreaTime value={row.at} style="list" className="block pt-1 text-caption leading-4 text-muted md:hidden" />
                </TableCell>
              )}
              <TableCell className="max-w-0 truncate text-default max-md:hidden" title={summary || undefined}>
                {summary}
              </TableCell>
              <TableCell className="num max-md:hidden">{formatCount(row.totalQuantity)}</TableCell>
              <TableCell className="text-muted tabular-nums max-md:hidden">
                <KoreaTime value={row.at} style="list" />
              </TableCell>
              {!awaiting && (
                <TableCell className="w-px text-caption text-muted tabular-nums md:hidden">
                  <KoreaTime value={row.at} style="list" />
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// 재고 부족 영역(2.0 기능 3, SB-ERP-S09-1440-areas 4번, SB-ERP-S09-390-areas 2번): 상품(링크, 아래 SKU) · 판매 가능 · 안전재고. 판매 가능은 참고 값 모양의
// text-strong 16/500이다. 판매 가능이 적은 순이고 판매 가능 0은 판매 불가 영역이 맡는다(서버가 나눠 보낸다). 768px 미만은 두 줄 행이다: 오른쪽에 판매 가능, 그 아래 「안전재고 n」(caption).
function LowStockTable({ rows, orgId }: { rows: LowStockRow[]; orgId: string }) {
  return (
    <Table label="재고 부족 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>상품</TableHead>
          <TableHead className="num w-28 max-md:hidden">판매 가능</TableHead>
          <TableHead className="num w-28 max-md:hidden">안전재고</TableHead>
          <TableHead className="num w-px md:hidden">판매 가능</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.productId}>
            <TableCell className="py-2">
              <a href={stockProductHref(orgId, row.sku, row.productId)} className={linkClass}>
                {row.name}
              </a>
              <span className="block font-mono text-mono-sm text-muted">{row.sku}</span>
            </TableCell>
            <TableCell className="num max-md:hidden">
              <Quantity value={row.available} size="key" tone="strong" />
            </TableCell>
            <TableCell className="num max-md:hidden">
              <Quantity value={row.safetyStock} />
            </TableCell>
            <TableCell className="w-px py-2 text-right md:hidden">
              <Quantity value={row.available} size="key" tone="strong" className="block" />
              <span className="block text-caption whitespace-nowrap text-muted tabular-nums">{`안전재고 ${formatCount(row.safetyStock)}`}</span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function OutOfStockTable({ rows, orgId }: { rows: StockRow[]; orgId: string }) {
  return (
    <Table label="판매 불가 목록">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>상품</TableHead>
          <TableHead className="w-40">0이 된 시각</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.productId}>
            <TableCell className="py-2">
              <a href={stockProductHref(orgId, row.sku, row.productId)} className={linkClass}>
                {row.name}
              </a>
              <span className="block font-mono text-mono-sm text-muted">{row.sku}</span>
            </TableCell>
            <TableCell className="text-muted tabular-nums">
              <KoreaTime value={row.at} style="list" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
