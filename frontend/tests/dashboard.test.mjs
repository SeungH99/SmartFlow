import assert from "node:assert/strict";
import test from "node:test";
import { bucketLabel, compareText, niceAxis, niceDomain, stockProductHref, dashboardApiPath, excludedCaption, formatMetricValue, formatWonTick, isPeriodValue, parseDashboard, parsePeriod, rangeText, trendTitle } from "../lib/dashboard.ts";

const unavailable = { code: "DASHBOARD_UNAVAILABLE", status: 503, request_id: "req-1" };
const metric = (value, previous, percent) => ({ value, previous, change_percent: percent });
const read = (value, previous, changePercent, previousIncomplete = false) => ({ value, previous, changePercent, previousIncomplete });

function moneyBody(extra = {}) {
  return {
    as_of: "2026-12-10T03:00:00Z",
    period: 30,
    has_products: true,
    range: { start: "2026-11-11", end: "2026-12-10" },
    metrics: { revenue: metric(1000, 800, 25), purchases: metric(500, 0, null), shipped_orders: metric(2, 2, 0) },
    trend: { granularity: "day", buckets: [{ start: "2026-11-11", end: "2026-11-11", revenue: 1000, purchases: 0 }] },
    top_products: [{ product_id: "p1", sku: "A-1", name: "상품", revenue: 1000 }],
    excluded: { shipped: 1, received: 0, returned: 0 },
    areas: {
      awaiting_ship: { count: 1, rows: [{ id: "o1", order_no: "SO-1", status: "CONFIRMED", line_count: 2, first_product_name: "상품", total_quantity: 3, confirmed_at: "2026-12-09T01:00:00Z" }] },
      low_stock: { count: 2, rows: [{ product: { id: "p2", sku: "B-2", name: "부족 상품" }, available: 2, safety_stock: 5 }, { product: { id: "p3", sku: "C-3", name: "다른 상품" }, available: 45, safety_stock: 50 }] },
      out_of_stock: { count: 1, rows: [{ product: { id: "p1", sku: "A-1", name: "상품" }, updated_at: "2026-12-09T01:00:00Z" }] },
      drafts: { count: 0, rows: [] },
    },
    ...extra,
  };
}

test("period: only 30 and 90 are values, anything else reads as 30", () => {
  assert.equal(parsePeriod("90"), 90);
  assert.equal(parsePeriod("30"), 30);
  for (const raw of [undefined, null, "", "7", "090", "abc"]) assert.equal(parsePeriod(raw), 30);
  assert.equal(isPeriodValue("90"), true);
  assert.equal(isPeriodValue("7"), false);
  assert.equal(isPeriodValue(undefined), false);
  assert.equal(dashboardApiPath("org 1", 90), "/api/v1/organizations/org%201/dashboard/?period=90");
});

test("a money answer is read as the server sent it", () => {
  const data = parseDashboard(moneyBody(), true);
  assert.equal(data.metrics.value.first.value, 1000);
  assert.equal(data.metrics.value.second.changePercent, null);
  assert.equal(data.trend.value.buckets[0].second, 0);
  assert.equal(data.topProducts.value[0].value, 1000);
  assert.deepEqual(data.excluded.value, { shipped: 1, received: 0, returned: 0 });
  assert.equal(data.awaitingShip.value.rows[0].at, "2026-12-09T01:00:00Z");
  // 2.0 I-4: a 출고 대기 row says which of its two statuses it is in.
  assert.equal(data.awaitingShip.value.rows[0].status, "CONFIRMED");
  assert.equal(data.outOfStock.value.rows[0].sku, "A-1");
  assert.equal(data.drafts.value.count, 0);
});

test("the 재고 부족 area (2.0 기능 3) keeps the server's available and safety stock, and a server without it has none", () => {
  const data = parseDashboard(moneyBody(), true);
  assert.equal(data.lowStock.value.count, 2);
  assert.deepEqual(data.lowStock.value.rows[0], { productId: "p2", sku: "B-2", name: "부족 상품", available: 2, safetyStock: 5 });
  // A server from before the feature sends no such area: the screen draws none.
  const old = moneyBody();
  delete old.areas.low_stock;
  assert.equal(parseDashboard(old, true).lowStock, null);
  // An area that failed is a failed block, the others stay.
  const failed = parseDashboard(moneyBody({ unavailable: { low_stock: unavailable } }), true);
  assert.deepEqual(failed.lowStock, { ok: false, problem: { code: "DASHBOARD_UNAVAILABLE", status: 503, requestId: "req-1" } });
  assert.equal(failed.outOfStock.ok, true);
  // A row with a missing or fractional number is not the documented shape.
  for (const bad of [{ available: 1.5, safety_stock: 5 }, { available: 2 }, { available: 2, safety_stock: "5" }]) {
    const body = moneyBody();
    body.areas.low_stock = { count: 1, rows: [{ product: { id: "p2", sku: "B-2", name: "x" }, ...bad }] };
    assert.equal(parseDashboard(body, true), null, JSON.stringify(bad));
  }
});

test("a WAREHOUSE answer has quantity keys and no money keys, and a money key there is not read", () => {
  const body = moneyBody({
    metrics: { shipped_quantity: metric(10, 5, 100), received_quantity: metric(4, 4, 0), shipped_orders: metric(2, 1, 100) },
    trend: { granularity: "day", buckets: [{ start: "2026-11-11", end: "2026-11-11", shipped_quantity: 10, received_quantity: 4 }] },
    top_products: [{ product_id: "p1", sku: "A-1", name: "상품", shipped_quantity: 10 }],
  });
  delete body.excluded;
  delete body.areas.drafts;
  const data = parseDashboard(body, false);
  assert.equal(data.metrics.value.kind, "quantity");
  assert.equal(data.metrics.value.first.value, 10);
  assert.equal(data.topProducts.value[0].value, 10);
  assert.equal(data.excluded, null);
  assert.equal(data.drafts, null);
  // The same body is the wrong shape for a money role.
  assert.equal(parseDashboard(body, true), null);
});

test("a section the server could not work out is a failed block, the others stay", () => {
  const data = parseDashboard(moneyBody({ top_products: null, unavailable: { top_products: unavailable } }), true);
  assert.deepEqual(data.topProducts, { ok: false, problem: { code: "DASHBOARD_UNAVAILABLE", status: 503, requestId: "req-1" } });
  assert.equal(data.metrics.ok, true);
});

test("an organization without products has no sections", () => {
  const data = parseDashboard({ as_of: "2026-12-10T03:00:00Z", period: 30, has_products: false }, true);
  assert.equal(data.hasProducts, false);
  assert.equal(data.metrics, null);
  assert.equal(data.range, null);
});

test("a body that is not the documented shape is refused", () => {
  assert.equal(parseDashboard(null, true), null);
  assert.equal(parseDashboard({ ...moneyBody(), period: 7 }, true), null);
  assert.equal(parseDashboard(moneyBody({ metrics: { revenue: metric(1.5, 0, null) } }), true), null);
  assert.equal(parseDashboard(moneyBody({ trend: { granularity: "month", buckets: [] } }), true), null);
  assert.equal(parseDashboard(moneyBody({ unavailable: { trend: { code: 1 } } }), true), null);
  const noMetrics = moneyBody();
  delete noMetrics.metrics;
  assert.equal(parseDashboard(noMetrics, true), null);
});

test("amount and date text", () => {
  assert.equal(formatMetricValue("money", 23147300), "23,147,300원");
  assert.equal(formatMetricValue("orders", 99), "99건");
  assert.equal(formatMetricValue("quantity", 1234), "1,234개");
  assert.equal(formatWonTick(0), "0");
  assert.equal(formatWonTick(1_200_000), "120만");
  assert.equal(formatWonTick(35_000_000), "3,500만");
  assert.equal(formatWonTick(150_000_000), "1.5억");
  assert.equal(formatWonTick(5000), "5,000");
  assert.equal(rangeText("2026-11-11", "2026-12-10"), "11-11 ~ 12-10");
  // 2026-12-03 is a Thursday.
  assert.equal(bucketLabel({ start: "2026-12-03", end: "2026-12-03" }, "day"), "12-03 (목)");
  assert.equal(bucketLabel({ start: "2026-11-06", end: "2026-11-12" }, "week"), "11-06 ~ 11-12");
  assert.equal(trendTitle(30, true), "일별 매출과 매입");
  assert.equal(trendTitle(90, true), "주별 매출과 매입");
  assert.equal(trendTitle(30, false), "일별 출고 수량과 입고 수량");
});

test("a net revenue below 0 is written with the minus sign and a previous period at or below 0 gives no percent", () => {
  assert.equal(formatMetricValue("money", -120000), "−120,000원");
  assert.equal(formatWonTick(-500000), "−50만");
  assert.equal(formatWonTick(-15000000), "−1,500만");
  assert.equal(formatWonTick(-150000000), "−1.5억");
  // The server sends no percent when the previous value is 0 or below: below 0 says why, exactly 0 keeps 「기록 없음」.
  assert.deepEqual(compareText(read(-120000, -50000, null), 30, "money"), { text: "직전 30일 매출이 0원 이하라 비교하지 않습니다", direction: null });
  assert.deepEqual(compareText(read(300000, -50000, null), 30, "money"), { text: "직전 30일 매출이 0원 이하라 비교하지 않습니다", direction: null });
  assert.deepEqual(compareText(read(300000, 0, null), 30, "money"), { text: "직전 30일 기록 없음", direction: null });
  assert.deepEqual(compareText(read(-120000, 400000, -130), 30, "money"), { text: "직전 30일보다 130% 적음 (400,000원)", direction: "down" });
});

test("the y axis follows the smallest value below 0 and keeps the 0 line as a tick", () => {
  // No value below 0: the same axis as before (bottom 0).
  assert.deepEqual(niceDomain(0, 2036000), { bottom: 0, top: 3000000, ticks: [0, 1000000, 2000000, 3000000] });
  assert.deepEqual(niceDomain(0, 0), { bottom: 0, top: 4, ticks: [0, 1, 2, 3, 4] });
  // SB-ERP-S09-1440-negative 4: −42만 at the lowest, about 130만 at the highest: −50만 · 0 · 50만 · 100만 · 150만.
  assert.deepEqual(niceDomain(-420000, 1300000), { bottom: -500000, top: 1500000, ticks: [-500000, 0, 500000, 1000000, 1500000] });
  for (const [min, max] of [[-1, 0], [-420000, 0], [-7, 3], [-1234567, 98765], [-2_000_000_000, 5]]) {
    const { bottom, top, ticks } = niceDomain(min, max);
    assert.ok(bottom <= min && top >= Math.max(0, max), `${min} ${max}`);
    assert.ok(ticks.includes(0) && ticks[0] === bottom && ticks[ticks.length - 1] === top, `${min} ${max}`);
    assert.ok(ticks.length <= 7, `${min} ${max}`);
  }
});

test("the excluded count of returns is 0 when an older body has none", () => {
  const body = moneyBody();
  body.excluded = { shipped: 1, received: 2 };
  assert.deepEqual(parseDashboard(body, true).excluded.value, { shipped: 1, received: 2, returned: 0 });
  body.excluded = { shipped: 1, received: 2, returned: 1.5 };
  assert.equal(parseDashboard(body, true), null);
});

test("the comparison line", () => {
  assert.deepEqual(compareText(read(23147300, 20587400, 12), 30, "money"), { text: "직전 30일보다 12% 많음 (20,587,400원)", direction: "up" });
  assert.deepEqual(compareText(read(10794300, 11814200, -9), 30, "money"), { text: "직전 30일보다 9% 적음 (11,814,200원)", direction: "down" });
  assert.deepEqual(compareText(read(5, 0, null), 90, "orders"), { text: "직전 90일 기록 없음", direction: null });
  assert.deepEqual(compareText(read(5, 5, 0), 30, "orders"), { text: "직전 30일과 같음 (5건)", direction: null });
  assert.equal(compareText(read(1001, 1000, 0), 30, "orders").text, "직전 30일보다 1% 미만 많음 (1,000건)");
});

test("the caption under the KPI row says what was left out for lack of a price", () => {
  const base = "금액은 출고 · 입고 시각 기준이고 반품은 반품 시각에 차감합니다. 부가세 별도 계산 안 함.";
  assert.equal(excludedCaption({ shipped: 3, received: 2, returned: 0 }), `${base} 단가가 없는 출고 3건 · 입고 2건은 빠졌습니다.`);
  assert.equal(excludedCaption({ shipped: 0, received: 2, returned: 0 }), `${base} 단가가 없는 입고 2건은 빠졌습니다.`);
  // 2.0 I-5(SB-ERP-S09-1440-negative 3번): 단가 없는 출고분의 반품도 센다.
  assert.equal(excludedCaption({ shipped: 3, received: 2, returned: 1 }), `${base} 단가가 없는 출고 3건 · 입고 2건 · 반품 1건은 빠졌습니다.`);
  assert.equal(excludedCaption({ shipped: 0, received: 0, returned: 1 }), `${base} 단가가 없는 반품 1건은 빠졌습니다.`);
  assert.equal(excludedCaption({ shipped: 0, received: 0, returned: 0 }), base);
  assert.equal(excludedCaption(null), base);
});

test("the y axis lands on round whole values from 0 and covers the largest value", () => {
  assert.deepEqual(niceAxis(0), { top: 4, ticks: [0, 1, 2, 3, 4] });
  assert.deepEqual(niceAxis(1), { top: 1, ticks: [0, 1] });
  assert.deepEqual(niceAxis(12), { top: 15, ticks: [0, 5, 10, 15] });
  assert.deepEqual(niceAxis(2036000), { top: 3000000, ticks: [0, 1000000, 2000000, 3000000] });
  for (const max of [1, 2, 7, 12, 99, 1234, 706700, 971500, 23147300, 2_000_000_000]) {
    const { top, ticks } = niceAxis(max);
    assert.ok(top >= max, `${max}`);
    assert.equal(ticks[0], 0);
    assert.equal(ticks.at(-1), top);
    assert.ok(ticks.every((tick) => Number.isInteger(tick)), `${max} whole ticks`);
    assert.ok(ticks.length <= 6, `${max} at most five steps`);
  }
});

test("a previous period with unpriced rows says so instead of a percent or 「기록 없음」", () => {
  assert.deepEqual(compareText(read(10000, 8000, null, true), 30, "money"), { text: "직전 30일에 단가 없는 기록이 있어 비교하지 않음", direction: null });
  assert.equal(compareText(read(10000, 0, null, true), 90, "money").text, "직전 90일에 단가 없는 기록이 있어 비교하지 않음");
  // Without the flag a null percent still means there is nothing to compare with.
  assert.equal(compareText(read(10000, 0, null, false), 90, "money").text, "직전 90일 기록 없음");
  const body = moneyBody({ metrics: { revenue: { ...metric(1000, 800, null), previous_incomplete: true }, purchases: { ...metric(500, 400, 25), previous_incomplete: false }, shipped_orders: metric(2, 2, 0) } });
  const data = parseDashboard(body, true);
  assert.equal(data.metrics.value.first.previousIncomplete, true);
  assert.equal(data.metrics.value.first.changePercent, null);
  assert.equal(data.metrics.value.second.previousIncomplete, false);
  assert.equal(data.metrics.value.shippedOrders.previousIncomplete, false);
  assert.equal(parseDashboard(moneyBody({ metrics: { revenue: { ...metric(1, 1, 0), previous_incomplete: "yes" }, purchases: metric(1, 1, 0), shipped_orders: metric(1, 1, 0) } }), true), null);
});

test("a trend without buckets is not the documented shape", () => {
  assert.equal(parseDashboard(moneyBody({ trend: { granularity: "day", buckets: [] } }), true), null);
});

test("the stock screen link selects the product by id, because the SKU filter is a prefix", () => {
  assert.equal(stockProductHref("org 1", "TWL-1", "p-1"), "/o/org%201/inventory?sku=TWL-1&product=p-1");
});
