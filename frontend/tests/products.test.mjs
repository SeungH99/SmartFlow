import assert from "node:assert/strict";
import { test } from "node:test";
import { changedFields, isBlankName, isBlankSku, productLeaveSummary, productsListPath, readSafetyStock, registrationDate, safetyStockInputText } from "../lib/products.ts";
import { initialListState } from "../lib/list-query.ts";
import { productListSchema } from "../lib/products.ts";

test("the list path asks for 50 newest products, the search as q and a status other than 전체", () => {
  const first = initialListState(productListSchema);
  assert.equal(productsListPath("org 1", first), "/api/v1/organizations/org%201/products/?page_size=50&ordering=newest");
  assert.equal(
    productsListPath("o", { cursor: "Ab-_9", search: "머그", filters: { status: "INACTIVE" } }),
    "/api/v1/organizations/o/products/?q=%EB%A8%B8%EA%B7%B8&status=INACTIVE&cursor=Ab-_9&page_size=50&ordering=newest",
  );
  assert.equal(productsListPath("o", { ...first, filters: { status: "ALL" } }).includes("status="), false);
});

test("the registration date is the Korea date, long or short", () => {
  // 2026-11-18T15:30Z is already 11-19 in Korea.
  assert.equal(registrationDate("2026-11-18T15:30:00Z"), "2026-11-19");
  assert.equal(registrationDate("2026-11-18T15:30:00Z", true), "11-19");
  assert.equal(registrationDate("not a time"), null);
});

test("only what changed is sent, and a locked SKU is never sent", () => {
  const free = { sku: "MUG-1", name: "머그", hasHistory: false };
  const locked = { sku: "MUG-1", name: "머그", hasHistory: true };
  assert.equal(changedFields(free, { sku: "MUG-1", name: "머그" }), null);
  assert.equal(changedFields(free, { sku: " mug-1 ", name: " 머그 " }), null);
  assert.deepEqual(changedFields(free, { sku: "MUG-2", name: "머그" }), { sku: "MUG-2" });
  assert.deepEqual(changedFields(free, { sku: "MUG-1", name: "머그잔" }), { name: "머그잔" });
  assert.deepEqual(changedFields(free, { sku: "MUG-2", name: "머그잔" }), { sku: "MUG-2", name: "머그잔" });
  assert.deepEqual(changedFields(locked, { sku: "OTHER", name: "머그잔" }), { name: "머그잔" });
  assert.equal(changedFields(locked, { sku: "OTHER", name: "머그" }), null);
});

test("the default price is sent when it changed (null clears it), and left out when the field was not read", () => {
  const priced = { sku: "MUG-1", name: "머그", hasHistory: true, defaultPrice: 7500 };
  const bare = { sku: "MUG-1", name: "머그", hasHistory: true, defaultPrice: null };
  assert.equal(changedFields(priced, { sku: "MUG-1", name: "머그", defaultPrice: 7500 }), null);
  assert.deepEqual(changedFields(priced, { sku: "MUG-1", name: "머그", defaultPrice: 8000 }), { default_price: 8000 });
  assert.deepEqual(changedFields(priced, { sku: "MUG-1", name: "머그", defaultPrice: null }), { default_price: null });
  assert.deepEqual(changedFields(bare, { sku: "MUG-1", name: "머그", defaultPrice: 0 }), { default_price: 0 });
  assert.equal(changedFields(bare, { sku: "MUG-1", name: "머그", defaultPrice: null }), null);
  // A row from before the field (no defaultPrice) counts as none, and an input that was not read changes nothing.
  assert.equal(changedFields({ sku: "MUG-1", name: "머그", hasHistory: true }, { sku: "MUG-1", name: "머그", defaultPrice: null }), null);
  assert.equal(changedFields(priced, { sku: "MUG-1", name: "머그" }), null);
  assert.deepEqual(changedFields(priced, { sku: "MUG-1", name: "머그잔", defaultPrice: 8000 }), { name: "머그잔", default_price: 8000 });
});

test("the default cost is sent when it changed (null clears it), independently of the default price", () => {
  const row = { sku: "MUG-1", name: "머그", hasHistory: true, defaultPrice: 7500, defaultCost: 4700 };
  assert.equal(changedFields(row, { sku: "MUG-1", name: "머그", defaultPrice: 7500, defaultCost: 4700 }), null);
  assert.deepEqual(changedFields(row, { sku: "MUG-1", name: "머그", defaultPrice: 7500, defaultCost: 5000 }), { default_cost: 5000 });
  assert.deepEqual(changedFields(row, { sku: "MUG-1", name: "머그", defaultPrice: 7500, defaultCost: null }), { default_cost: null });
  assert.deepEqual(changedFields(row, { sku: "MUG-1", name: "머그", defaultPrice: 8000, defaultCost: 5000 }), { default_price: 8000, default_cost: 5000 });
  // A row from before the field counts as none; an input that was not read changes nothing.
  assert.equal(changedFields({ sku: "MUG-1", name: "머그", hasHistory: true }, { sku: "MUG-1", name: "머그", defaultCost: null }), null);
  assert.equal(changedFields(row, { sku: "MUG-1", name: "머그", defaultPrice: 7500 }), null);
});

test("the safety stock is sent when it changed (0 clears it) and left out when the field was not read", () => {
  const row = { sku: "MUG-1", name: "머그", hasHistory: true, safetyStock: 50 };
  assert.equal(changedFields(row, { sku: "MUG-1", name: "머그", safetyStock: 50 }), null);
  assert.deepEqual(changedFields(row, { sku: "MUG-1", name: "머그", safetyStock: 80 }), { safety_stock: 80 });
  assert.deepEqual(changedFields(row, { sku: "MUG-1", name: "머그", safetyStock: 0 }), { safety_stock: 0 });
  assert.equal(changedFields(row, { sku: "MUG-1", name: "머그" }), null);
  // A row from before the field counts as 0.
  const bare = { sku: "MUG-1", name: "머그", hasHistory: true };
  assert.equal(changedFields(bare, { sku: "MUG-1", name: "머그", safetyStock: 0 }), null);
  assert.deepEqual(changedFields(bare, { sku: "MUG-1", name: "머그잔", safetyStock: 12 }), { name: "머그잔", safety_stock: 12 });
});

test("the safety stock field reads a whole number, an empty field is 0 and the rest is told what the field takes", () => {
  assert.deepEqual(readSafetyStock(""), { ok: true, value: 0 });
  assert.deepEqual(readSafetyStock("  "), { ok: true, value: 0 });
  assert.deepEqual(readSafetyStock("0"), { ok: true, value: 0 });
  assert.deepEqual(readSafetyStock("1,500"), { ok: true, value: 1500 });
  assert.deepEqual(readSafetyStock("2,147,483,647"), { ok: true, value: 2147483647 });
  for (const bad of ["2147483648", "9999999999999", "1.5", "-1", "abc", "1e3"]) {
    const result = readSafetyStock(bad);
    assert.equal(result.ok, false, bad);
    assert.equal(result.message, "0 이상 2,147,483,647 이하의 정수로 입력하세요.");
  }
  assert.equal(safetyStockInputText(0), "");
  assert.equal(safetyStockInputText(undefined), "");
  assert.equal(safetyStockInputText(1500), "1,500");
});

test("blank means only spaces; the leave summary names what would be lost", () => {
  assert.equal(isBlankSku(" \t "), true);
  assert.equal(isBlankSku("a b"), false);
  assert.equal(isBlankName("  "), true);
  assert.equal(productLeaveSummary("create", { sku: "A-1", name: "" }), "입력 중인 상품(A-1)");
  assert.equal(productLeaveSummary("create", { sku: " A-1 ", name: "수건" }), "입력 중인 상품(A-1 · 수건)");
  assert.equal(productLeaveSummary("edit", { sku: "A-1", name: "수건" }), "고친 내용(A-1 · 수건)");
});
