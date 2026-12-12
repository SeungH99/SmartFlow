import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanShipInput,
  initialShipValues,
  parseShipQuantity,
  planShipment,
  remainingOf,
  remainingTotal,
  shipMessages,
  shipOverMessage,
  shipRequestBody,
  shipmentTotal,
} from "../lib/ship.ts";

// 2.0 I-4 (ERP-S08 부분 출고): the pure parts of the quantity fields, the sum and the request body.

const rows = [
  { id: "l-1", sku: "TWL-4080-GY", name: "극세사 수건 40×80 그레이", quantity: 360, shipped: 0 },
  { id: "l-2", sku: "CNT-GLS-1L", name: "유리 밀폐용기 1L 사각", quantity: 125, shipped: 125 },
  { id: "l-3", sku: "BOX-STR-500", name: "밀폐 보관용기 500ml 4개입", quantity: 48, shipped: 0 },
];

test("the remaining of a line is the ordered quantity minus what went out, never negative", () => {
  assert.deepEqual(rows.map(remainingOf), [360, 0, 48]);
  assert.equal(remainingOf({ quantity: 5, shipped: 9 }), 0);
  assert.equal(remainingTotal(rows), 408);
});

test("a field takes digits only: no minus, no dot, no comma, no letters", () => {
  assert.equal(cleanShipInput("-12.5,3a"), "1253");
  assert.equal(cleanShipInput(""), "");
});

test("a quantity is read as typed: empty is 0, over the remaining is the field's error, the limit is the remaining itself", () => {
  assert.deepEqual(parseShipQuantity("", 5), { ok: true, value: 0 });
  assert.deepEqual(parseShipQuantity("0", 5), { ok: true, value: 0 });
  assert.deepEqual(parseShipQuantity("5", 5), { ok: true, value: 5 });
  assert.deepEqual(parseShipQuantity("005", 5), { ok: true, value: 5 });
  assert.deepEqual(parseShipQuantity("6", 5), { ok: false, message: "출고 가능 5개 이하로 입력하세요" });
  assert.deepEqual(parseShipQuantity("1234567890123", 5), { ok: false, message: "출고 가능 5개 이하로 입력하세요" });
  assert.equal(shipOverMessage(1240), "출고 가능 1,240개 이하로 입력하세요");
});

test("the fields start with the whole remaining: pressing the button as it is ships everything that is left", () => {
  assert.deepEqual(initialShipValues(rows), { "l-1": "360", "l-2": "0", "l-3": "48" });
  const plan = planShipment(rows, initialShipValues(rows));
  assert.deepEqual(plan, { quantities: { "l-1": 360, "l-3": 48 }, errors: {}, total: 408, rest: 0, empty: false });
});

test("a partial plan sums what is typed and says what is left; a line with nothing left has no field and is not read", () => {
  const plan = planShipment(rows, { "l-1": "200", "l-2": "999", "l-3": "" });
  assert.deepEqual(plan, { quantities: { "l-1": 200, "l-3": 0 }, errors: {}, total: 200, rest: 208, empty: false });
});

test("a field over the remaining is an error and counts as nothing; all zero is the empty plan (told only without errors)", () => {
  const over = planShipment(rows, { "l-1": "361", "l-3": "3" });
  assert.deepEqual(over.errors, { "l-1": "출고 가능 360개 이하로 입력하세요" });
  assert.deepEqual([over.total, over.rest, over.empty], [3, 405, false]);
  const zero = planShipment(rows, { "l-1": "0", "l-3": "" });
  assert.deepEqual([zero.total, zero.rest, zero.empty], [0, 408, true]);
  assert.equal(shipMessages.needOne, "출고할 수량을 1개 이상 입력하세요");
});

test("the request body has no lines when every line goes out in full (the old body), else only the lines of 1 or more", () => {
  const full = planShipment(rows, initialShipValues(rows)).quantities;
  assert.deepEqual(shipRequestBody(5, rows, full), { version: 5 });
  const partial = planShipment(rows, { "l-1": "200", "l-3": "0" }).quantities;
  assert.deepEqual(shipRequestBody(5, rows, partial), { version: 5, lines: [{ line_id: "l-1", quantity: 200 }] });
  // The last of what is left, after an earlier partial shipment, is a full shipment of the remaining.
  const later = [{ ...rows[0], shipped: 200 }, rows[1], { ...rows[2], shipped: 40 }];
  assert.deepEqual(shipRequestBody(6, later, planShipment(later, initialShipValues(later)).quantities), { version: 6 });
  assert.deepEqual(shipRequestBody(6, later, { "l-1": 160, "l-3": 1 }), { version: 6, lines: [{ line_id: "l-1", quantity: 160 }, { line_id: "l-3", quantity: 1 }] });
});

test("the alert after a shipment sums the last shipment's lines", () => {
  assert.equal(shipmentTotal([{ quantity: 160 }, { quantity: 48 }]), 208);
  assert.equal(shipmentTotal([]), 0);
});
