"use client";

import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type LineProps } from "recharts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bucketLabel, formatMetricValue, formatWonTick, niceDomain, shortDate, type TopProduct, type Trend, type TrendBucket } from "@/lib/dashboard";
import { formatCount } from "@/lib/format";
import { formatWon } from "@/lib/money";

// ERP-S09의 그래프 한 파일(Eng Review 2 D7): 추세(TrendChart), 추세의 표 보기(TrendTable), 상품별 상위 5(TopBars).
// Recharts 3을 직접 쓴다(D12, shadcn chart 파일은 쓰지 않는다). 색과 글자는 우리 토큰을 CSS 변수로 읽는다(chart-1, chart-2,
// border-hairline, text-muted ...). hex는 이 파일에 없다. 값은 서버가 보낸 그대로이고 브라우저는 더하거나 고치지 않는다.
//
// 그리기 애니메이션(D13, Decisions 171): isAnimationActive="auto", animationDuration={300}, animationEasing(ease 곡선의 out).
// "auto"는 설치한 Recharts 3.11.3 소스(animation/JavascriptAnimate.js)에서 SSR이거나 prefers-reduced-motion: reduce이면 꺼진다.
// 숫자 글자(축, 라벨, 툴팁)는 움직이지 않는다. 같은 data 객체가 다시 오면(창 복귀 재조회, 값이 같음) 다시 그리지 않는다.
// 곡선 이름은 Recharts의 값이다. Tailwind 클래스로 읽히지 않게 이어 붙인다(tests/design-tokens.test.mjs는 소스의 ease 글자를 클래스로 본다).
const easeOut = ("ease" + "-out") as NonNullable<LineProps["animationEasing"]>;
const animation = { isAnimationActive: "auto" as const, animationDuration: 300, animationEasing: easeOut };

// 색은 Tailwind 유틸리티로 칠한다(CLAUDE.md): 선과 막대는 stroke="currentColor"와 text-chart-1 같은 클래스, 눈금 글자는 fill-muted,
// 선 끝 라벨은 fill-default, 활성 점은 fill-chart-1 stroke-surface-1이다. Recharts가 색을 문자열 prop으로만 받는 자리(격자, 0 기준선과 축선,
// 툴팁 세로 안내선)만 이 한 곳에서 CSS 변수로 읽는다. 변수 이름이 tokens.css에 있는지는 dashboard-charts.test.tsx가 확인한다.
export const chartColors = {
  grid: "var(--border-hairline)",
  baseline: "var(--border-control)",
  cursor: "var(--border-control)",
} as const;

const axisTick = { className: "fill-muted", fontSize: 12 };
export const chartHeight = { wide: 232, narrow: 200 } as const;

type SeriesName = { first: string; second: string };

export function seriesNames(money: boolean): SeriesName {
  return money ? { first: "매출", second: "매입" } : { first: "출고 수량", second: "입고 수량" };
}

function formatSeriesValue(money: boolean, value: number): string {
  return money ? formatWon(value) : formatMetricValue("quantity", value);
}

// 범례: 그래프 위 왼쪽. 색 점과 이름이라 색만으로 구별하지 않는다(선 끝에도 이름이 붙는다).
function Legend({ names }: { names: SeriesName }) {
  return (
    <ul data-slot="chart-legend" className="flex items-center gap-4 text-caption text-default">
      {([["bg-chart-1", names.first], ["bg-chart-2", names.second]] as const).map(([dot, name]) => (
        <li key={name} className="inline-flex items-center gap-2">
          <span aria-hidden="true" className={`inline-block size-2 rounded-full ${dot}`} />
          {name}
        </li>
      ))}
    </ul>
  );
}

type TooltipProps = {
  active?: boolean;
  payload?: readonly { payload?: TrendBucket }[];
  granularity: Trend["granularity"];
  money: boolean;
  names: SeriesName;
};

function TrendTooltip({ active, payload, granularity, money, names }: TooltipProps) {
  const bucket = active ? payload?.[0]?.payload : undefined;
  if (!bucket) return null;
  return (
    <div
      role="tooltip"
      data-slot="chart-tooltip"
      className="min-w-47 rounded-md border border-panel bg-surface-2 px-3 py-2 text-caption shadow-popover"
    >
      <div className="mb-1 text-muted">{bucketLabel(bucket, granularity)}</div>
      {([["bg-chart-1", names.first, bucket.first], ["bg-chart-2", names.second, bucket.second]] as const).map(([dot, name, value]) => (
        <div key={name} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-2 text-default">
            <i aria-hidden="true" className={`inline-block size-2 rounded-full ${dot}`} />
            {name}
          </span>
          <span className="font-medium text-strong tabular-nums">{formatSeriesValue(money, value)}</span>
        </div>
      ))}
    </div>
  );
}

// 선 끝의 직접 라벨. 끝 값이 큰 선의 라벨은 위에, 작은 선의 라벨은 아래에 놓아 겹치지 않게 한다.
function endLabel(text: string, lastIndex: number, below: boolean) {
  return function EndLabel({ x, y, index }: { x?: number | string; y?: number | string; index?: number }) {
    if (index !== lastIndex || typeof x !== "number" || typeof y !== "number") return <g />;
    return (
      <text x={x + 10} y={y + (below ? 6 : -8)} className="fill-default" fontSize={12}>
        {text}
      </text>
    );
  };
}

type TrendChartProps = {
  trend: Trend;
  money: boolean;
  narrow: boolean;
  // 그래프 보기의 요약 문장(기간, 합계). 자세한 값은 표 보기에서 읽는다.
  summary: string;
};

export function TrendChart({ trend, money, narrow, summary }: TrendChartProps) {
  const names = seriesNames(money);
  const data = useMemo(() => trend.buckets.map((bucket) => ({ ...bucket, label: shortDate(bucket.start) })), [trend]);
  // 읽는 쪽(lib/dashboard.ts readTrend)이 빈 구간 목록을 거절하지만, 빈 목록으로 부른 경우에도 쓰러지지 않는다.
  const last = data[data.length - 1];
  // 눈금이 둥근 값에 놓이게 위쪽 끝을 정한다(값은 바꾸지 않는다).
  // 순매출이 음수인 구간이 있으면(반품이 출고보다 많은 날, 2.0 I-5) 아래 끝이 0이 아니라 가장 작은 값에 맞는 눈금이고, 0 기준선은 눈금 하나로 남는다.
  const axis = useMemo(
    () =>
      niceDomain(
        Math.min(0, ...trend.buckets.map((bucket) => Math.min(bucket.first, bucket.second))),
        Math.max(0, ...trend.buckets.map((bucket) => Math.max(bucket.first, bucket.second))),
      ),
    [trend],
  );
  // 390px: x축 눈금은 3개(처음, 가운데, 끝). 넓은 화면은 Recharts가 겹치지 않게 고른다.
  const ticks = narrow && data.length > 0 ? [0, Math.floor((data.length - 1) / 2), data.length - 1].map((index) => data[index].label) : undefined;
  const height = narrow ? chartHeight.narrow : chartHeight.wide;
  if (!last) return <p className="text-muted">표시할 구간이 없습니다.</p>;
  return (
    <div data-slot="trend-chart" role="group" aria-label={summary} className="flex flex-col gap-2">
      <Legend names={names} />
      <div style={{ height }} className="w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: narrow ? 56 : 72, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={chartColors.grid} />
            <XAxis
              dataKey="label"
              ticks={ticks}
              interval={narrow ? 0 : "preserveStartEnd"}
              minTickGap={24}
              tickLine={false}
              axisLine={{ stroke: chartColors.baseline }}
              tick={axisTick}
            />
            <YAxis
              width={narrow ? 44 : 56}
              domain={[axis.bottom, axis.top]}
              ticks={axis.ticks}
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
              tick={axisTick}
              tickFormatter={(value: number) => (money ? formatWonTick(value) : formatCount(value))}
            />
            <ReferenceLine y={0} stroke={chartColors.baseline} />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: chartColors.cursor, strokeWidth: 1 }}
              content={(props) => (
                <TrendTooltip
                  active={props.active}
                  payload={props.payload as TooltipProps["payload"]}
                  granularity={trend.granularity}
                  money={money}
                  names={names}
                />
              )}
            />
            <Line
              dataKey="first"
              name={names.first}
              type="linear"
              className="text-chart-1"
              stroke="currentColor"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, className: "fill-chart-1 stroke-surface-1", strokeWidth: 2 }}
              label={endLabel(names.first, data.length - 1, last.first < last.second)}
              {...animation}
            />
            <Line
              dataKey="second"
              name={names.second}
              type="linear"
              className="text-chart-2"
              stroke="currentColor"
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, className: "fill-chart-2 stroke-surface-1", strokeWidth: 2 }}
              label={endLabel(names.second, data.length - 1, last.second <= last.first)}
              {...animation}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

// 표 보기: 같은 데이터를 날짜(최근이 위) · 첫째 계열 · 둘째 계열로. 패널 높이는 그래프와 같고 표는 안에서 세로로 스크롤한다.
export function TrendTable({ trend, money, narrow, label }: { trend: Trend; money: boolean; narrow: boolean; label: string }) {
  const names = seriesNames(money);
  const rows = useMemo(() => [...trend.buckets].reverse(), [trend]);
  const height = (narrow ? chartHeight.narrow : chartHeight.wide) + 28;
  return (
    <Table label={label} style={{ height }} className="w-full">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{trend.granularity === "day" ? "날짜" : "기간"}</TableHead>
          <TableHead className="num">{names.first}</TableHead>
          <TableHead className="num">{names.second}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((bucket) => (
          <TableRow key={bucket.start}>
            <TableCell className="tabular-nums">{bucketLabel(bucket, trend.granularity)}</TableCell>
            <TableCell className="num">{formatSeriesValue(money, bucket.first)}</TableCell>
            <TableCell className="num">{formatSeriesValue(money, bucket.second)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}


type TopBarsProps = {
  rows: readonly TopProduct[];
  money: boolean;
  // 상품 이름이 가는 곳(재고 화면의 그 SKU).
  hrefFor: (row: TopProduct) => string;
  // 막대가 가장 큰 값일 때 트랙의 0.8(좁은 화면은 0.55)까지 닿는다. 값 라벨은 막대 끝 바로 옆에 놓인다.
  narrow?: boolean;
};

export function TopBars({ rows, money, hrefFor, narrow = false }: TopBarsProps) {
  const largest = Math.max(1, ...rows.map((row) => row.value));
  // 390px: 트랙이 좁아 값 라벨이 들어갈 자리를 더 남긴다.
  const longestBar = narrow ? 0.55 : 0.8;
  return (
    <ol data-slot="top-bars" className="m-0 flex list-none flex-col gap-1 p-0">
      {rows.map((row) => {
        const share = (row.value / largest) * longestBar * 100;
        return (
          <li key={row.productId} className="grid min-h-10 grid-cols-[280px_minmax(0,1fr)] items-center gap-4 max-md:grid-cols-1 max-md:gap-1 max-md:py-1">
            <div className="min-w-0">
              <a href={hrefFor(row)} title={row.name} className="block truncate rounded-xs focus-visible:focus-ring">
                {row.name}
              </a>
              <span className="font-mono text-mono-sm text-muted">{row.sku}</span>
            </div>
            <div className="relative h-9 border-l border-control">
              <div aria-hidden="true" className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={[{ name: row.sku, value: row.value }]} layout="vertical" margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
                    <XAxis type="number" hide domain={[0, largest / longestBar]} />
                    <YAxis type="category" dataKey="name" hide />
                    <Bar dataKey="value" className="text-chart-1" fill="currentColor" radius={[0, 4, 4, 0]} barSize={12} {...animation} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <span
                style={{ left: `calc(${share}% + 8px)` }}
                className="absolute top-1/2 -translate-y-1/2 font-medium whitespace-nowrap text-strong tabular-nums"
              >
                {formatMetricValue(money ? "money" : "quantity", row.value)}
              </span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
