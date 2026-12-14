// ERP-S09 대시보드(1.0 기능 6): the request path, the checked shape of `GET dashboard/` and the sentences built from its numbers.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).
//
// Every number on the screen is a number the server sent (DESIGN Decisions 165, 167): nothing here adds, rounds or corrects a
// value. The one thing computed in the browser is how a server number is written (1,234,000원, 120만 on an axis tick).

import { formatCount } from "./format.ts";
import { formatWon } from "./money.ts";

export type Period = 30 | 90;

export const periods: readonly Period[] = [30, 90];

// The address's ?period=. A missing or unknown value reads as 30 (SB-ERP-S09 4번: the screen corrects it, the 400 is never shown).
export function parsePeriod(raw: string | null | undefined): Period {
  return raw === "90" ? 90 : 30;
}

export function isPeriodValue(raw: string | null | undefined): boolean {
  return raw === "30" || raw === "90";
}

export function dashboardApiPath(orgId: string, period: Period): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/dashboard/?period=${period}`;
}

// A section the server could not work out: it names it in `unavailable` and leaves the section's own key null.
export type Unavailable = { code: string; status: number; requestId: string };
export type Block<T> = { ok: true; value: T } | { ok: false; problem: Unavailable };

// previousIncomplete: the previous period holds shipments or receipts without a saved price, so its total is short and the server sends no
// percent (changePercent null). That is not the same as 「기록 없음」: the line says why there is no comparison.
export type Metric = { value: number; previous: number; changePercent: number | null; previousIncomplete: boolean };
// money: 매출 · 매입 (ADMIN, SALES). quantity: 출고 수량 · 입고 수량 (WAREHOUSE). The server leaves every money key out for WAREHOUSE.
export type Metrics =
  | { kind: "money"; first: Metric; second: Metric; shippedOrders: Metric }
  | { kind: "quantity"; first: Metric; second: Metric; shippedOrders: Metric };

// first = 매출 or 출고 수량, second = 매입 or 입고 수량. `start` and `end` are Korea dates (YYYY-MM-DD), end included.
export type TrendBucket = { start: string; end: string; first: number; second: number };
export type Trend = { granularity: "day" | "week"; buckets: TrendBucket[] };

export type TopProduct = { productId: string; sku: string; name: string; value: number };
// returned (2.0 I-5): the returns of shipped goods that had no saved price (their amount could not be taken off). A body from before the field existed has 0.
export type Excluded = { shipped: number; received: number; returned: number };

export type OrderRow = {
  id: string;
  orderNo: string;
  lineCount: number;
  firstProductName: string | null;
  totalQuantity: number;
  // 출고 대기 rows say which of the two statuses they are in (CONFIRMED or PARTIALLY_SHIPPED, 2.0 I-4); the drafts have none (null).
  status: string | null;
  // confirmed_at (출고 대기) or updated_at (초안).
  at: string;
};
export type StockRow = { productId: string; sku: string; name: string; at: string };
// 재고 부족 영역(2.0 기능 3): 판매 가능과 안전재고는 서버가 보낸 값이다. 영역은 판매 가능 1 이상인 부족만 담는다(판매 불가와 겹치지 않는다).
export type LowStockRow = { productId: string; sku: string; name: string; available: number; safetyStock: number };
// 승인 대기 발주 영역(2.0 I-8, ADMIN만): 합계는 서버가 Σ 수량 x 단가로 계산한 값이고 요청자는 표시 이름이다. 요청이 오래된 순으로 최대 5행이다.
export type PendingApprovalRow = { id: string; poNo: string; supplierName: string; totalAmount: number; requestedBy: string; at: string };
export type Area<T> = { count: number; rows: T[] };

export type Dashboard = {
  asOf: string;
  period: Period;
  hasProducts: boolean;
  // Korea dates of the period, both included.
  range: { start: string; end: string } | null;
  metrics: Block<Metrics> | null;
  trend: Block<Trend> | null;
  topProducts: Block<TopProduct[]> | null;
  // null for WAREHOUSE (the server leaves the key out).
  excluded: Block<Excluded> | null;
  // null when the person is not an admin (the server leaves the area out).
  pendingApproval: Block<Area<PendingApprovalRow>> | null;
  awaitingShip: Block<Area<OrderRow>> | null;
  // null when the server sent no such area (a server from before 2.0 기능 3).
  lowStock: Block<Area<LowStockRow>> | null;
  outOfStock: Block<Area<StockRow>> | null;
  drafts: Block<Area<OrderRow>> | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function readMetric(value: unknown): Metric | null {
  if (!isRecord(value) || !isInt(value.value) || !isInt(value.previous)) return null;
  const percent = value.change_percent;
  if (percent !== null && !isInt(percent)) return null;
  const incomplete = value.previous_incomplete;
  if (incomplete !== undefined && typeof incomplete !== "boolean") return null;
  return { value: value.value, previous: value.previous, changePercent: percent, previousIncomplete: incomplete === true };
}

function readMetrics(value: unknown, money: boolean): Metrics | null {
  if (!isRecord(value)) return null;
  const first = readMetric(money ? value.revenue : value.shipped_quantity);
  const second = readMetric(money ? value.purchases : value.received_quantity);
  const shippedOrders = readMetric(value.shipped_orders);
  if (!first || !second || !shippedOrders) return null;
  return { kind: money ? "money" : "quantity", first, second, shippedOrders };
}

function readTrend(value: unknown, money: boolean): Trend | null {
  // An empty bucket list has nothing to draw (the server always sends one bucket per day or week of the period): not the documented shape.
  if (!isRecord(value) || (value.granularity !== "day" && value.granularity !== "week") || !Array.isArray(value.buckets) || value.buckets.length === 0) return null;
  const buckets: TrendBucket[] = [];
  for (const raw of value.buckets) {
    if (!isRecord(raw)) return null;
    const first = money ? raw.revenue : raw.shipped_quantity;
    const second = money ? raw.purchases : raw.received_quantity;
    if (!isText(raw.start) || !isText(raw.end) || !isInt(first) || !isInt(second)) return null;
    buckets.push({ start: raw.start, end: raw.end, first, second });
  }
  return { granularity: value.granularity, buckets };
}

function readTop(value: unknown, money: boolean): TopProduct[] | null {
  if (!Array.isArray(value)) return null;
  const rows: TopProduct[] = [];
  for (const raw of value) {
    const amount = isRecord(raw) ? (money ? raw.revenue : raw.shipped_quantity) : undefined;
    if (!isRecord(raw) || !isText(raw.product_id) || !isText(raw.sku) || !isText(raw.name) || !isInt(amount)) return null;
    rows.push({ productId: raw.product_id, sku: raw.sku, name: raw.name, value: amount });
  }
  return rows;
}

function readExcluded(value: unknown): Excluded | null {
  if (!isRecord(value) || !isInt(value.shipped) || !isInt(value.received)) return null;
  const returned = value.returned === undefined ? 0 : value.returned;
  if (!isInt(returned)) return null;
  return { shipped: value.shipped, received: value.received, returned };
}

function readOrderRows(value: unknown, timeKey: "confirmed_at" | "updated_at"): OrderRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: OrderRow[] = [];
  for (const raw of value) {
    if (
      !isRecord(raw) || !isText(raw.id) || !isText(raw.order_no) || !isInt(raw.line_count) ||
      !(raw.first_product_name === null || isText(raw.first_product_name)) || !isInt(raw.total_quantity) || !isText(raw[timeKey])
    ) return null;
    rows.push({ id: raw.id, orderNo: raw.order_no, lineCount: raw.line_count, firstProductName: raw.first_product_name, totalQuantity: raw.total_quantity, status: isText(raw.status) ? raw.status : null, at: raw[timeKey] });
  }
  return rows;
}

function readPendingApprovalRows(value: unknown): PendingApprovalRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: PendingApprovalRow[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !isText(raw.id) || !isText(raw.po_no) || !isText(raw.supplier_name) || !isInt(raw.total_amount) || typeof raw.requested_by !== "string" || !isText(raw.submitted_at)) return null;
    rows.push({ id: raw.id, poNo: raw.po_no, supplierName: raw.supplier_name, totalAmount: raw.total_amount, requestedBy: raw.requested_by, at: raw.submitted_at });
  }
  return rows;
}

function readStockRows(value: unknown): StockRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: StockRow[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !isRecord(raw.product) || !isText(raw.updated_at)) return null;
    const { id, sku, name } = raw.product;
    if (!isText(id) || !isText(sku) || !isText(name)) return null;
    rows.push({ productId: id, sku, name, at: raw.updated_at });
  }
  return rows;
}

function readLowStockRows(value: unknown): LowStockRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: LowStockRow[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || !isRecord(raw.product) || !isInt(raw.available) || !isInt(raw.safety_stock)) return null;
    const { id, sku, name } = raw.product;
    if (!isText(id) || !isText(sku) || !isText(name)) return null;
    rows.push({ productId: id, sku, name, available: raw.available, safetyStock: raw.safety_stock });
  }
  return rows;
}

function readUnavailable(value: unknown): Unavailable | null {
  if (!isRecord(value) || !isText(value.code) || !isInt(value.status) || !isText(value.request_id)) return null;
  return { code: value.code, status: value.status, requestId: value.request_id };
}

// The stock screen's row for one product: the list narrowed by the SKU (a prefix filter, so a longer SKU that starts the same can be listed
// too) and the product itself selected by id (ERP-S03 ?product=), which is exact.
export function stockProductHref(orgId: string, sku: string, productId: string): string {
  return `/o/${encodeURIComponent(orgId)}/inventory?sku=${encodeURIComponent(sku)}&product=${encodeURIComponent(productId)}`;
}

// One section: its own value, or the server's note that it failed. `undefined` (key absent) is `null`: the role has no such section.
function readBlock<T>(body: Record<string, unknown>, key: string, unavailable: Record<string, unknown>, read: (value: unknown) => T | null): Block<T> | null | "bad" {
  if (key in unavailable) {
    const problem = readUnavailable(unavailable[key]);
    return problem ? { ok: false, problem } : "bad";
  }
  const raw = body[key];
  if (raw === undefined) return null;
  const value = read(raw);
  return value === null ? "bad" : { ok: true, value };
}

function readAreaOf(rows: (value: unknown) => unknown[] | null) {
  return (value: unknown) => {
    if (!isRecord(value) || !isInt(value.count)) return null;
    const read = rows(value.rows);
    return read === null ? null : { count: value.count, rows: read };
  };
}

// `money` is whether the person's role is ADMIN or SALES: the shape of a WAREHOUSE answer has other keys, and a money key in a WAREHOUSE
// answer is not read at all. null: the body is not the documented shape.
export function parseDashboard(data: unknown, money: boolean): Dashboard | null {
  if (!isRecord(data) || !isText(data.as_of) || (data.period !== 30 && data.period !== 90) || typeof data.has_products !== "boolean") return null;
  const unavailable = data.unavailable === undefined ? {} : data.unavailable;
  if (!isRecord(unavailable)) return null;
  const result: Dashboard = {
    asOf: data.as_of,
    period: data.period,
    hasProducts: data.has_products,
    range: null,
    metrics: null,
    trend: null,
    topProducts: null,
    excluded: null,
    pendingApproval: null,
    awaitingShip: null,
    lowStock: null,
    outOfStock: null,
    drafts: null,
  };
  if (!data.has_products) return result;

  const range = data.range;
  if (!isRecord(range) || !isText(range.start) || !isText(range.end)) return null;
  result.range = { start: range.start, end: range.end };

  const areas = isRecord(data.areas) ? data.areas : null;
  if (!areas) return null;
  const blocks = [
    readBlock(data, "metrics", unavailable, (value) => readMetrics(value, money)),
    readBlock(data, "trend", unavailable, (value) => readTrend(value, money)),
    readBlock(data, "top_products", unavailable, (value) => readTop(value, money)),
    money ? readBlock(data, "excluded", unavailable, readExcluded) : null,
    readBlock(areas, "pending_approval", unavailable, readAreaOf(readPendingApprovalRows)),
    readBlock(areas, "awaiting_ship", unavailable, readAreaOf((rows) => readOrderRows(rows, "confirmed_at"))),
    readBlock(areas, "low_stock", unavailable, readAreaOf(readLowStockRows)),
    readBlock(areas, "out_of_stock", unavailable, readAreaOf(readStockRows)),
    readBlock(areas, "drafts", unavailable, readAreaOf((rows) => readOrderRows(rows, "updated_at"))),
  ];
  if (blocks.includes("bad")) return null;
  [result.metrics, result.trend, result.topProducts, result.excluded, result.pendingApproval, result.awaitingShip, result.lowStock, result.outOfStock, result.drafts] =
    blocks as [Dashboard["metrics"], Dashboard["trend"], Dashboard["topProducts"], Dashboard["excluded"], Dashboard["pendingApproval"], Dashboard["awaitingShip"], Dashboard["lowStock"], Dashboard["outOfStock"], Dashboard["drafts"]];
  // A money role's answer must carry the money keys it should have: a missing metrics block is a wrong shape, not an empty one.
  if (result.metrics === null || result.trend === null || result.topProducts === null) return null;
  return result;
}

// ---- how a server number is written ----------------------------------------------------------------------------------------

// 「11-11」 from a Korea date string.
export function shortDate(date: string): string {
  return date.slice(5);
}

export function rangeText(start: string, end: string): string {
  return `${shortDate(start)} ~ ${shortDate(end)}`;
}

// 12-03 (목): the weekday of a Korea date. The date is read as a plain calendar date, so the weekday does not depend on the machine's zone.
const weekdays = ["일", "월", "화", "수", "목", "금", "토"] as const;
export function bucketLabel(bucket: Pick<TrendBucket, "start" | "end">, granularity: "day" | "week"): string {
  if (granularity === "week") return rangeText(bucket.start, bucket.end);
  const [year, month, day] = bucket.start.split("-").map(Number);
  const weekday = weekdays[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  return `${shortDate(bucket.start)} (${weekday})`;
}

// An axis tick only: 120만, 3.5억 (the tooltip and the table write the whole amount, DESIGN Decisions 167).
export function formatWonTick(value: number): string {
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 100_000_000) return `${trim(value / 100_000_000)}억`;
  if (abs >= 10_000) return `${trim(value / 10_000)}만`;
  return formatCount(value);
}

// One decimal at most, none when it is .0 (1.5억, 3억). The thousands comma is for the whole part only. A negative value (a net revenue below 0) keeps its minus sign (−1.5억).
function trim(value: number): string {
  if (value < 0) return `−${trim(-value)}`;
  const rounded = Math.round(value * 10) / 10;
  const whole = Math.trunc(rounded);
  return rounded === whole ? formatCount(whole) : `${formatCount(whole)}.${Math.round((rounded - whole) * 10)}`;
}

// The unit of each KPI: 원 for money, 개 for a quantity, 건 for orders.
export function formatMetricValue(kind: "money" | "quantity" | "orders", value: number): string {
  if (kind === "money") return formatWon(value);
  return kind === "orders" ? `${formatCount(value)}건` : `${formatCount(value)}개`;
}

// The line under a KPI value (DESIGN KPI 칸): 직전 30일보다 12% 많음 (1,100,000원) / 직전 30일 기록 없음.
// `direction` is for the arrow icon that goes with the words (never alone, never coloured).
export function compareText(metric: Metric, period: Period, kind: "money" | "quantity" | "orders"): { text: string; direction: "up" | "down" | null } {
  // The previous total is short of the rows that had no price then: say so instead of a percent (or 「기록 없음」, which would be false).
  if (metric.previousIncomplete) return { text: `직전 ${period}일에 단가 없는 기록이 있어 비교하지 않음`, direction: null };
  // 2.0 I-5 (SB-ERP-S09-1440-negative 2번): the net revenue of the previous period can be below 0 (returns are taken off at their own time). Then no percent can be worked out
  // and the server sends none; the line says why instead of 「기록 없음」, which would be false.
  if (metric.changePercent === null && kind === "money" && metric.previous < 0) {
    return { text: `직전 ${period}일 매출이 0원 이하라 비교하지 않습니다`, direction: null };
  }
  if (metric.changePercent === null) return { text: `직전 ${period}일 기록 없음`, direction: null };
  const previous = formatMetricValue(kind, metric.previous);
  if (metric.value === metric.previous) return { text: `직전 ${period}일과 같음 (${previous})`, direction: null };
  const up = metric.value > metric.previous;
  const size = metric.changePercent === 0 ? "1% 미만" : `${formatCount(Math.abs(metric.changePercent))}%`;
  return { text: `직전 ${period}일보다 ${size} ${up ? "많음" : "적음"} (${previous})`, direction: up ? "up" : "down" };
}

// The caption under the KPI row (ADMIN, SALES): the rule of the amounts and what was left out for lack of a price (Decisions 167).
export function excludedCaption(excluded: Excluded | null): string {
  const base = "금액은 출고 · 입고 시각 기준이고 반품은 반품 시각에 차감합니다. 부가세 별도 계산 안 함.";
  if (!excluded) return base;
  const parts: string[] = [];
  if (excluded.shipped > 0) parts.push(`출고 ${formatCount(excluded.shipped)}건`);
  if (excluded.received > 0) parts.push(`입고 ${formatCount(excluded.received)}건`);
  if (excluded.returned > 0) parts.push(`반품 ${formatCount(excluded.returned)}건`);
  return parts.length === 0 ? base : `${base} 단가가 없는 ${parts.join(" · ")}은 빠졌습니다.`;
}

export function trendTitle(period: Period, money: boolean): string {
  const unit = period === 30 ? "일별" : "주별";
  return money ? `${unit} 매출과 매입` : `${unit} 출고 수량과 입고 수량`;
}

// The y axis: whole, round steps from 0 (1, 2, 2.5, 5 times a power of ten), four of them at most. Only where the gridlines sit is chosen
// here; no value is changed. `top` covers the largest bucket value.
export function niceAxis(max: number, steps = 4): { top: number; ticks: number[] } {
  if (max <= 0) return { top: steps, ticks: Array.from({ length: steps + 1 }, (_, index) => index) };
  const raw = max / steps;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw) ?? 10) * power);
  const count = Math.ceil(max / step);
  return { top: count * step, ticks: Array.from({ length: count + 1 }, (_, index) => index * step) };
}

// The y axis when a value can be below 0 (2.0 I-5, 순매출 of a bucket with more returns than shipments; SB-ERP-S09-1440-negative 4번): the lower limit follows the
// smallest value (a round step below it) instead of being cut at 0, and the 0 line stays one of the ticks. With no value below 0 this is niceAxis (bottom 0).
// Only where the gridlines sit is chosen here; no value is changed.
export function niceDomain(min: number, max: number, steps = 4): { bottom: number; top: number; ticks: number[] } {
  if (min >= 0) {
    const axis = niceAxis(max, steps);
    return { bottom: 0, top: axis.top, ticks: axis.ticks };
  }
  const high = Math.max(0, max);
  const raw = (high - min) / steps;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw) ?? 10) * power);
  const bottom = Math.floor(min / step) * step;
  const top = Math.max(Math.ceil(high / step) * step, 0);
  const count = Math.round((top - bottom) / step);
  return { bottom, top, ticks: Array.from({ length: count + 1 }, (_, index) => bottom + index * step) };
}

export function isQuiet(trend: Trend): boolean {
  return trend.buckets.every((bucket) => bucket.first === 0 && bucket.second === 0);
}
