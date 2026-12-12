import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  activeLines,
  clientLineErrors,
  draftRequestBody,
  excessRowCount,
  isDraftChanged,
  lineChange,
  linesFromOrder,
  shortageMessage,
  shortageRows,
  updateRequestBody,
  externalOrderNoTooLong,
  externalOrderNoTooLongMessage,
  lineMessages,
  lineProblemList,
  maxExternalOrderNo,
  maxOrderLines,
  normalizeExternalOrderNo,
  referenceExcess,
  serverLineProblems,
  splitExternalOrderNoError,
  visibleLineErrors,
} from "../lib/order-lines.ts";

const line = (n, quantityText = "", available, unitPriceText = "") => ({ key: `k${n}`, productId: `p-${n}`, sku: `SKU-${n}`, name: `상품 ${n}`, quantityText, unitPriceText, available });

test("the limit is 20 and the sentences are the sheet's", () => {
  assert.equal(maxOrderLines, 20);
  assert.equal(lineMessages.empty, "품목을 1개 이상 추가해야 저장할 수 있습니다.");
  assert.equal(lineMessages.limit, "품목은 최대 20개입니다. 추가하려면 기존 품목을 삭제하세요.");
  assert.equal(lineMessages.duplicate, "이미 추가된 품목입니다.");
});

test("more than 20 active lines is a problem of the list with the limit sentence; a deleted line is not counted", () => {
  const many = Array.from({ length: 21 }, (_, index) => line(index + 1, "1"));
  assert.equal(clientLineErrors(many).list, lineMessages.limit);
  assert.equal(clientLineErrors(many.slice(0, 20)).list, null);
  assert.equal(clientLineErrors([...many.slice(0, 20), { ...many[20], removed: true }]).list, null);
});

test("no line is a problem of the list; each bad quantity is a problem of its row", () => {
  assert.deepEqual(clientLineErrors([]), { list: lineMessages.empty, rows: {}, prices: {} });
  const found = clientLineErrors([line(1, ""), line(2, "0"), line(3, "1.5"), line(4, "1000001"), line(5, "1,000,000"), line(6, "7")]);
  assert.equal(found.list, null);
  assert.deepEqual(Object.keys(found.rows), ["k1", "k2", "k3", "k4"]);
  assert.equal(found.rows.k1, "수량을 입력하세요.");
  assert.equal(found.rows.k2, "1개 이상으로 입력하세요.");
  assert.equal(found.rows.k3, "소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.");
  assert.equal(found.rows.k4, "1,000,000개 이하로 입력하세요.");
});

test("a second line of the same product is the duplicate; the first is kept as it is", () => {
  const found = clientLineErrors([line(1, "5"), { ...line(2, "5"), productId: "p-1" }]);
  assert.deepEqual(found.rows, { k2: lineMessages.duplicate });
});

test("the request body keeps the lines in the order entered and turns the text into numbers", () => {
  assert.deepEqual(draftRequestBody([line(3, "5"), line(1, "1,200")]), {
    lines: [{ product_id: "p-3", quantity: 5 }, { product_id: "p-1", quantity: 1200 }],
  });
  assert.equal(draftRequestBody([]), null);
  assert.equal(draftRequestBody([line(1, "5"), line(2, "")]), null);
});

test("the reference excess is only for a valid quantity above the number the search gave", () => {
  assert.equal(referenceExcess(line(1, "50", 36)), 14);
  assert.equal(referenceExcess(line(1, "36", 36)), 0);
  assert.equal(referenceExcess(line(1, "50", 0)), 50);
  assert.equal(referenceExcess(line(1, "50")), 0);
  assert.equal(referenceExcess(line(1, "0", 36)), 0);
  assert.equal(referenceExcess(line(1, "", 36)), 0);
});

test("server 400 messages go by the index in the request; /lines to the list; the rest to the summary", () => {
  const lines = [line(3, "5"), line(1, "120")];
  const found = serverLineProblems(
    [
      { field: "/lines/1/quantity", message: "수량 문제" },
      { field: "/lines/0/product_id", message: "상품 문제" },
      { field: "/lines/1/product_id", message: "둘째 메시지는 버린다" },
      { field: "/lines", message: "목록 문제" },
      { field: "/lines/9/quantity", message: "없는 행" },
      { field: "/x", message: "기타" },
      { field: "/lines/0/quantity", message: "" },
    ],
    lines,
  );
  assert.equal(found.list, "목록 문제");
  assert.deepEqual(found.rows, { k3: "상품 문제", k1: "수량 문제" });
  assert.deepEqual(found.kinds, { k3: "sku", k1: "quantity" });
  assert.deepEqual(found.other, ["없는 행", "기타"]);
});

test("the client's messages show after a try to save or after the field was left; the server's replace them", () => {
  const lines = [line(1, ""), line(2, "0"), line(3, "5")];
  const none = { submitted: false, touched: new Set(), server: null };
  assert.deepEqual(visibleLineErrors(lines, none), { list: null, rows: {}, prices: {} });
  assert.deepEqual(Object.keys(visibleLineErrors(lines, { ...none, touched: new Set(["k2"]) }).rows), ["k2"]);
  assert.deepEqual(Object.keys(visibleLineErrors(lines, { ...none, submitted: true }).rows), ["k1", "k2"]);
  assert.equal(visibleLineErrors([], { ...none, submitted: true }).list, lineMessages.empty);
  const server = { list: null, rows: { k1: "서버" }, kinds: {}, other: [] };
  assert.equal(visibleLineErrors(lines, { ...none, submitted: true, server }).rows.k1, "서버");
});

test("the summary lists the list first, then the rows as entered, then messages with no place", () => {
  const lines = [line(1, ""), line(2, "0"), line(3, "5")];
  const errors = { list: "목록", rows: { k2: "둘", k1: "하나" } };
  assert.deepEqual(lineProblemList(lines, errors, ["기타"], { k2: "sku" }), [
    { label: "품목", message: "목록", target: "list" },
    { label: "1행 수량", message: "하나", target: "k1" },
    { label: "2행 SKU", message: "둘", target: "k2" },
    { label: "입력", message: "기타", target: null },
  ]);
  const duplicate = lineProblemList([line(1, "5"), { ...line(2, "5"), productId: "p-1" }], clientLineErrors([line(1, "5"), { ...line(2, "5"), productId: "p-1" }]));
  assert.equal(duplicate[0].label, "2행 SKU");
});

test("lib/order-lines.ts stays erasable: relative .ts imports only (CRLF-safe read)", () => {
  const source = readFileSync(new URL("../lib/order-lines.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const l of source.split("\n").filter((x) => x.startsWith("import "))) assert.match(l, /from "\.\/[\w-]+\.ts";$/, l);
  assert.doesNotMatch(source, /\benum\s|\bnamespace\s/);
});

// ---- ERP-S07: the lines of a saved order ----------------------------------------------------------------------------
const savedOrder = [
  { id: "ol-1", product: { id: "p-1", sku: "SKU-1", name: "상품 1" }, quantity: 360 },
  { id: "ol-2", product: { id: "p-2", sku: "SKU-2", name: "상품 2" }, quantity: 12 },
];

test("the lines of a saved order keep the server's order, each with its saved quantity and the reference number read for it", () => {
  const lines = linesFromOrder(savedOrder, { "p-1": 1240 });
  assert.deepEqual(lines.map((item) => [item.productId, item.quantityText, item.savedQuantity, item.available]), [
    ["p-1", "360", 360, 1240],
    ["p-2", "12", 12, undefined],
  ]);
  assert.equal(isDraftChanged(lines), false);
});

test("what changed against the saved version: edited, added, removed; an unreadable quantity counts as edited", () => {
  const [one, two] = linesFromOrder(savedOrder);
  assert.equal(lineChange({ ...one, quantityText: "400" }), "edited");
  assert.equal(lineChange({ ...one, quantityText: "" }), "edited");
  assert.equal(lineChange({ ...one, quantityText: "360" }), null);
  assert.equal(lineChange({ ...two, removed: true }), "removed");
  assert.equal(lineChange(line(9, "5")), "added");
  assert.equal(isDraftChanged([one, { ...two, removed: true }]), true);
  assert.equal(isDraftChanged([one, two, line(9, "5")]), true);
});

test("the update request carries the version that was read and the lines still on screen, in the order entered", () => {
  const [one, two] = linesFromOrder(savedOrder);
  const added = line(9, "5");
  assert.deepEqual(updateRequestBody([one, { ...two, removed: true }, added], 3), {
    version: 3,
    // 1.0 기능 7: a save sends an empty price as an explicit null (a missing key keeps the saved price on the server).
    lines: [{ product_id: "p-1", quantity: 360, unit_price: null }, { product_id: "p-9", quantity: 5, unit_price: null }],
  });
  // A new draft leaves an empty price out.
  assert.deepEqual(draftRequestBody([one, added]), { lines: [{ product_id: "p-1", quantity: 360 }, { product_id: "p-9", quantity: 5 }] });
  assert.deepEqual(activeLines([one, { ...two, removed: true }]).map((item) => item.key), [one.key]);
  // No line left, or a quantity that is not valid: no request.
  assert.equal(updateRequestBody([{ ...one, removed: true }], 3), null);
  assert.equal(updateRequestBody([{ ...one, quantityText: "" }], 3), null);
});

// 2.0 I-1 원본 주문번호: the text is sent trimmed, empty is no number, and an update names it only when the screen has an edit to send.
test("the original order number is trimmed, an empty text is null, and the limit is the server's 64", () => {
  assert.equal(maxExternalOrderNo, 64);
  assert.equal(normalizeExternalOrderNo("  ord-1 \t"), "ord-1");
  assert.equal(normalizeExternalOrderNo(" Ord 1 "), "Ord 1");
  assert.equal(normalizeExternalOrderNo(""), null);
  assert.equal(normalizeExternalOrderNo(" \t\n "), null);
});

// The field does not cut the text; the trimmed text is counted in characters (code points), like the server's str.strip() and len().
test("an original order number is too long only when the trimmed text has more than 64 characters, and the sentence is the server's", () => {
  assert.equal(externalOrderNoTooLongMessage, "원본 주문번호는 64자 이하로 입력하세요.");
  assert.equal(externalOrderNoTooLong("A".repeat(64)), false);
  assert.equal(externalOrderNoTooLong("A".repeat(65)), true);
  // Spaces at the ends do not count (the server trims them), so a pasted " " + 64 characters is fine.
  assert.equal(externalOrderNoTooLong(` ${"A".repeat(64)} `), false);
  assert.equal(externalOrderNoTooLong(`\t${"A".repeat(65)}\n`), true);
  assert.equal(externalOrderNoTooLong(""), false);
  // Characters, not UTF-16 units: 64 emoji are 128 units and fine; Hangul counts one each.
  assert.equal(externalOrderNoTooLong("\u{1F600}".repeat(64)), false);
  assert.equal(externalOrderNoTooLong("\u{1F600}".repeat(65)), true);
  assert.equal(externalOrderNoTooLong("가".repeat(64)), false);
  assert.equal(externalOrderNoTooLong("가".repeat(65)), true);
  // Inner spaces count.
  assert.equal(externalOrderNoTooLong(`${"A".repeat(32)} ${"A".repeat(32)}`), true);
});

test("the update request leaves the number out unless it was given: a text goes trimmed, an empty one as null", () => {
  const [one] = linesFromOrder(savedOrder);
  const lines = [{ product_id: "p-1", quantity: 360, unit_price: null }];
  assert.deepEqual(updateRequestBody([one], 3, null), { version: 3, lines, customer_id: null });
  assert.deepEqual(updateRequestBody([one], 3, "c-1", " ORD-1 "), { version: 3, lines, customer_id: "c-1", external_order_no: "ORD-1" });
  assert.deepEqual(updateRequestBody([one], 3, null, "  "), { version: 3, lines, customer_id: null, external_order_no: null });
  assert.deepEqual(updateRequestBody([one], 3, undefined, ""), { version: 3, lines, external_order_no: null });
  assert.ok(!("external_order_no" in updateRequestBody([one], 3, null, undefined)));
});

test("the server's 400 about the number goes to its field and the other errors stay for the lines", () => {
  const errors = [
    { field: "/external_order_no", message: "사용할 수 없는 문자가 있습니다." },
    { field: "/lines/0/quantity", message: "수량을 입력하세요." },
  ];
  assert.deepEqual(splitExternalOrderNoError(errors), { externalOrderNo: "사용할 수 없는 문자가 있습니다.", rest: [errors[1]] });
  assert.deepEqual(splitExternalOrderNoError([errors[1]]), { externalOrderNo: null, rest: [errors[1]] });
  assert.deepEqual(splitExternalOrderNoError([{ field: "/external_order_no", message: "" }]), { externalOrderNo: null, rest: [] });
});

test("a deleted line is not checked and does not count; the shortage rows are the server's numbers by SKU", () => {
  const [one, two] = linesFromOrder(savedOrder);
  const gone = { ...two, quantityText: "", removed: true };
  assert.deepEqual(clientLineErrors([one, gone]), { list: null, rows: {}, prices: {} });
  assert.equal(excessRowCount([{ ...one, available: 100, quantityText: "360" }, { ...gone, available: 0 }]), 1);
  const rows = shortageRows([one, two], [{ sku: "SKU-2", requestedQuantity: 12, available: 0 }, { sku: "SKU-404", requestedQuantity: 1, available: 0 }]);
  assert.deepEqual(Object.keys(rows), [two.key]);
  assert.equal(shortageMessage({ sku: "SKU-2", requestedQuantity: 12, available: 0 }), "판매 가능 0개 · 12개 부족");
  assert.equal(shortageMessage({ sku: "SKU-1", requestedQuantity: 1250, available: 1000 }), "판매 가능 1,000개 · 250개 부족");
});
