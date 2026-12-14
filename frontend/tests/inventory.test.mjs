import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  adjustLeaveSummary,
  adjustReasonLabels,
  adjustReasonOptions,
  belowReservedCode,
  confirmedOrdersOfSkuHref,
  lowStockAfter,
  lowStockAreaHref,
  lowStockCaption,
  lowStockListHref,
  mergeMovements,
  movementTypeLabels,
  readFailureCause,
  receiptDoneHref,
  receiptFlashKey,
  receiptFlashTtlMs,
  receiptFormPath,
  readCountedInput,
  receiptLeaveSummary,
  saveReceiptFlash,
  skuPickerPageSize,
  skuPickerPath,
  skuSearchPageSize,
  skuSearchPath,
  stockListPath,
  stockBalancesPath,
  stockMovementsPath,
  stockTotalPath,
  takeReceiptFlash,
} from "../lib/inventory.ts";
import { initialListState, inventoryListSchema, withFilterChange } from "../lib/list-query.ts";

const orgId = "org-1";

function memory() {
  const map = new Map();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

const flash = { userId: "u-1", orgId, productId: "p-1", sku: "TWL-4080", quantity: 120, available: 1360, savedAt: 1_000_000 };
const who = { userId: "u-1", orgId, productId: "p-1", now: 1_000_000 + 1000 };

test("list request path: the address state becomes the API query, the same way for the page and the browser", () => {
  const initial = initialListState(inventoryListSchema);
  assert.equal(stockBalancesPath(orgId, initial), "/api/v1/organizations/org-1/stock-balances/?page_size=50");
  const filtered = withFilterChange(withFilterChange(initial, { search: "TWL" }), { filters: { stock_state: "OUT_OF_STOCK" } });
  const path = stockBalancesPath(orgId, filtered);
  assert.match(path, /[?&]sku=TWL(&|$)/);
  assert.match(path, /[?&]stock_state=OUT_OF_STOCK(&|$)/);
});

test("total path asks for one row with no filter", () => {
  assert.equal(stockTotalPath(orgId), "/api/v1/organizations/org-1/stock-balances/?page_size=1");
});

test("history path: product_id and 20 rows, the cursor only when there is one, org id encoded", () => {
  assert.equal(
    stockMovementsPath("org/1", "p-1", null),
    "/api/v1/organizations/org%2F1/stock-movements/?product_id=p-1&page_size=20",
  );
  assert.equal(
    stockMovementsPath("org/1", "p-1", "Ab-_9Zz"),
    "/api/v1/organizations/org%2F1/stock-movements/?product_id=p-1&page_size=20&cursor=Ab-_9Zz",
  );
});

test("movement type words", () => {
  assert.deepEqual(movementTypeLabels, { RECEIPT: "입고", RESERVE: "확정 예약", SHIP: "출고", RELEASE: "예약 해제", ADJUST: "재고 조정", RETURN: "반품" });
});

test("mergeMovements keeps the first of each id and the order", () => {
  const row = (id) => ({ id });
  const merged = mergeMovements([[row("a"), row("b")], [row("b"), row("c")], [row("a"), row("d")]]);
  assert.deepEqual(merged.map((r) => r.id), ["a", "b", "c", "d"]);
});

test("read failure words", () => {
  assert.equal(readFailureCause("unavailable"), "서버가 응답하지 않았습니다.");
  assert.equal(readFailureCause("aborted"), "서버가 응답하지 않았습니다.");
  assert.equal(readFailureCause("shape"), "서버 응답을 읽지 못했습니다.");
  assert.equal(readFailureCause("problem"), "서버가 요청을 처리하지 못했습니다.");
});

test("receipt flash is used once: the second take finds nothing", () => {
  const storage = memory();
  assert.equal(saveReceiptFlash(storage, flash), true);
  assert.deepEqual(takeReceiptFlash(storage, who), flash);
  assert.equal(storage.map.has(receiptFlashKey), false);
  assert.equal(takeReceiptFlash(storage, who), null);
});

test("receipt flash is dropped for another user or organization, and still removed", () => {
  for (const other of [{ ...who, userId: "u-2" }, { ...who, orgId: "org-2" }]) {
    const storage = memory();
    saveReceiptFlash(storage, flash);
    assert.equal(takeReceiptFlash(storage, other), null);
    assert.equal(storage.map.has(receiptFlashKey), false);
  }
});

test("receipt flash waits for its own arrival: another address leaves it, an expired one removes it", () => {
  const storage = memory();
  saveReceiptFlash(storage, flash);
  assert.equal(takeReceiptFlash(storage, { ...who, productId: null }), null);
  assert.equal(takeReceiptFlash(storage, { ...who, productId: "p-2" }), null);
  assert.equal(storage.map.has(receiptFlashKey), true);
  assert.equal(takeReceiptFlash(storage, { ...who, productId: null, now: flash.savedAt + receiptFlashTtlMs + 1 }), null);
  assert.equal(storage.map.has(receiptFlashKey), false);
});

test("receipt flash that is expired or from the future gives nothing", () => {
  for (const now of [flash.savedAt + receiptFlashTtlMs + 1, flash.savedAt - 120_000]) {
    const storage = memory();
    saveReceiptFlash(storage, flash);
    assert.equal(takeReceiptFlash(storage, { ...who, now }), null);
    assert.equal(storage.map.has(receiptFlashKey), false);
  }
});

test("a damaged note is removed and gives nothing", () => {
  for (const raw of ["not json", "[]", JSON.stringify({ ...flash, quantity: -1 }), JSON.stringify({ ...flash, sku: "" })]) {
    const storage = memory();
    storage.setItem(receiptFlashKey, raw);
    assert.equal(takeReceiptFlash(storage, who), null);
    assert.equal(storage.map.has(receiptFlashKey), false);
  }
});

test("a storage that throws gives nothing instead of an error", () => {
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
  assert.equal(saveReceiptFlash(broken, flash), false);
  assert.equal(takeReceiptFlash(broken, who), null);
});

test("lib/inventory.ts stays erasable: relative .ts imports only (CRLF-safe read)", () => {
  const source = readFileSync(new URL("../lib/inventory.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const line of source.split("\n").filter((l) => l.startsWith("import "))) {
    assert.match(line, /from "\.\/[\w-]+\.ts";$/, line);
  }
  assert.doesNotMatch(source, /\benum\s|\bnamespace\s/);
});

test("SKU lookup by prefix: stock balances, at most 20 at a time (G14; the receipt form reads its picked product with it)", () => {
  assert.equal(skuSearchPageSize, 20);
  assert.equal(skuSearchPath(orgId, ""), "/api/v1/organizations/org-1/stock-balances/?page_size=20");
  assert.equal(skuSearchPath(orgId, "TWL-40"), "/api/v1/organizations/org-1/stock-balances/?page_size=20&sku=TWL-40");
  // Text that would break a query string is encoded.
  assert.match(skuSearchPath(orgId, "A&B=1"), /sku=A%26B%3D1$/);
});

test("S04 addresses: the form, the stock list and the list opened on the saved product", () => {
  assert.equal(receiptFormPath("org 1"), "/o/org%201/receipts/new");
  assert.equal(stockListPath("org 1"), "/o/org%201/inventory");
  assert.equal(receiptDoneHref(orgId, "TWL-4080-GY", "p-1"), "/o/org-1/inventory?sku=TWL-4080-GY&product=p-1");
});

test("leave dialog: what is lost, by what is filled (DESIGN Decisions 59)", () => {
  assert.equal(receiptLeaveSummary("TWL-4080-GY", "120"), "입력 중인 입고(TWL-4080-GY · 120개)");
  assert.equal(receiptLeaveSummary("TWL-4080-GY", ""), "입력 중인 입고(TWL-4080-GY)");
  assert.equal(receiptLeaveSummary(null, "120"), "입력 중인 입고(수량 120개)");
  assert.equal(receiptLeaveSummary(null, " "), "입고 등록에 입력한 내용");
});

test("SKU picker read: stock balances with q and stock_state, 8 a page (Decisions 148)", () => {
  assert.equal(skuPickerPageSize, 8);
  const base = "/api/v1/organizations/org-1/stock-balances/?page_size=8";
  assert.equal(skuPickerPath(orgId), base);
  assert.equal(skuPickerPath(orgId, { q: "  ", status: "all", cursor: null }), base);
  assert.equal(skuPickerPath(orgId, { q: " 머그 ", status: "available" }), `${base}&q=%EB%A8%B8%EA%B7%B8&stock_state=AVAILABLE`);
  assert.equal(skuPickerPath(orgId, { status: "out", cursor: "Ab-_9Zz" }), `${base}&stock_state=OUT_OF_STOCK&cursor=Ab-_9Zz`);
  assert.match(skuPickerPath(orgId, { q: "A&B=1" }), /q=A%26B%3D1$/);
});

test("the four adjustment reasons have their words, in the order of the radio group", () => {
  assert.deepEqual(adjustReasonOptions, ["OPENING_STOCK", "COUNT_DIFF", "DAMAGE_LOSS", "OTHER"]);
  assert.deepEqual(adjustReasonOptions.map((reason) => adjustReasonLabels[reason]), ["기초재고", "실사 차이", "파손·분실", "기타"]);
});

test("the counted quantity is read as digits only, with spaces and commas allowed, up to the storage limit", () => {
  assert.deepEqual(readCountedInput(""), { kind: "empty" });
  assert.deepEqual(readCountedInput("   "), { kind: "empty" });
  assert.deepEqual(readCountedInput("124"), { kind: "ok", value: 124 });
  assert.deepEqual(readCountedInput(" 1,594 "), { kind: "ok", value: 1594 });
  assert.deepEqual(readCountedInput("0"), { kind: "ok", value: 0 });
  assert.deepEqual(readCountedInput("007"), { kind: "ok", value: 7 });
  assert.deepEqual(readCountedInput("2147483647"), { kind: "ok", value: 2147483647 });
  for (const text of ["2147483648", "-6", "1.5", "12a", "1e3", "０１", "99999999999"]) {
    assert.deepEqual(readCountedInput(text), { kind: "invalid" }, text);
  }
});

test("the below-reserved case is told by the server's code, not by its sentence", () => {
  assert.equal(belowReservedCode, "BELOW_RESERVED");
});

test("the link to a SKU's confirmed orders carries the awaiting-ship statuses (confirmed and partly shipped keep a reservation) and the SKU as the search", () => {
  assert.equal(confirmedOrdersOfSkuHref("org/1", "TWL-4080-GY"), "/o/org%2F1/orders?status=CONFIRMED%2CPARTIALLY_SHIPPED&q=TWL-4080-GY");
});

test("the leave summary names what is typed", () => {
  assert.equal(adjustLeaveSummary({ counted: "124", reason: "COUNT_DIFF", note: "" }), "입력 중인 재고 조정(실사 124개 · 실사 차이)");
  assert.equal(adjustLeaveSummary({ counted: "", reason: "OTHER", note: "x" }), "입력 중인 재고 조정(기타)");
  assert.equal(adjustLeaveSummary({ counted: "5", reason: null, note: "" }), "입력 중인 재고 조정(실사 5개)");
  assert.equal(adjustLeaveSummary({ counted: "", reason: null, note: "메모" }), "재고 조정에 입력한 내용");
});

test("the low stock caption and the link of the area go to the same list (2.0 기능 3)", () => {
  assert.equal(lowStockCaption(150), "안전재고 150 미만");
  assert.equal(lowStockCaption(1500), "안전재고 1,500 미만");
  assert.equal(lowStockListHref("org 1"), "/o/org%201/inventory?low_stock=1");
  // The dashboard area counts 판매 가능 1 or more only, so its link narrows the list to the same rows.
  assert.equal(lowStockAreaHref("org 1"), "/o/org%201/inventory?stock_state=AVAILABLE&low_stock=1");
});

test("a row patched with the server's numbers keeps its low stock flag in step (2.0 기능 3)", () => {
  const row = { isActive: true, safetyStock: 50 };
  assert.equal(lowStockAfter(row, 49), true);
  assert.equal(lowStockAfter(row, 50), false);
  assert.equal(lowStockAfter(row, 0), true);
  assert.equal(lowStockAfter({ isActive: true, safetyStock: 0 }, 0), false);
  assert.equal(lowStockAfter({ isActive: false, safetyStock: 50 }, 3), false);
});
