import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyWrite,
  isOrderStatus,
  parseCustomerPage,
  parseImportPreview,
  parseImportResult,
  parseOrderDetail,
  parseOrderPage,
  parseProductPage,
  parseProductRow,
  parseStockBalance,
  parseReceipt,
  parseShipBatch,
  parseSkuPickerPage,
  parseStockAdjustment,
  parseStockBalancePage,
  parseStockMovementPage,
  stableStringify,
  writeActions,
} from "../lib/erp.ts";

// The bodies below are the backend's own shapes: the stock example in API spec section 3, and
// the serializers in backend/inventory/serializers.py and backend/sales/serializers.py.

const product = { id: "11111111-1111-4111-8111-111111111111", sku: "A-01", name: "가상 상품" };

// A row of the product screen's list (ERP-S10).
const productRow = { ...product, is_active: true, has_history: false, created_at: "2026-11-18T01:00:00Z" };

const balancePage = {
  count: 1, next_cursor: null, previous_cursor: null,
  results: [{ product, on_hand: 1, reserved: 0, available: 1, updated_at: "2026-12-02T09:00:00Z" }],
};

const movementRow = {
  id: "22222222-2222-4222-8222-222222222222",
  product,
  type: "RECEIPT",
  on_hand_delta: 120,
  reserved_delta: 0,
  actor: { user_id: "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11", display_name: "이하준" },
  occurred_at: "2026-12-02T09:00:00Z",
  source: { type: "RECEIPT", receipt_id: "33333333-3333-4333-8333-333333333333", receipt_no: "RC-2026-000001" },
};
const orderMovementRow = {
  ...movementRow,
  id: "44444444-4444-4444-8444-444444444444",
  type: "RESERVE",
  on_hand_delta: 0,
  reserved_delta: 3,
  source: {
    type: "SALES_ORDER",
    order_id: "55555555-5555-4555-8555-555555555555",
    order_line_id: "66666666-6666-4666-8666-666666666666",
    order_no: "SO-2026-000001",
  },
};
const movementPage = { count: 2, next_cursor: "Ab-_9Zz0", previous_cursor: null, results: [movementRow, orderMovementRow] };

const receipt = {
  id: "33333333-3333-4333-8333-333333333333",
  receipt_no: "RC-2026-000001",
  product,
  quantity: 120,
  balance: { on_hand: 120, reserved: 0, available: 120 },
  movement_id: "22222222-2222-4222-8222-222222222222",
  created_at: "2026-12-02T09:00:00Z",
};

const orderRow = {
  id: "55555555-5555-4555-8555-555555555555",
  order_no: "SO-2026-000001",
  status: "CONFIRMED",
  updated_at: "2026-12-02T10:00:00Z",
  line_count: 2,
  first_product_name: "가상 상품",
  total_quantity: 7,
};
const orderPage = { count: 1, next_cursor: null, previous_cursor: null, results: [orderRow] };

const orderDetail = {
  id: "55555555-5555-4555-8555-555555555555",
  order_no: "SO-2026-000001",
  status: "CONFIRMED",
  version: 2,
  lines: [{ id: "66666666-6666-4666-8666-666666666666", product, quantity: 3 }],
  created_at: "2026-12-02T09:30:00Z",
  updated_at: "2026-12-02T10:00:00Z",
  confirmed_at: "2026-12-02T10:00:00Z",
  shipped_at: null,
  movements_url: "/api/v1/organizations/o/stock-movements/?order_id=55555555-5555-4555-8555-555555555555",
};

const clone = (value) => structuredClone(value);

// Walks every key of every object in the value (objects only, not arrays) and calls fn with a
// fresh copy that has that key removed, then with the key set to a value of the wrong type.
function* mutations(value, path = []) {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* mutations(item, [...path, index]);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const key of Object.keys(value)) {
    yield { path: [...path, key], kind: "missing", change: (root) => { delete at(root, path)[key]; } };
    // A null (a nullable field) must not be swapped for a string: a string is valid for some of them.
    const wrong = typeof value[key] === "string" || value[key] === null ? 7 : "x";
    yield { path: [...path, key], kind: "wrong type", change: (root) => { at(root, path)[key] = wrong; } };
    yield* mutations(value[key], [...path, key]);
  }
}
const at = (root, path) => path.reduce((node, step) => node[step], root);

// optional: dotted paths that may be absent (a response stored before the field existed); only their absence is allowed.
function everyBreakIsRejected(parse, valid, label, optional = []) {
  assert.notEqual(parse(clone(valid)), null, `${label}: the valid body must parse`);
  let checked = 0;
  for (const { path, kind, change } of mutations(valid)) {
    const broken = clone(valid);
    change(broken);
    if (kind === "missing" && optional.includes(path.join("."))) {
      assert.notEqual(parse(broken), null, `${label}: ${path.join(".")} may be absent`);
      continue;
    }
    assert.equal(parse(broken), null, `${label}: ${kind} at ${path.join(".")} was accepted`);
    checked += 1;
  }
  assert.ok(checked > 5, `${label}: too few mutations ran`);
}

// Value: protects=a number the server did not send is never drawn; fails_when=a parser skips a
// field or accepts another type; no_claim=the real backend (the shapes are copied from it).
test("a response with every field of the documented shape parses, and any missing or mistyped field makes it unknown", () => {
  // is_active only comes with the order page's read that includes inactive products: a body without it is an active product.
  everyBreakIsRejected(parseStockBalancePage, balancePage, "stock balances");
  everyBreakIsRejected(parseStockBalancePage, { ...balancePage, results: [{ ...balancePage.results[0], is_active: false }] }, "inactive stock balances", ["results.0.is_active"]);
  everyBreakIsRejected(parseStockMovementPage, movementPage, "stock movements");
  everyBreakIsRejected(parseReceipt, receipt, "receipt", ["receipt_no"]);
  everyBreakIsRejected(parseOrderPage, orderPage, "order list");
  everyBreakIsRejected(parseOrderDetail, orderDetail, "order detail");
  everyBreakIsRejected(parseProductPage, { count: 1, next_cursor: null, previous_cursor: null, results: [productRow] }, "products");
  everyBreakIsRejected(parseShipBatch, { orders: [{ id: "o-1", version: 4 }] }, "ship batch");
});

test("a product row of the product screen is a camel-cased copy and keeps the inactive state", () => {
  assert.deepEqual(parseProductPage({ count: 1, next_cursor: null, previous_cursor: "Ab-_9Zz0", results: [{ ...productRow, is_active: false, has_history: true }] }), {
    count: 1, nextCursor: null, previousCursor: "Ab-_9Zz0",
    results: [{ ...product, isActive: false, hasHistory: true, createdAt: "2026-11-18T01:00:00Z", defaultPrice: null, defaultCost: null, safetyStock: 0 }],
  });
});

test("the safety stock (2.0 기능 3) is a whole number, absent is 0, and anything else makes the body unreadable", () => {
  assert.equal(parseProductRow({ ...productRow, safety_stock: 150 }).safetyStock, 150);
  assert.equal(parseProductRow({ ...productRow, safety_stock: 0 }).safetyStock, 0);
  assert.equal(parseProductRow(productRow).safetyStock, 0);
  for (const bad of [-1, 1.5, "10", true]) assert.equal(parseProductRow({ ...productRow, safety_stock: bad }), null, JSON.stringify(bad));
  const balance = { ...balancePage.results[0], safety_stock: 40, is_low_stock: true };
  assert.deepEqual([parseStockBalance(balance).safetyStock, parseStockBalance(balance).isLowStock], [40, true]);
  assert.deepEqual([parseStockBalance(balancePage.results[0]).safetyStock, parseStockBalance(balancePage.results[0]).isLowStock], [0, false]);
  for (const bad of [{ safety_stock: -3 }, { safety_stock: "5" }, { is_low_stock: "yes" }, { is_low_stock: 1 }]) {
    assert.equal(parseStockBalance({ ...balancePage.results[0], ...bad }), null, JSON.stringify(bad));
  }
});

test("parsed values are camel-cased copies of the documented fields", () => {
  assert.deepEqual(parseStockBalancePage(balancePage), {
    count: 1, nextCursor: null, previousCursor: null,
    results: [{ product, onHand: 1, reserved: 0, available: 1, updatedAt: "2026-12-02T09:00:00Z", isActive: true, defaultPrice: null, defaultCost: null, safetyStock: 0, isLowStock: false }],
  });
  const movements = parseStockMovementPage(movementPage);
  assert.equal(movements.nextCursor, "Ab-_9Zz0");
  assert.equal(movements.previousCursor, null);
  assert.deepEqual(movements.results[0], {
    id: movementRow.id, product, type: "RECEIPT", onHandDelta: 120, reservedDelta: 0,
    actor: { userId: "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11", displayName: "이하준" },
    occurredAt: "2026-12-02T09:00:00Z",
    source: { type: "RECEIPT", receiptId: "33333333-3333-4333-8333-333333333333", receiptNo: "RC-2026-000001" },
  });
  assert.deepEqual(movements.results[1].source, {
    type: "SALES_ORDER", orderId: orderMovementRow.source.order_id, orderLineId: orderMovementRow.source.order_line_id, orderNo: "SO-2026-000001",
  });
  assert.deepEqual(parseReceipt(receipt), {
    id: receipt.id, receiptNo: "RC-2026-000001", product, quantity: 120, unitCost: null, amount: null,
    balance: { onHand: 120, reserved: 0, available: 120 }, movementId: receipt.movement_id, createdAt: "2026-12-02T09:00:00Z",
  });
  assert.deepEqual(parseOrderPage(orderPage).results[0], {
    id: orderRow.id, orderNo: "SO-2026-000001", status: "CONFIRMED", updatedAt: "2026-12-02T10:00:00Z", customer: null, externalOrderNo: null,
    lineCount: 2, firstProductName: "가상 상품", totalQuantity: 7,
  });
  const detail = parseOrderDetail(orderDetail);
  assert.equal(detail.version, 2);
  assert.equal(detail.shippedAt, null);
  assert.equal(detail.confirmedAt, "2026-12-02T10:00:00Z");
  assert.deepEqual(detail.lines, [{ id: orderDetail.lines[0].id, product, quantity: 3, shippedQuantity: 0, returnedQuantity: 0, unitPrice: null, lineAmount: null }]);
  // 2.0 I-3, I-4: a body from before shipments and closing existed reads as no shipments and no close.
  assert.deepEqual([detail.shipments, detail.closedAt, detail.closedBy, detail.closeNote], [[], null, null, null]);
  assert.deepEqual(parseShipBatch({ orders: [{ id: "o-1", version: 4 }] }), [{ id: "o-1", version: 4 }]);
});

// 2.0 I-5: the returns of an order, what each line has given back, and the RETURN movement.
const returnedDetail = {
  ...orderDetail,
  status: "SHIPPED",
  shipped_at: "2026-12-02T11:00:00Z",
  lines: [{ id: "66666666-6666-4666-8666-666666666666", product, quantity: 3, shipped_quantity: 3, returned_quantity: 2 }],
  returns: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      return_no: "RT-2026-000001",
      created_at: "2026-12-02T12:00:00Z",
      reason: "DEFECT_DAMAGE",
      note: null,
      created_by: { user_id: "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11", display_name: "이하준" },
      lines: [{ line_id: "66666666-6666-4666-8666-666666666666", product, quantity: 2 }],
    },
  ],
};

test("an order detail reads its returns and what each line has given back, and a body from before returns has none", () => {
  const detail = parseOrderDetail(clone(returnedDetail));
  assert.equal(detail.lines[0].returnedQuantity, 2);
  assert.deepEqual(detail.returns, [
    {
      id: "77777777-7777-4777-8777-777777777777",
      returnNo: "RT-2026-000001",
      createdAt: "2026-12-02T12:00:00Z",
      reason: "DEFECT_DAMAGE",
      note: null,
      createdBy: { userId: "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11", displayName: "이하준" },
      lines: [{ lineId: "66666666-6666-4666-8666-666666666666", product, quantity: 2 }],
    },
  ]);
  const old = parseOrderDetail(clone(orderDetail));
  assert.deepEqual(old.returns, []);
  assert.equal(old.lines[0].returnedQuantity, 0);
});

test("a return that cannot be read, or one line that gave back more than it shipped, makes the whole body unreadable", () => {
  const more = clone(returnedDetail);
  more.lines[0].returned_quantity = 4;
  assert.equal(parseOrderDetail(more), null);
  for (const mutate of [
    (body) => { body.returns[0].reason = "SOMETHING"; },
    (body) => { body.returns[0].return_no = 5; },
    (body) => { body.returns[0].created_at = "yesterday"; },
    (body) => { body.returns[0].note = 3; },
    (body) => { body.returns[0].lines = [{ line_id: "x", quantity: -1, product }]; },
    (body) => { body.returns = "none"; },
  ]) {
    const body = clone(returnedDetail);
    mutate(body);
    assert.equal(parseOrderDetail(body), null);
  }
});

test("a RETURN movement is a type of its own and names its return in the source; other sources are unchanged", () => {
  const row = {
    ...orderMovementRow,
    type: "RETURN",
    on_hand_delta: 2,
    reserved_delta: 0,
    source: { type: "SALES_ORDER", order_id: "o-1", order_line_id: "l-1", order_no: "SO-2026-000001", return_id: "r-1", return_no: "RT-2026-000001" },
  };
  const parsed = parseStockMovementPage({ count: 1, next_cursor: null, previous_cursor: null, results: [row] }).results[0];
  assert.equal(parsed.type, "RETURN");
  assert.deepEqual(parsed.source, { type: "SALES_ORDER", orderId: "o-1", orderLineId: "l-1", orderNo: "SO-2026-000001", returnId: "r-1", returnNo: "RT-2026-000001" });
  assert.deepEqual(parseStockMovementPage(movementPage).results[1].source.returnNo, undefined);
  // A return number without its id (or the other way round) is not the documented shape.
  const half = clone(row);
  delete half.source.return_id;
  assert.equal(parseStockMovementPage({ count: 1, next_cursor: null, previous_cursor: null, results: [half] }), null);
});

// 1.0 기능 4: the customer of an order and the rows of the customer screen.
const customerRef = { id: "77777777-7777-4777-8777-777777777777", name: "해든유통(가상)", is_active: true };
const customerRow = { ...customerRef, contact_name: "정민준", contact_memo: "", created_at: "2026-12-10T01:00:00Z" };

test("an order carries its customer (id, name, active) or null, and an absent field is null", () => {
  assert.deepEqual(parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...orderRow, customer: customerRef }] }).results[0].customer, {
    id: customerRef.id, name: "해든유통(가상)", isActive: true,
  });
  assert.equal(parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...orderRow, customer: null }] }).results[0].customer, null);
  assert.equal(parseOrderDetail({ ...orderDetail, customer: { ...customerRef, is_active: false } }).customer.isActive, false);
  assert.equal(parseOrderDetail({ ...orderDetail, customer: null }).customer, null);
  // A body stored before customers existed (an idempotent replay) has no field: no customer.
  assert.equal(parseOrderDetail(orderDetail).customer, null);
  // A customer in the wrong shape makes the whole order unknown, never a silent "no customer".
  for (const customer of [{ id: "x" }, { ...customerRef, is_active: "yes" }, { ...customerRef, name: "" }, "해든", 5]) {
    assert.equal(parseOrderDetail({ ...orderDetail, customer }), null, JSON.stringify(customer));
    assert.equal(parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...orderRow, customer }] }), null, JSON.stringify(customer));
  }
});

// 2.0 I-1: the original order number of an order is a text or null; a body stored before it existed has no field and reads as null.
test("an order carries its original order number as typed, null for none, and an absent field is null", () => {
  const page = (row) => parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [row] });
  assert.equal(page({ ...orderRow, external_order_no: "ord-20261201-0457" }).results[0].externalOrderNo, "ord-20261201-0457");
  assert.equal(page({ ...orderRow, external_order_no: null }).results[0].externalOrderNo, null);
  assert.equal(page(orderRow).results[0].externalOrderNo, null);
  assert.equal(parseOrderDetail({ ...orderDetail, external_order_no: "ORD-1" }).externalOrderNo, "ORD-1");
  assert.equal(parseOrderDetail({ ...orderDetail, external_order_no: null }).externalOrderNo, null);
  assert.equal(parseOrderDetail(orderDetail).externalOrderNo, null);
  // Anything that is not a text makes the whole order unknown, never a silent "no number".
  for (const external_order_no of ["", 5, true, ["ORD-1"], { value: "ORD-1" }]) {
    assert.equal(parseOrderDetail({ ...orderDetail, external_order_no }), null, JSON.stringify(external_order_no));
    assert.equal(page({ ...orderRow, external_order_no }), null, JSON.stringify(external_order_no));
  }
});

test("a customer row of the customer screen is a camel-cased copy and a bad row makes the page unknown", () => {
  assert.deepEqual(parseCustomerPage({ count: 1, next_cursor: "Ab-_9Zz0", previous_cursor: null, results: [customerRow] }), {
    count: 1, nextCursor: "Ab-_9Zz0", previousCursor: null,
    results: [{ id: customerRow.id, name: "해든유통(가상)", contactName: "정민준", contactMemo: "", isActive: true, createdAt: "2026-12-10T01:00:00Z" }],
  });
  for (const bad of [{ ...customerRow, contact_memo: null }, { ...customerRow, is_active: 1 }, { ...customerRow, created_at: "soon" }, { ...customerRow, name: "" }]) {
    assert.equal(parseCustomerPage({ count: 1, next_cursor: null, previous_cursor: null, results: [bad] }), null, JSON.stringify(bad));
  }
});

test("a list with one bad row is unknown as a whole, and an empty list is a valid page", () => {
  const bad = clone(balancePage);
  bad.results.push({ product, on_hand: 1, reserved: 0, available: "1", updated_at: "2026-12-02T09:00:00Z" });
  assert.equal(parseStockBalancePage(bad), null);
  assert.deepEqual(parseStockBalancePage({ count: 0, next_cursor: null, previous_cursor: null, results: [] }), {
    count: 0, nextCursor: null, previousCursor: null, results: [],
  });
  for (const body of [
    null, undefined, [], "x", 1, { results: [] }, { count: 0, next_cursor: null, previous_cursor: null },
    { count: -1, next_cursor: null, previous_cursor: null, results: [] },
    // The old offset shape and a missing or wrongly typed cursor are not the contract.
    { count: 0, next: null, previous: null, results: [] },
    { count: 0, next_cursor: null, results: [] },
    { count: 0, previous_cursor: null, results: [] },
    { count: 0, next_cursor: 2, previous_cursor: null, results: [] },
    { count: 0, next_cursor: null, previous_cursor: {}, results: [] },
  ]) {
    assert.equal(parseStockBalancePage(body), null, JSON.stringify(body));
  }
});

test("values the contract forbids are unknown: a non-integer or negative quantity, an unknown status or type, a bad time", () => {
  const withRow = (page, patch) => ({ ...page, results: [{ ...page.results[0], ...patch }] });
  for (const patch of [{ on_hand: 1.5 }, { reserved: -1 }, { available: null }, { updated_at: "yesterday" }, { updated_at: "" }]) {
    assert.equal(parseStockBalancePage(withRow(balancePage, patch)), null, JSON.stringify(patch));
  }
  for (const patch of [{ type: "TRANSFER" }, { on_hand_delta: 1.5 }, { source: null }, { source: { type: "TRANSFER" } }, { actor: null }, { source: { type: "RECEIPT", receipt_id: "r" } }]) {
    assert.equal(parseStockMovementPage(withRow(movementPage, patch)), null, JSON.stringify(patch));
  }
  for (const patch of [{ status: "ARCHIVED" }, { status: "confirmed" }, { line_count: -1 }, { first_product_name: 5 }]) {
    assert.equal(parseOrderPage(withRow(orderPage, patch)), null, JSON.stringify(patch));
  }
  // first_product_name is null for an order with no lines, which the server may send.
  assert.notEqual(parseOrderPage(withRow(orderPage, { first_product_name: null })), null);
  for (const patch of [{ version: 0.5 }, { shipped_at: "x" }, { confirmed_at: undefined }, { lines: [{}] }, { lines: "x" }]) {
    assert.equal(parseOrderDetail({ ...orderDetail, ...patch }), null, JSON.stringify(patch));
  }
});

// 1.0 기능 1: 확정 취소. 취소된 주문 상세는 취소 시각, 취소한 사람, 사유 메모를 더한다. 이 열이 없는 본문(취소 전에 저장된 멱등 재생)은 null과 같다.
const cancelledDetail = {
  ...orderDetail,
  status: "CANCELLED",
  version: 3,
  cancelled_at: "2026-12-02T11:00:00Z",
  cancelled_by: { user_id: "77777777-7777-4777-8777-777777777777", display_name: "김서연" },
  cancel_note: "거래처 요청으로 납기 변경",
};

test("a cancelled order detail carries the time, the person and the note; a body without them reads as null", () => {
  const cancelled = parseOrderDetail(cancelledDetail);
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.cancelledAt, "2026-12-02T11:00:00Z");
  assert.deepEqual(cancelled.cancelledBy, { userId: "77777777-7777-4777-8777-777777777777", displayName: "김서연" });
  assert.equal(cancelled.cancelNote, "거래처 요청으로 납기 변경");

  const older = parseOrderDetail(orderDetail);
  assert.deepEqual([older.cancelledAt, older.cancelledBy, older.cancelNote], [null, null, null]);
  const noMemo = parseOrderDetail({ ...cancelledDetail, cancel_note: null });
  assert.equal(noMemo.cancelNote, null);
  for (const patch of [{ cancelled_at: "x" }, { cancelled_by: "x" }, { cancelled_by: { user_id: "u" } }, { cancel_note: 5 }]) {
    assert.equal(parseOrderDetail({ ...cancelledDetail, ...patch }), null, JSON.stringify(patch));
  }
});

test("an ADJUST movement carries its reason and memo as the source; a bad reason or memo is refused", () => {
  const adjust = { ...movementRow, type: "ADJUST", on_hand_delta: -6, reserved_delta: 0, source: { type: "ADJUST", reason: "COUNT_DIFF", note: "3층" } };
  const page = parseStockMovementPage({ ...movementPage, results: [adjust] });
  assert.equal(page.results[0].type, "ADJUST");
  assert.equal(page.results[0].onHandDelta, -6);
  assert.deepEqual(page.results[0].source, { type: "ADJUST", reason: "COUNT_DIFF", note: "3층" });
  const noMemo = parseStockMovementPage({ ...movementPage, results: [{ ...adjust, source: { type: "ADJUST", reason: "OTHER", note: null } }] });
  assert.deepEqual(noMemo.results[0].source, { type: "ADJUST", reason: "OTHER", note: null });
  for (const source of [{ type: "ADJUST", reason: "SOMETHING", note: null }, { type: "ADJUST", note: null }, { type: "ADJUST", reason: "COUNT_DIFF", note: 5 }]) {
    assert.equal(parseStockMovementPage({ ...movementPage, results: [{ ...adjust, source }] }), null, JSON.stringify(source));
  }
});

const adjustmentBody = {
  product,
  reason: "COUNT_DIFF",
  note: null,
  delta: -6,
  balance: { on_hand: 124, reserved: 20, available: 104 },
  movement_id: "99999999-9999-4999-8999-999999999999",
  created_at: "2026-12-10T00:42:00Z",
};

test("a stock adjustment response is read, and a body of another shape is refused", () => {
  assert.deepEqual(parseStockAdjustment(adjustmentBody), {
    product,
    reason: "COUNT_DIFF",
    note: null,
    delta: -6,
    balance: { onHand: 124, reserved: 20, available: 104 },
    movementId: "99999999-9999-4999-8999-999999999999",
    createdAt: "2026-12-10T00:42:00Z",
  });
  assert.equal(parseStockAdjustment({ ...adjustmentBody, note: "메모" }).note, "메모");
  for (const patch of [{ reason: "x" }, { note: 5 }, { delta: 1.5 }, { delta: "1" }, { created_at: "x" }, { movement_id: "" }, { balance: { on_hand: -1, reserved: 0, available: 0 } }, { balance: null }, { product: null }]) {
    assert.equal(parseStockAdjustment({ ...adjustmentBody, ...patch }), null, JSON.stringify(patch));
  }
  assert.equal(parseStockAdjustment(null), null);
});

test("a RELEASE movement is a known type and an unknown one is still refused", () => {
  const release = { ...orderMovementRow, type: "RELEASE", on_hand_delta: 0, reserved_delta: -3 };
  const page = parseStockMovementPage({ ...movementPage, results: [release] });
  assert.equal(page.results[0].type, "RELEASE");
  assert.equal(page.results[0].reservedDelta, -3);
});

// ---------------------------------------------------------------------------------------------
// The write state table (Design/open-items.md, "쓰기 훅 상태 표")

const success = { kind: "success", status: 201, data: { id: "x" } };
const problem = (status, code, extra = {}) => ({ kind: "problem", problem: { status, code, ...extra } });
const busyWithId = problem(503, "STORAGE_BUSY", { requestId: "req-1" });

// Each cell: kind, clearStore, lock, keepInput, next. consumesRecheck, reuseKey and leaveMarker
// are listed only where they are true.
const cell = (kind, clearStore, lock, keepInput, next, more = {}) => ({ kind, clearStore, lock, keepInput, next, ...more });

const table = [
  {
    row: "2xx",
    results: [success, { kind: "success", status: 200, data: null }],
    first: cell("success", true, false, false, "none"),
    recheck: cell("success", true, false, false, "none"),
  },
  {
    row: "400 INVALID_INPUT",
    results: [problem(400, "INVALID_INPUT", { errors: [] })],
    first: cell("invalid-input", true, false, true, "edit"),
    recheck: cell("invalid-input", true, false, true, "edit"), // D15
  },
  {
    row: "409 INSUFFICIENT_STOCK, ORDER_STATE_CONFLICT and STOCK_CHANGED",
    results: [problem(409, "INSUFFICIENT_STOCK"), problem(409, "ORDER_STATE_CONFLICT"), problem(409, "STOCK_CHANGED")],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    row: "409 IDEMPOTENCY_KEY_CONFLICT",
    results: [problem(409, "IDEMPOTENCY_KEY_CONFLICT")],
    first: cell("key-conflict", true, false, true, "resubmit"), // 2026-12-08 decision (SB-09-2 4): new request with a new key
    recheck: cell("key-conflict", true, false, true, "navigate", { leaveMarker: true }), // D16
  },
  {
    // 2.0 I-1: the stored deterministic 409 is replayed by the check as it was told the first time: a refusal, nothing was saved, the form is free.
    row: "409 EXTERNAL_ORDER_NO_ALREADY_EXISTS",
    results: [problem(409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS", { existingOrder: { id: "o-1", orderNo: "SO-2026-000001" } })],
    first: cell("rejected", true, false, true, "resubmit"),
    recheck: cell("rejected", true, false, true, "resubmit"),
  },
  {
    // 2.0 I-4: a ship asked for more than a line had left. The check (a resend of the same key) gets the stored 409 back as the first send did: nothing was shipped.
    row: "409 SHIP_QUANTITY_EXCEEDS_REMAINING",
    results: [problem(409, "SHIP_QUANTITY_EXCEEDS_REMAINING", { shipRemaining: [{ lineId: "l-1", remaining: 3 }] })],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    // 2.0 I-5: a return asked for more than a line could still give back. Like the ship, the check (a resend) gets the stored 409 back: nothing was returned, so it is settled.
    row: "409 RETURN_EXCEEDS_RETURNABLE",
    results: [problem(409, "RETURN_EXCEEDS_RETURNABLE", { returnReturnable: [{ lineId: "l-1", returnable: 3 }] })],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    // 2.0 I-6: a purchase order write that found another status or version. The check (a resend) gets the stored 409 back as the first send did: nothing changed, so it is settled and the page reads the purchase order again.
    row: "409 PO_STATE_CONFLICT",
    results: [problem(409, "PO_STATE_CONFLICT", { stateConflict: { expectedStatus: "DRAFT", currentStatus: "ORDERED", providedVersion: 1, currentVersion: 2 } })],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    // 2.0 I-7: a receipt linked to a purchase order line asked for more than the line had left. The check (a resend) gets the stored 409 back: nothing was received, so it is settled.
    row: "409 PO_RECEIPT_EXCEEDS_REMAINING",
    results: [problem(409, "PO_RECEIPT_EXCEEDS_REMAINING", { remaining: 90 })],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    // 2.0 I-9: the stored 409 of an excel import whose rows were taken between the check and the apply. The check (a resend of the same key and file) gets it back: nothing was written, so it is settled.
    row: "409 IMPORT_CONFLICT",
    results: [problem(409, "IMPORT_CONFLICT")],
    first: cell("business-conflict", true, false, true, "reread"),
    recheck: cell("business-conflict", true, false, true, "reread"),
  },
  {
    // 2.0 I-6: the stored 409 of a supplier name that was taken is replayed by the check like the first send: a refusal, nothing was saved, the form is free.
    row: "409 SUPPLIER_NAME_ALREADY_EXISTS",
    results: [problem(409, "SUPPLIER_NAME_ALREADY_EXISTS")],
    first: cell("rejected", true, false, true, "resubmit"),
    recheck: cell("rejected", true, false, true, "resubmit"),
  },
  {
    row: "403 AUTH_REQUIRED",
    results: [problem(403, "AUTH_REQUIRED")],
    first: cell("session-expired", true, false, false, "login"),
    recheck: cell("session-expired", false, true, false, "login"), // this attempt only; R7 keeps it open
  },
  {
    row: "403 CSRF_FAILED",
    results: [problem(403, "CSRF_FAILED")],
    first: cell("csrf-failed", true, false, true, "resubmit"),
    recheck: cell("csrf-failed", false, true, true, "blocked", { consumesRecheck: true }), // the limit does not grow
  },
  {
    row: "403 ROLE_REQUIRED and 404 NOT_FOUND",
    results: [problem(403, "ROLE_REQUIRED"), problem(404, "NOT_FOUND")],
    first: cell("access-denied", true, false, false, "access"),
    recheck: cell("access-denied", false, true, false, "access"), // no proof of a rollback: stored request stays
  },
  {
    row: "503 STORAGE_BUSY with code and request id",
    results: [busyWithId],
    first: cell("storage-busy", true, false, true, "resubmit", { reuseKey: true }),
    recheck: cell("unconfirmed", false, true, true, "blocked", { consumesRecheck: true }), // still unknown
  },
  {
    row: "no response, unknown code, 5xx of unknown shape",
    results: [
      { kind: "unavailable" },
      problem(500, "INTERNAL_ERROR"),
      problem(500, "STORAGE_INTEGRITY_ERROR", { requestId: "req-2" }),
      problem(503, "STORAGE_BUSY"), // no request id: not the documented rollback answer
      problem(502, "NOT_ACCEPTABLE"),
    ],
    first: cell("unconfirmed", false, true, true, "recheck"),
    recheck: cell("unconfirmed", false, true, true, "blocked", { consumesRecheck: true }),
  },
  {
    row: "not sent",
    results: [{ kind: "not-sent" }, { kind: "aborted" }],
    first: cell("not-sent", true, false, true, "resubmit"),
    recheck: cell("not-sent", false, true, true, "recheck"), // the check did not go out: not counted (D17)
  },
  {
    // Q5: the 4xx the table does not list is shown as a danger alert, not as an unknown result.
    row: "a 4xx outside the table",
    results: [problem(405, "METHOD_NOT_ALLOWED"), problem(415, "UNSUPPORTED_MEDIA_TYPE"), problem(406, "NOT_ACCEPTABLE"), problem(400, "NOT_FOUND"), problem(403, "INVALID_INPUT")],
    first: cell("rejected", true, false, true, "resubmit"),
    recheck: cell("unconfirmed", false, true, true, "blocked", { consumesRecheck: true }),
  },
];

const withDefaults = (expected, phase) => ({
  phase, settled: false, consumesRecheck: false, reuseKey: false, leaveMarker: false, ...expected,
});

// Value: protects=a write with no known result is not retried under a new key, and a refused
// check does not delete the stored request; fails_when=any cell of the table changes;
// no_claim=the hook around it (lib/use-write.test.tsx runs the same cells end to end).
test("every row of the write state table is classified cell by cell, for the first send and for the check", () => {
  for (const { row, results, first, recheck } of table) {
    for (const [index, result] of results.entries()) {
      for (const [phase, expected] of [["first", first], ["recheck", recheck]]) {
        const actual = classifyWrite(result, phase);
        // settled is the server's known answer: every cell that frees the form or ends the check.
        const { settled, ...rest } = actual;
        assert.equal(settled, !actual.lock, `${row} #${index} ${phase}: settled`);
        const { settled: _known, ...want } = withDefaults(expected, phase);
        assert.deepEqual(rest, want, `${row} #${index} ${phase}`);
      }
    }
  }
});

test("a code with a status the backend never pairs it with is not the documented answer", () => {
  // 500 AUTH_REQUIRED is a 5xx of unknown shape; 403 STORAGE_BUSY is a 4xx outside the table.
  assert.equal(classifyWrite(problem(500, "AUTH_REQUIRED"), "first").kind, "unconfirmed");
  assert.equal(classifyWrite(problem(403, "STORAGE_BUSY", { requestId: "r" }), "first").kind, "rejected");
  assert.equal(classifyWrite(problem(200, "INVALID_INPUT"), "first").kind, "rejected");
});

test("classification is a pure function of the result and the phase", () => {
  const input = problem(409, "IDEMPOTENCY_KEY_CONFLICT");
  const before = JSON.stringify(input);
  assert.deepEqual(classifyWrite(input, "first"), classifyWrite(input, "first"));
  assert.equal(JSON.stringify(input), before);
});

// ---------------------------------------------------------------------------------------------
// The action table

test("the action table carries the titles, paths, check kind and marks of the five writes", () => {
  const rows = Object.fromEntries(
    Object.entries(writeActions).map(([name, action]) => [name, [action.label, action.method, action.path("o-1"), action.recheck, action.leaveMarker, action.conflictDestination]]),
  );
  assert.deepEqual(rows, {
    receipt: ["입고", "POST", "receipts/", "resend", true, "stock"],
    "draft-create": ["초안 저장", "POST", "orders/", "resend", true, "orders"],
    "draft-update": ["초안 저장", "PATCH", "orders/o-1/", "resend", false, "order-detail"],
    confirm: ["주문 확정", "POST", "orders/o-1/confirm/", "read-order", false, "order-detail"],
    // 2.0 I-4: a ship leaves PARTIALLY_SHIPPED after the second partial shipment as well, so the status cannot say whether it took effect: the check resends.
    ship: ["출고", "POST", "orders/o-1/ship/", "resend", false, "order-detail"],
    "close-remaining": ["잔량 취소", "POST", "orders/o-1/close-remaining/", "resend", false, "order-detail"],
    return: ["반품", "POST", "orders/o-1/return/", "resend", false, "order-detail"],
    "ship-batch": ["출고", "POST", "orders/ship-batch/", "resend", false, "orders"],
    cancel: ["확정 취소", "POST", "orders/o-1/cancel/", "read-order", false, "order-detail"],
    "draft-delete": ["초안 삭제", "DELETE", "orders/o-1/", "resend", false, "orders"],
    rewrite: ["다시 작성", "POST", "orders/", "resend", false, "order-detail"],
    "product-create": ["상품 등록", "POST", "products/", "resend", false, "products"],
    "product-update": ["상품 수정", "PATCH", "products/o-1/", "resend", false, "products"],
    "product-delete": ["상품 삭제", "DELETE", "products/o-1/", "resend", false, "products"],
    "stock-adjust": ["재고 조정", "POST", "stock-balances/o-1/adjust/", "resend", false, "stock"],
    "customer-create": ["거래처 등록", "POST", "customers/", "resend", false, "customers"],
    "customer-update": ["거래처 수정", "PATCH", "customers/o-1/", "resend", false, "customers"],
    "supplier-create": ["공급처 등록", "POST", "suppliers/", "resend", false, "suppliers"],
    "supplier-update": ["공급처 수정", "PATCH", "suppliers/o-1/", "resend", false, "suppliers"],
    // 2.0 I-6: 발주 쓰기는 모두 같은 키로 다시 보내 확인한다(서버가 키로 먼저 찾아 같은 응답을 준다).
    "po-create": ["발주 저장", "POST", "purchase-orders/", "resend", false, "purchase-orders"],
    "po-update": ["발주 저장", "PATCH", "purchase-orders/o-1/", "resend", false, "purchase-order-detail"],
    "po-delete": ["초안 삭제", "DELETE", "purchase-orders/o-1/", "resend", false, "purchase-orders"],
    "po-submit": ["발주 확정", "POST", "purchase-orders/o-1/submit/", "resend", false, "purchase-order-detail"],
    // 2.0 I-8: 승인, 반려, 철회와 승인 기준 저장도 같은 키로 다시 보내 확인한다(저장된 409도 그대로 재생된다).
    "po-approve": ["발주 승인", "POST", "purchase-orders/o-1/approve/", "resend", false, "purchase-order-detail"],
    "po-reject": ["발주 반려", "POST", "purchase-orders/o-1/reject/", "resend", false, "purchase-order-detail"],
    "po-withdraw": ["승인 요청 철회", "POST", "purchase-orders/o-1/withdraw/", "resend", false, "purchase-order-detail"],
    "po-threshold": ["승인 기준 저장", "PATCH", "settings/purchase-approval/", "resend", false, "purchase-orders"],
    "po-cancel": ["발주 취소", "POST", "purchase-orders/o-1/cancel/", "resend", false, "purchase-order-detail"],
    "po-close": ["잔량 종료", "POST", "purchase-orders/o-1/close/", "resend", false, "purchase-order-detail"],
    "member-create": ["구성원 추가", "POST", "members/", "resend", false, "members"],
    "member-update": ["구성원 변경", "PATCH", "members/o-1/", "resend", false, "members"],
    "member-reset-password": ["비밀번호 재설정", "POST", "members/o-1/reset-password/", "resend", false, "members"],
    "product-import": ["일괄 등록", "POST", "products/import/", "resend", false, "products"],
    "customer-import": ["일괄 등록", "POST", "customers/import/", "resend", false, "customers"],
  });
  // D18: confirm is done at CONFIRMED or beyond. An edit is never read.
  // A cancelled order was confirmed first (a DRAFT cannot be cancelled), so the confirm took effect; so did a partly shipped, a shipped and a closed one.
  assert.deepEqual(writeActions.confirm.doneStatuses, ["CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"]);
  // 2.0 I-4 (E2-9): the ship and the close-remaining are checked by resending, so they read no status.
  assert.equal(writeActions.ship.doneStatuses, undefined);
  assert.equal(writeActions["close-remaining"].doneStatuses, undefined);
  assert.equal(writeActions.return.doneStatuses, undefined);
  assert.deepEqual(writeActions.cancel.doneStatuses, ["CANCELLED"]);
  assert.equal(writeActions["draft-update"].doneStatuses, undefined);
  assert.equal(writeActions.ship.path("a/b"), "orders/a%2Fb/ship/");
});

test("stableStringify ignores object key order and keeps array order", () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } }), stableStringify({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  assert.notEqual(stableStringify({ lines: [{ sku: "A" }, { sku: "B" }] }), stableStringify({ lines: [{ sku: "B" }, { sku: "A" }] }));
  assert.notEqual(stableStringify({ quantity: 1 }), stableStringify({ quantity: 2 }));
  assert.equal(stableStringify({ a: undefined, b: 1 }), stableStringify({ b: 1 }));
});

test("a receipt replayed from before receipt numbers has receiptNo null, and a wrong type is still refused", () => {
  const { receipt_no: _omitted, ...withoutNumber } = receipt;
  assert.equal(parseReceipt(withoutNumber).receiptNo, null);
  assert.equal(parseReceipt({ ...receipt, receipt_no: null }).receiptNo, null);
  assert.equal(parseReceipt(receipt).receiptNo, "RC-2026-000001");
  assert.equal(parseReceipt({ ...receipt, receipt_no: 7 }), null);
  assert.equal(parseReceipt({ ...receipt, receipt_no: "" }), null);
});

test("the SKU picker page is the stock balance page plus as_of; without a time it is unknown", () => {
  const body = { ...clone(balancePage), as_of: "2026-12-09T03:04:05.123456Z" };
  const page = parseSkuPickerPage(body);
  assert.equal(page.asOf, "2026-12-09T03:04:05.123456Z");
  assert.equal(page.results[0].available, 1);
  for (const asOf of [undefined, null, "", "yesterday", 5]) {
    assert.equal(parseSkuPickerPage({ ...body, as_of: asOf }), null, String(asOf));
  }
  assert.equal(parseSkuPickerPage(balancePage), null);
});

// ---- 1.0 기능 7: 단가와 금액 -------------------------------------------------------------------------------------------

test("a product row and a stock balance carry the default purchase price, or null when there is none or the body predates it", () => {
  const rows = (cost) => ({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...productRow, default_price: 8900, ...(cost === undefined ? {} : { default_cost: cost }) }] });
  assert.equal(parseProductPage(rows(5600)).results[0].defaultCost, 5600);
  assert.equal(parseProductPage(rows(0)).results[0].defaultCost, 0);
  assert.equal(parseProductPage(rows(null)).results[0].defaultCost, null);
  assert.equal(parseProductPage(rows(undefined)).results[0].defaultCost, null);
  const balance = (cost) => ({ ...balancePage, results: [{ ...balancePage.results[0], default_cost: cost }] });
  assert.equal(parseStockBalancePage(balance(4700)).results[0].defaultCost, 4700);
  assert.equal(parseStockBalancePage(balance(null)).results[0].defaultCost, null);
  // A cost that is not a whole non-negative number makes the whole page unknown, as a price does.
  for (const bad of [-1, 1.5, "5600", true]) {
    assert.equal(parseProductPage(rows(bad)), null, String(bad));
    assert.equal(parseStockBalancePage(balance(bad)), null, String(bad));
  }
});

test("a product row and a stock balance carry the default selling price, or null when there is none", () => {
  assert.equal(parseProductPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...productRow, default_price: 8900 }] }).results[0].defaultPrice, 8900);
  assert.equal(parseProductPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...productRow, default_price: null }] }).results[0].defaultPrice, null);
  const balance = (price) => ({ ...balancePage, results: [{ ...balancePage.results[0], default_price: price }] });
  assert.equal(parseStockBalancePage(balance(32000)).results[0].defaultPrice, 32000);
  assert.equal(parseStockBalancePage(balance(null)).results[0].defaultPrice, null);
  // A price that is not a whole non-negative number makes the whole page unknown.
  for (const bad of [-1, 1.5, "8900", true]) {
    assert.equal(parseProductPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...productRow, default_price: bad }] }), null, String(bad));
    assert.equal(parseStockBalancePage(balance(bad)), null, String(bad));
  }
});

test("a receipt carries the unit cost and the amount the server worked out; one stored before them reads as null", () => {
  assert.deepEqual(parseReceipt({ ...receipt, unit_cost: 1500, amount: 180000 }).unitCost, 1500);
  assert.deepEqual(parseReceipt({ ...receipt, unit_cost: 1500, amount: 180000 }).amount, 180000);
  assert.equal(parseReceipt(receipt).unitCost, null);
  assert.equal(parseReceipt({ ...receipt, unit_cost: null, amount: null }).amount, null);
  for (const bad of [-1, 1.5, "1500"]) assert.equal(parseReceipt({ ...receipt, unit_cost: bad }), null, String(bad));
});

test("an order line carries its unit price and amount and the order its total; absent or null is none, a bad value is unknown", () => {
  const priced = {
    ...orderDetail,
    lines: [{ ...orderDetail.lines[0], unit_price: 8900, line_amount: 26700 }],
    order_total: 26700,
  };
  const detail = parseOrderDetail(priced);
  assert.deepEqual([detail.lines[0].unitPrice, detail.lines[0].lineAmount, detail.orderTotal], [8900, 26700, 26700]);
  const bare = parseOrderDetail(orderDetail);
  assert.deepEqual([bare.lines[0].unitPrice, bare.lines[0].lineAmount, bare.orderTotal], [null, null, null]);
  for (const bad of [-1, 1.5, "8900", true]) {
    assert.equal(parseOrderDetail({ ...priced, order_total: bad }), null, `total ${bad}`);
    assert.equal(parseOrderDetail({ ...priced, lines: [{ ...priced.lines[0], unit_price: bad }] }), null, `price ${bad}`);
    assert.equal(parseOrderDetail({ ...priced, lines: [{ ...priced.lines[0], line_amount: bad }] }), null, `amount ${bad}`);
  }
});


// 2.0 I-4: every new status is read by the parsers (an order the screen cannot read is refused whole, E2-9), the lines carry what was shipped and
// the detail carries the shipments and the close.
const actor = { user_id: "5f0c1e0a-7b1c-4a53-9d0e-2b6f3f0d9a11", display_name: "박도윤" };
const shipmentBody = {
  id: "77777777-7777-4777-8777-777777777771", shipment_no: "SH-2026-000187", shipped_at: "2026-12-11T06:20:00Z", shipped_by: actor,
  lines: [{ line_id: "66666666-6666-4666-8666-666666666666", product, quantity: 2 }],
};

test("every order status is accepted by the list and the detail parsers, and an unknown one still refuses the body", () => {
  for (const status of ["DRAFT", "CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"]) {
    assert.equal(isOrderStatus(status), true, status);
    assert.equal(parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...orderRow, status }] }).results[0].status, status);
    assert.equal(parseOrderDetail({ ...orderDetail, status }).status, status);
  }
  for (const status of ["ARCHIVED", "partially_shipped", "", null, 4]) {
    assert.equal(isOrderStatus(status), false, String(status));
    assert.equal(parseOrderDetail({ ...orderDetail, status }), null, String(status));
    assert.equal(parseOrderPage({ count: 1, next_cursor: null, previous_cursor: null, results: [{ ...orderRow, status }] }), null, String(status));
  }
});

test("a partly shipped order reads the shipped quantity of each line, the shipments and no shipped_at", () => {
  const body = {
    ...orderDetail,
    status: "PARTIALLY_SHIPPED",
    version: 3,
    lines: [{ ...orderDetail.lines[0], quantity: 3, shipped_quantity: 2 }],
    shipments: [shipmentBody],
  };
  const detail = parseOrderDetail(body);
  assert.equal(detail.status, "PARTIALLY_SHIPPED");
  assert.equal(detail.shippedAt, null);
  assert.deepEqual(detail.lines.map((line) => [line.quantity, line.shippedQuantity]), [[3, 2]]);
  assert.deepEqual(detail.shipments, [
    {
      id: shipmentBody.id, shipmentNo: "SH-2026-000187", shippedAt: "2026-12-11T06:20:00Z", shippedBy: { userId: actor.user_id, displayName: "박도윤" },
      lines: [{ lineId: "66666666-6666-4666-8666-666666666666", product, quantity: 2 }],
    },
  ]);
  // A shipped quantity above the ordered one, a negative or a fractional one is not the server's answer.
  for (const shipped_quantity of [4, -1, 1.5, "2", null]) {
    assert.equal(parseOrderDetail({ ...body, lines: [{ ...body.lines[0], shipped_quantity }] }), null, String(shipped_quantity));
  }
  for (const shipments of [{}, "x", [{ ...shipmentBody, shipment_no: "" }], [{ ...shipmentBody, lines: [{ quantity: 1 }] }], [{ ...shipmentBody, shipped_by: { user_id: "u" } }]]) {
    assert.equal(parseOrderDetail({ ...body, shipments }), null, JSON.stringify(shipments));
  }
});

test("a shipped order stored before shipped_quantity existed reads every line as fully shipped", () => {
  assert.deepEqual(parseOrderDetail({ ...orderDetail, status: "SHIPPED", shipped_at: "2026-12-02T11:00:00Z" }).lines.map((line) => line.shippedQuantity), [3]);
  assert.deepEqual(parseOrderDetail({ ...orderDetail, status: "CONFIRMED" }).lines.map((line) => line.shippedQuantity), [0]);
});

test("a closed order reads when, by whom and the note of the close; the note may be null and the fields may be absent", () => {
  const closed = {
    ...orderDetail, status: "CLOSED", version: 4, closed_at: "2026-12-12T00:40:00Z", closed_by: actor, close_note: "거래처가 남은 수량을 취소함",
    lines: [{ ...orderDetail.lines[0], shipped_quantity: 1 }],
  };
  const detail = parseOrderDetail(closed);
  assert.deepEqual([detail.status, detail.closedAt, detail.closedBy, detail.closeNote], ["CLOSED", "2026-12-12T00:40:00Z", { userId: actor.user_id, displayName: "박도윤" }, "거래처가 남은 수량을 취소함"]);
  assert.equal(parseOrderDetail({ ...closed, close_note: null }).closeNote, null);
  for (const patch of [{ closed_at: "yesterday" }, { closed_by: { user_id: "u" } }, { close_note: 5 }]) {
    assert.equal(parseOrderDetail({ ...closed, ...patch }), null, JSON.stringify(patch));
  }
});

// 2.0 I-7: a receipt linked to a purchase order line carries the order after it; one that is not linked has no such part.
test("a linked receipt reads the purchase order part, an unlinked one has none, and an unreadable part is dropped without losing the receipt", () => {
  assert.equal("purchaseOrder" in parseReceipt(receipt), false);
  const purchaseOrder = { id: "po-1", po_no: "PO-2026-000035", status: "PARTIALLY_RECEIVED", version: 6, line: { id: "l-1", quantity: 300, received_quantity: 150, remaining_quantity: 150 } };
  assert.deepEqual(parseReceipt({ ...receipt, purchase_order: purchaseOrder }).purchaseOrder, {
    id: "po-1", poNo: "PO-2026-000035", status: "PARTIALLY_RECEIVED", version: 6, line: { id: "l-1", quantity: 300, receivedQuantity: 150, remainingQuantity: 150 },
  });
  for (const broken of [{ ...purchaseOrder, status: "NOPE" }, { ...purchaseOrder, line: { ...purchaseOrder.line, remaining_quantity: -1 } }, { ...purchaseOrder, line: null }, "po-1"]) {
    const read = parseReceipt({ ...receipt, purchase_order: broken });
    assert.ok(read && !("purchaseOrder" in read), JSON.stringify(broken));
  }
});

// Value: protects=the import dialog reads the server's check result and apply result as the backend sends them (backend config/importexport.py);
// fails_when=a count or an error row is read from another name, or a body that is not the documented shape is accepted.
test("parseImportPreview reads the dry_run body and rejects other shapes", () => {
  const body = {
    kind: "products", dry_run: true, row_count: 120, create_count: 0, error_count: 62,
    errors: [{ row: 7, column: "SKU", field: "7행 SKU", message: "이미 등록된 SKU입니다(TWL-4080-GY)" }, { row: 9, column: "", field: "9행", message: "양식에 없는 열에 값이 있습니다." }],
  };
  assert.deepEqual(parseImportPreview(body), {
    kind: "products", rowCount: 120, createCount: 0, errorCount: 62,
    errors: [{ row: 7, column: "SKU", message: "이미 등록된 SKU입니다(TWL-4080-GY)" }, { row: 9, column: "", message: "양식에 없는 열에 값이 있습니다." }],
  });
  assert.equal(parseImportPreview({ ...body, dry_run: false }), null);
  assert.equal(parseImportPreview({ ...body, kind: "orders" }), null);
  assert.equal(parseImportPreview({ ...body, error_count: "62" }), null);
  assert.equal(parseImportPreview({ ...body, errors: [{ row: 1 }] }), null);
  assert.equal(parseImportPreview(null), null);
});

test("parseImportResult reads the 201 body", () => {
  assert.deepEqual(parseImportResult({ kind: "customers", created_count: 23 }), { kind: "customers", createdCount: 23 });
  assert.equal(parseImportResult({ kind: "customers", created_count: -1 }), null);
  assert.equal(parseImportResult({ created_count: 3 }), null);
});

// Value: protects=the two import writes are in the write table with the paths the backend serves and the same resend check as the other creations;
// fails_when=a path or a label drifts from backend products/import/ and customers/import/.
test("the import writes are in the write table", () => {
  assert.equal(writeActions["product-import"].path("collection"), "products/import/");
  assert.equal(writeActions["customer-import"].path("collection"), "customers/import/");
  for (const name of ["product-import", "customer-import"]) {
    assert.equal(writeActions[name].method, "POST");
    assert.equal(writeActions[name].recheck, "resend");
    assert.equal(writeActions[name].leaveMarker, false);
  }
  assert.equal(writeActions["product-import"].conflictDestination, "products");
  assert.equal(writeActions["customer-import"].conflictDestination, "customers");
});
