import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cleanQuantityInput, formatQuantityInput, parseQuantity, quantityMax, quantityMessages, quantityMin } from "../lib/quantity.ts";

test("the four messages are DESIGN's, word for word", () => {
  assert.deepEqual(quantityMessages, {
    empty: "수량을 입력하세요.",
    atLeastOne: "1개 이상으로 입력하세요.",
    decimal: "소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.",
    tooMany: "1,000,000개 이하로 입력하세요.",
  });
  assert.equal(quantityMin, 1);
  assert.equal(quantityMax, 1_000_000);
});

test("a whole number from 1 to 1,000,000 is accepted, with or without thousands commas", () => {
  assert.deepEqual(parseQuantity("1"), { ok: true, value: 1 });
  assert.deepEqual(parseQuantity("240"), { ok: true, value: 240 });
  assert.deepEqual(parseQuantity("1,200"), { ok: true, value: 1200 });
  assert.deepEqual(parseQuantity(" 1 200 "), { ok: true, value: 1200 });
  assert.deepEqual(parseQuantity("1,000,000"), { ok: true, value: 1_000_000 });
  assert.deepEqual(parseQuantity("007"), { ok: true, value: 7 });
});

test("empty, zero, negative, decimal and too large each get their own message", () => {
  const message = (text) => {
    const check = parseQuantity(text);
    assert.equal(check.ok, false, text);
    return check.message;
  };
  assert.equal(message(""), quantityMessages.empty);
  assert.equal(message("   "), quantityMessages.empty);
  assert.equal(message("0"), quantityMessages.atLeastOne);
  assert.equal(message("-5"), quantityMessages.atLeastOne);
  assert.equal(message("12.5"), quantityMessages.decimal);
  assert.equal(message("5.0"), quantityMessages.decimal);
  assert.equal(message(".5"), quantityMessages.decimal);
  assert.equal(message("5."), quantityMessages.decimal);
  assert.equal(message("1,000,001"), quantityMessages.tooMany);
  assert.equal(message("99999999999999999999999"), quantityMessages.tooMany);
  // Typed text is never told "empty": a lone minus is below 1, other malformed text gets the whole-number sentence.
  assert.equal(message("-"), quantityMessages.atLeastOne);
  assert.equal(message("."), quantityMessages.decimal);
  assert.equal(message("5-"), quantityMessages.decimal);
  assert.equal(message("--5"), quantityMessages.decimal);
  assert.equal(message("1.2.3"), quantityMessages.decimal);
  assert.equal(message(" , "), quantityMessages.empty);
});

test("typing keeps only digits, commas, dots and minus signs", () => {
  assert.equal(cleanQuantityInput("1a2 b3"), "123");
  assert.equal(cleanQuantityInput("1,2.5-"), "1,2.5-");
  assert.equal(cleanQuantityInput("개 12"), "12");
});

test("the field shows a whole number with thousands commas and leaves anything else as typed", () => {
  assert.equal(formatQuantityInput("1200"), "1,200");
  assert.equal(formatQuantityInput("1,200"), "1,200");
  assert.equal(formatQuantityInput("1000000"), "1,000,000");
  assert.equal(formatQuantityInput("12.5"), "12.5");
  assert.equal(formatQuantityInput("-5"), "-5");
  assert.equal(formatQuantityInput(""), "");
  assert.equal(formatQuantityInput("99999999999"), "99999999999");
});

test("the module is erasable TypeScript with relative imports only (node imports it directly)", () => {
  const source = readFileSync(new URL("../lib/quantity.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(source, /\benum\b|\bnamespace\b/);
  assert.doesNotMatch(source, /^import .* from "@\//m);
});
