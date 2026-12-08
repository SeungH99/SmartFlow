import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  clientLineErrors,
  draftRequestBody,
  lineMessages,
  lineProblemList,
  maxOrderLines,
  referenceExcess,
  serverLineProblems,
  visibleLineErrors,
} from "../lib/order-lines.ts";

const line = (n, quantityText = "", available) => ({ key: `k${n}`, productId: `p-${n}`, sku: `SKU-${n}`, name: `상품 ${n}`, quantityText, available });

test("the limit is 20 and the sentences are the sheet's", () => {
  assert.equal(maxOrderLines, 20);
  assert.equal(lineMessages.empty, "품목을 1개 이상 추가해야 저장할 수 있습니다.");
  assert.equal(lineMessages.limit, "품목은 최대 20개입니다. 추가하려면 기존 품목을 삭제하세요.");
  assert.equal(lineMessages.duplicate, "이미 추가된 품목입니다.");
});

test("no line is a problem of the list; each bad quantity is a problem of its row", () => {
  assert.deepEqual(clientLineErrors([]), { list: lineMessages.empty, rows: {} });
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
  assert.deepEqual(visibleLineErrors(lines, none), { list: null, rows: {} });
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
