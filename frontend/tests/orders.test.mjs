import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  arrivalToastKey,
  arrivalToastTtlMs,
  batchShipBody,
  batchShipLimit,
  batchShipLimitMessage,
  canCancelOrder,
  canCreateOrder,
  cancelRequestBody,
  awaitingShipOrdersHref,
  awaitingShipStatus,
  canCloseRemaining,
  closeRequestBody,
  confirmedOrdersHref,
  orderStatusLabel,
  orderStatusLabels,
  deleteToastMessage,
  draftDoneHref,
  draftFlashKey,
  draftFlashTtlMs,
  draftLeaveSummary,
  itemSummary,
  orderBackHref,
  orderDetailHref,
  orderMovementsPath,
  orderPath,
  orderNewHref,
  orderReturnKey,
  orderReturnTtlMs,
  ordersListHref,
  peekOrderReturn,
  releasedTotal,
  rewriteRequestBody,
  rewriteToastMessage,
  saveArrivalToast,
  takeArrivalToast,
  ordersListPath,
  ordersTotalPath,
  saveDraftFlash,
  saveOrderReturn,
  selectionTotals,
  statusFilterLabel,
  takeDraftFlash,
  takeOrderReturn,
} from "../lib/orders.ts";
import { initialListState, orderListSchema, parseListQuery, withFilterChange } from "../lib/list-query.ts";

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

test("list request path: status ALL is not sent, a status and the search are", () => {
  const admin = initialListState(orderListSchema("ADMIN"));
  assert.equal(ordersListPath(orgId, "ADMIN", admin), "/api/v1/organizations/org-1/orders/?page_size=50");
  const drafts = withFilterChange(admin, { filters: { status: "DRAFT" } });
  assert.equal(ordersListPath(orgId, "ADMIN", drafts), "/api/v1/organizations/org-1/orders/?status=DRAFT&page_size=50");
  const searched = withFilterChange(drafts, { search: "SO-2026-0012" });
  assert.match(ordersListPath(orgId, "SALES", searched), /[?&]q=SO-2026-0012(&|$)/);
});

test("WAREHOUSE: an address without status reads 출고 대기 (confirmed and partly shipped), status=ALL reads every status", () => {
  const schema = orderListSchema("WAREHOUSE");
  const bare = parseListQuery(schema, "");
  assert.equal(bare.filters.status, "CONFIRMED,PARTIALLY_SHIPPED");
  assert.match(ordersListPath(orgId, "WAREHOUSE", bare), /[?&]status=CONFIRMED%2CPARTIALLY_SHIPPED(&|$)/);
  const all = parseListQuery(schema, "status=ALL");
  assert.equal(all.filters.status, "ALL");
  assert.doesNotMatch(ordersListPath(orgId, "WAREHOUSE", all), /status=/);
  // A name that is not a status is the role's first filter.
  assert.equal(parseListQuery(schema, "status=SHIPPING").filters.status, "CONFIRMED,PARTIALLY_SHIPPED");
});

test("ADMIN and SALES: an address without status is every status", () => {
  for (const role of ["ADMIN", "SALES"]) {
    const state = parseListQuery(orderListSchema(role), "");
    assert.equal(state.filters.status, "ALL");
    assert.doesNotMatch(ordersListPath(orgId, role, state), /status=/);
  }
});

test("total path: one row, no filter", () => {
  assert.equal(ordersTotalPath(orgId), "/api/v1/organizations/org-1/orders/?page_size=1");
});

test("links go to the detail and to the new draft page", () => {
  assert.equal(orderDetailHref("org 1", "o/1"), "/o/org%201/orders/o%2F1");
  assert.equal(orderNewHref(orgId), "/o/org-1/orders/new");
});

test("only ADMIN and SALES write a draft", () => {
  assert.equal(canCreateOrder("ADMIN"), true);
  assert.equal(canCreateOrder("SALES"), true);
  assert.equal(canCreateOrder("WAREHOUSE"), false);
});

test("item summary: the first name and the other lines", () => {
  assert.equal(itemSummary("라탄 수납 바구니 중형", 1), "라탄 수납 바구니 중형");
  assert.equal(itemSummary("극세사 수건 40×80 그레이", 4), "극세사 수건 40×80 그레이 외 3");
  assert.equal(itemSummary("무광 접시", 2), "무광 접시 외 1");
  assert.equal(itemSummary(null, 0), "");
  assert.equal(itemSummary("", 3), "");
});

test("status filter label: the six statuses and 출고 대기 have one, ALL and unknown values have none", () => {
  assert.equal(statusFilterLabel("DRAFT"), "초안");
  assert.equal(statusFilterLabel("CONFIRMED"), "확정");
  assert.equal(statusFilterLabel("PARTIALLY_SHIPPED"), "일부 출고");
  assert.equal(statusFilterLabel("SHIPPED"), "출고 완료");
  assert.equal(statusFilterLabel("CLOSED"), "종결");
  assert.equal(statusFilterLabel("CANCELLED"), "취소됨");
  assert.equal(statusFilterLabel("CONFIRMED,PARTIALLY_SHIPPED"), "출고 대기");
  assert.equal(statusFilterLabel("toString"), undefined);
  assert.equal(statusFilterLabel("ALL"), undefined);
  assert.equal(statusFilterLabel(undefined), undefined);
});

const note = { userId: "u-1", orgId, orderNo: "SO-2026-001281", savedAt: 1_000_000 };
const who = { userId: "u-1", orgId, now: 1_000_000 + 1000 };

test("return note: written by the row link, taken once, gone after", () => {
  const storage = memory();
  assert.equal(saveOrderReturn(storage, note), true);
  assert.ok(storage.map.has(orderReturnKey));
  assert.equal(takeOrderReturn(storage, who), "SO-2026-001281");
  assert.equal(storage.map.has(orderReturnKey), false);
  assert.equal(takeOrderReturn(storage, who), null);
});

test("return note: another user, another organization or an old note is not used, and is removed", () => {
  for (const other of [{ ...who, userId: "u-2" }, { ...who, orgId: "org-2" }, { ...who, now: note.savedAt + orderReturnTtlMs + 1 }]) {
    const storage = memory();
    saveOrderReturn(storage, note);
    assert.equal(takeOrderReturn(storage, other), null);
    assert.equal(storage.map.has(orderReturnKey), false);
  }
});

test("return note: a note from the future, a damaged note and a storage that throws give null", () => {
  const future = memory();
  saveOrderReturn(future, { ...note, savedAt: who.now + 10 * 60_000 });
  assert.equal(takeOrderReturn(future, who), null);

  for (const raw of ["not json", "[]", "{}", JSON.stringify({ ...note, orderNo: "" }), JSON.stringify({ ...note, savedAt: "x" })]) {
    const storage = memory();
    storage.setItem(orderReturnKey, raw);
    assert.equal(takeOrderReturn(storage, who), null, raw);
    assert.equal(storage.map.has(orderReturnKey), false);
  }

  const broken = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
  assert.equal(takeOrderReturn(broken, who), null);
  assert.equal(saveOrderReturn(broken, note), false);
});

test("lib/orders.ts stays erasable: relative .ts imports only (CRLF-safe read)", () => {
  const source = readFileSync(new URL("../lib/orders.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const line of source.split("\n").filter((l) => l.startsWith("import "))) {
    assert.match(line, /from "\.\/[\w-]+\.ts";$/, line);
  }
  assert.doesNotMatch(source, /\benum\s|\bnamespace\s/);
});

// ---- ERP-S06 draft hand-off ------------------------------------------------------------------------------------
function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

test("the draft links and the leave sentence", () => {
  assert.equal(ordersListHref("org 1"), "/o/org%201/orders");
  // A saved draft goes to the new order's detail; a 2xx the screen could not read has no id, so it goes to the list.
  assert.equal(draftDoneHref("org-1", "o-1"), "/o/org-1/orders/o-1");
  assert.equal(draftDoneHref("org-1"), "/o/org-1/orders");
  assert.equal(draftLeaveSummary(3), "이 주문 초안의 수정 내용(품목 3개)");
  // 1.0 기능 4: a picked customer is part of what disappears; with no line it is the only thing named.
  assert.equal(draftLeaveSummary(0, "거래처 해든유통(가상)"), "이 주문 초안의 수정 내용(거래처 해든유통(가상))");
  assert.equal(draftLeaveSummary(3, "거래처 해든유통(가상)"), "이 주문 초안의 수정 내용(품목 3개, 거래처 해든유통(가상))");
  assert.equal(draftLeaveSummary(2, null), "이 주문 초안의 수정 내용(품목 2개)");
  assert.equal(draftLeaveSummary(0), "이 주문 초안의 수정 내용(품목 0개)");
});

test("the confirmed-orders link names the filter itself, and the awaiting-ship link asks for both statuses a ship can start from", () => {
  assert.equal(confirmedOrdersHref("org 1"), "/o/org%201/orders?status=CONFIRMED");
  assert.equal(awaitingShipStatus, "CONFIRMED,PARTIALLY_SHIPPED");
  assert.equal(awaitingShipOrdersHref("org 1"), "/o/org%201/orders?status=CONFIRMED,PARTIALLY_SHIPPED");
});

test("every status has a label, and a value that is not a status has none (2.0 I-4)", () => {
  assert.deepEqual(orderStatusLabels, {
    DRAFT: "초안", CONFIRMED: "확정", PARTIALLY_SHIPPED: "일부 출고", SHIPPED: "출고 완료", CLOSED: "종결", CANCELLED: "취소됨",
  });
  assert.equal(orderStatusLabel("PARTIALLY_SHIPPED"), "일부 출고");
  assert.equal(orderStatusLabel("constructor"), undefined);
  assert.equal(orderStatusLabel(undefined), undefined);
});

test("the close-remaining body is the cancel body (version, and the note only when there is one); ADMIN and WAREHOUSE close", () => {
  assert.deepEqual(closeRequestBody(3, undefined), { version: 3 });
  assert.deepEqual(closeRequestBody(3, "  거래처 요청  "), { version: 3, note: "거래처 요청" });
  assert.deepEqual(closeRequestBody(3, "   "), { version: 3 });
  assert.deepEqual(["ADMIN", "WAREHOUSE", "SALES"].map(canCloseRemaining), [true, true, false]);
});

test("the draft note is taken once, only by its user and organization, and only while fresh", () => {
  const flash = { userId: "u-1", orgId: orgId, orderId: "o-1", orderNo: "SO-2026-000187", savedAt: 1_000_000 };
  const who = { userId: "u-1", orgId, now: 1_000_000 + 5_000 };

  const storage = memoryStorage();
  assert.equal(saveDraftFlash(storage, flash), true);
  assert.deepEqual(takeDraftFlash(storage, who), flash);
  assert.equal(storage.map.has(draftFlashKey), false);
  assert.equal(takeDraftFlash(storage, who), null);

  for (const [name, taker] of [
    ["another user", { ...who, userId: "u-2" }],
    ["another organization", { ...who, orgId: "org-2" }],
    ["too old", { ...who, now: flash.savedAt + draftFlashTtlMs + 1 }],
    ["from the future", { ...who, now: flash.savedAt - 120_000 }],
  ]) {
    const store = memoryStorage();
    saveDraftFlash(store, flash);
    assert.equal(takeDraftFlash(store, taker), null, name);
    assert.equal(store.map.has(draftFlashKey), false, `${name}: removed`);
  }
});

test("a draft note for another order stays for its own screen; broken values are dropped", () => {
  const flash = { userId: "u-1", orgId, orderId: "o-1", orderNo: "SO-2026-000187", savedAt: 1_000_000 };
  const who = { userId: "u-1", orgId, now: 1_000_000 + 5_000 };
  const storage = memoryStorage();
  saveDraftFlash(storage, flash);
  assert.equal(takeDraftFlash(storage, { ...who, orderId: "o-2" }), null);
  assert.equal(storage.map.has(draftFlashKey), true);
  assert.deepEqual(takeDraftFlash(storage, { ...who, orderId: "o-1" }), flash);

  for (const raw of ["", "not json", "[]", JSON.stringify({ ...flash, orderNo: "" }), JSON.stringify({ ...flash, savedAt: "x" })]) {
    const store = memoryStorage();
    store.map.set(draftFlashKey, raw);
    assert.equal(takeDraftFlash(store, who), null, raw);
    assert.equal(store.map.has(draftFlashKey), false);
  }

  const broken = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
  assert.equal(takeDraftFlash(broken, who), null);
  assert.equal(saveDraftFlash(broken, flash), false);
});

test("the paths of one order: the order and its ledger, read with page_size 100", () => {
  assert.equal(orderPath("org 1", "o/1"), "/api/v1/organizations/org%201/orders/o%2F1/");
  const path = orderMovementsPath("org-1", "o-1");
  assert.equal(path, "/api/v1/organizations/org-1/stock-movements/?order_id=o-1&page_size=100");
});

test("the way back from the detail keeps the filter of the list the order was opened from, and the note stays for the list", () => {
  const who = { userId: "u-1", orgId, now: 1_000_000 + 5_000, orderNo: "SO-2026-001286" };
  const note = { userId: "u-1", orgId, orderNo: "SO-2026-001286", savedAt: 1_000_000, search: "?status=DRAFT&cursor=Ab-_9Zz" };
  const storage = memory();
  saveOrderReturn(storage, note);
  const found = peekOrderReturn(storage, who);
  assert.equal(orderBackHref("/o/org-1/orders", found), "/o/org-1/orders?status=DRAFT&cursor=Ab-_9Zz");
  // Peeking leaves the note: the list takes it on arrival.
  assert.equal(storage.map.has(orderReturnKey), true);
  // Another order, another user, an expired note: no filter.
  assert.equal(peekOrderReturn(storage, { ...who, orderNo: "SO-2026-009999" }), null);
  assert.equal(peekOrderReturn(storage, { ...who, userId: "u-2" }), null);
  assert.equal(peekOrderReturn(storage, { ...who, now: 1_000_000 + orderReturnTtlMs + 1 }), null);
  assert.equal(orderBackHref("/o/org-1/orders", null), "/o/org-1/orders");
});

test("일괄 출고: 한도는 20건이고 안내 문장은 DESIGN의 것이다", () => {
  assert.equal(batchShipLimit, 20);
  assert.equal(batchShipLimitMessage, "한 번에 20건까지 출고할 수 있습니다");
});

test("선택 바의 합계: 품목은 주문별 품목 수의 합, 총 수량은 주문별 총 수량의 합이다(시안: 3건 · 품목 8개 · 총 663개)", () => {
  const rows = [
    { lineCount: 2, totalQuantity: 96 },
    { lineCount: 3, totalQuantity: 533 },
    { lineCount: 3, totalQuantity: 34 },
  ];
  assert.deepEqual(selectionTotals(rows), { count: 3, lines: 8, quantity: 663 });
  assert.deepEqual(selectionTotals(rows.slice(0, 1).concat(rows[2])), { count: 2, lines: 5, quantity: 130 });
  assert.deepEqual(selectionTotals([]), { count: 0, lines: 0, quantity: 0 });
});

test("일괄 출고의 본문은 id 순이고 id와 version만 담으며 받은 배열을 바꾸지 않는다", () => {
  const input = [
    { id: "b", version: 5, extra: "x" },
    { id: "a", version: 2 },
    { id: "c", version: 1 },
  ];
  assert.deepEqual(batchShipBody(input), { orders: [{ id: "a", version: 2 }, { id: "b", version: 5 }, { id: "c", version: 1 }] });
  assert.deepEqual(input.map((order) => order.id), ["b", "a", "c"]);
  // 같은 주문과 버전은 고른 순서와 상관없이 같은 본문이라, 서버가 바쁨(503)이었던 요청이 같은 키로 다시 나간다.
  assert.deepEqual(batchShipBody([...input].reverse()), batchShipBody(input));
});

// ---------------------------------------------------------------------------------------------
// 1.0 기능 1: 확정 취소, 초안 삭제, 다시 작성

test("확정 취소와 초안 삭제는 ADMIN과 SALES만 한다", () => {
  assert.equal(canCancelOrder("ADMIN"), true);
  assert.equal(canCancelOrder("SALES"), true);
  assert.equal(canCancelOrder("WAREHOUSE"), false);
  assert.equal(canCancelOrder(""), false);
});

test("cancelRequestBody: 메모가 없거나 공백뿐이면 키를 보내지 않고 있으면 다듬어 보낸다", () => {
  assert.deepEqual(cancelRequestBody(5, undefined), { version: 5 });
  assert.deepEqual(cancelRequestBody(5, ""), { version: 5 });
  assert.deepEqual(cancelRequestBody(5, "   "), { version: 5 });
  assert.deepEqual(cancelRequestBody(5, "  거래처 요청  "), { version: 5, note: "거래처 요청" });
});

test("releasedTotal은 품목 수량의 합이다", () => {
  assert.equal(releasedTotal([{ quantity: 360 }, { quantity: 48 }, { quantity: 74 }]), 482);
  assert.equal(releasedTotal([]), 0);
});

test("rewriteRequestBody는 취소된 주문의 품목 순서와 수량을 그대로 새 초안 본문으로 옮긴다", () => {
  const lines = [
    { id: "l-1", product: { id: "p-2", sku: "MUG-1", name: "머그" }, quantity: 48 },
    { id: "l-2", product: { id: "p-1", sku: "TWL-1", name: "수건" }, quantity: 360 },
  ];
  assert.deepEqual(rewriteRequestBody(lines), {
    lines: [{ product_id: "p-2", quantity: 48 }, { product_id: "p-1", quantity: 360 }],
  });
});

test("rewriteRequestBody는 품목의 단가도 옮기고(1.0 기능 7) 단가가 없는 품목은 단가를 보내지 않는다", () => {
  const lines = [
    { id: "l-1", product: { id: "p-2" }, quantity: 48, unitPrice: 7500 },
    { id: "l-2", product: { id: "p-1" }, quantity: 360, unitPrice: null },
    { id: "l-3", product: { id: "p-3" }, quantity: 2 },
  ];
  assert.deepEqual(rewriteRequestBody(lines), {
    lines: [{ product_id: "p-2", quantity: 48, unit_price: 7500 }, { product_id: "p-1", quantity: 360 }, { product_id: "p-3", quantity: 2 }],
  });
});

test("arrival toast: the next screen takes it once, and only for the same person and organization", () => {
  const storage = memory();
  const toast = { userId: "u-1", orgId, message: deleteToastMessage, savedAt: 1_000_000 };
  assert.equal(saveArrivalToast(storage, toast), true);
  assert.equal(takeArrivalToast(storage, { userId: "u-1", orgId, now: 1_000_500 }), deleteToastMessage);
  assert.equal(storage.map.has(arrivalToastKey), false);
  assert.equal(takeArrivalToast(storage, { userId: "u-1", orgId, now: 1_000_600 }), null);

  for (const who of [{ userId: "u-2", orgId }, { userId: "u-1", orgId: "org-2" }]) {
    saveArrivalToast(storage, toast);
    assert.equal(takeArrivalToast(storage, { ...who, now: 1_000_500 }), null);
    assert.equal(storage.map.has(arrivalToastKey), false, "a note that does not fit is gone too");
  }
  saveArrivalToast(storage, toast);
  assert.equal(takeArrivalToast(storage, { userId: "u-1", orgId, now: 1_000_000 + arrivalToastTtlMs + 1 }), null);
  storage.setItem(arrivalToastKey, "not json");
  assert.equal(takeArrivalToast(storage, { userId: "u-1", orgId, now: 1_000_500 }), null);
  assert.equal(rewriteToastMessage, "같은 품목으로 새 초안을 만들었습니다");
});

// 1.0 기능 4: 다시 작성은 거래처도 복사하지만 사용 안 함이 된 거래처는 붙이지 않는다.
test("the rewrite body copies the customer unless it was switched off or there is none", async () => {
  const { rewriteRequestBody } = await import("../lib/orders.ts");
  const lines = [{ product: { id: "p-1" }, quantity: 3 }];
  assert.deepEqual(rewriteRequestBody(lines), { lines: [{ product_id: "p-1", quantity: 3 }] });
  assert.deepEqual(rewriteRequestBody(lines, null), { lines: [{ product_id: "p-1", quantity: 3 }] });
  assert.deepEqual(rewriteRequestBody(lines, { id: "c-1", isActive: true }), { lines: [{ product_id: "p-1", quantity: 3 }], customer_id: "c-1" });
  assert.deepEqual(rewriteRequestBody(lines, { id: "c-1", isActive: false }), { lines: [{ product_id: "p-1", quantity: 3 }] });
});

// 2.0 I-1: a cancelled order released its original order number so the rewrite can reuse it (Plan 5-B); the retry that drops it sends null.
test("the rewrite body copies the original order number, and sends no key when there is none or the caller drops it", async () => {
  const { rewriteRequestBody } = await import("../lib/orders.ts");
  const lines = [{ product: { id: "p-1" }, quantity: 3 }];
  const body = [{ product_id: "p-1", quantity: 3 }];
  assert.deepEqual(rewriteRequestBody(lines, null, "ORD-1"), { lines: body, external_order_no: "ORD-1" });
  assert.deepEqual(rewriteRequestBody(lines, { id: "c-1", isActive: true }, "ORD-1"), { lines: body, external_order_no: "ORD-1", customer_id: "c-1" });
  assert.deepEqual(rewriteRequestBody(lines, { id: "c-1", isActive: false }, "ORD-1"), { lines: body, external_order_no: "ORD-1" });
  for (const none of [null, undefined, ""]) assert.deepEqual(rewriteRequestBody(lines, null, none), { lines: body });
});
