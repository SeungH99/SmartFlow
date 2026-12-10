import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  blankAmount,
  estimateAmount,
  formatWon,
  parsePrice,
  parseRequiredPrice,
  priceInputText,
  priceMessages,
  unitPriceMax,
  vatCaption,
} from "../lib/money.ts";

// 1.0 기능 7 단가와 금액: 금액 표기 「1,234,000원」, 단가 칸을 읽는 규칙, 예상 금액.

test("an amount is whole won with the thousands commas and the 원 sign", () => {
  assert.equal(formatWon(0), "0원");
  assert.equal(formatWon(8900), "8,900원");
  assert.equal(formatWon(1_234_000), "1,234,000원");
  assert.equal(formatWon(2 * 10 ** 15), "2,000,000,000,000,000원");
  assert.equal(vatCaption, "부가세 별도 계산 안 함");
  // The empty value of an amount is the app's blank rule, not the sheet's em dash.
  assert.equal(blankAmount, "-");
});

test("the limit matches the server's and the sentences are the sheet's", () => {
  assert.equal(unitPriceMax, 100_000_000);
  assert.equal(priceMessages.invalid, "원 단위 정수로 0 이상 입력하세요.");
  assert.equal(priceMessages.tooMany, "100,000,000원 이하로 입력하세요.");
  assert.equal(priceMessages.costEmpty, "매입 단가를 입력하세요.");
  assert.equal(priceMessages.lineEmpty, "단가를 입력하세요.");
});

test("a price field is empty (no price), or a whole number from 0 to the limit with or without commas", () => {
  assert.deepEqual(parsePrice(""), { ok: true, value: null });
  assert.deepEqual(parsePrice("   "), { ok: true, value: null });
  assert.deepEqual(parsePrice("0"), { ok: true, value: 0 });
  assert.deepEqual(parsePrice("8900"), { ok: true, value: 8900 });
  assert.deepEqual(parsePrice("8,900"), { ok: true, value: 8900 });
  assert.deepEqual(parsePrice(" 1 200 "), { ok: true, value: 1200 });
  assert.deepEqual(parsePrice("100,000,000"), { ok: true, value: 100_000_000 });
  assert.deepEqual(parsePrice("007"), { ok: true, value: 7 });
});

test("a decimal, a negative, letters and a lone sign are the invalid sentence; over the limit is its own sentence", () => {
  for (const text of ["12.5", "5.", ".5", "-1", "-", "--5", "1a", "1e3", "0x10"]) {
    assert.deepEqual(parsePrice(text), { ok: false, message: priceMessages.invalid }, text);
  }
  assert.deepEqual(parsePrice("100,000,001"), { ok: false, message: priceMessages.tooMany });
  assert.deepEqual(parsePrice("9".repeat(30)), { ok: false, message: priceMessages.tooMany });
});

test("a required price (the receipt) has a sentence for empty and the others for the rest", () => {
  assert.deepEqual(parseRequiredPrice("", priceMessages.costEmpty), { ok: false, message: "매입 단가를 입력하세요." });
  assert.deepEqual(parseRequiredPrice("-3", priceMessages.costEmpty), { ok: false, message: priceMessages.invalid });
  assert.deepEqual(parseRequiredPrice("0", priceMessages.costEmpty), { ok: true, value: 0 });
  assert.deepEqual(parseRequiredPrice("1,500", priceMessages.costEmpty), { ok: true, value: 1500 });
});

test("a number goes into a field as text with commas, and nothing as an empty field", () => {
  assert.equal(priceInputText(8900), "8,900");
  assert.equal(priceInputText(0), "0");
  assert.equal(priceInputText(null), "");
  assert.equal(priceInputText(undefined), "");
});

test("the estimate is quantity x price, and none while either is missing", () => {
  assert.equal(estimateAmount(120, 8900), 1_068_000);
  assert.equal(estimateAmount(1_000_000, 100_000_000), 10 ** 14);
  assert.equal(estimateAmount(5, 0), 0);
  assert.equal(estimateAmount(null, 8900), null);
  assert.equal(estimateAmount(5, null), null);
});

test("lib/money.ts stays erasable: relative .ts imports only (CRLF-safe read)", () => {
  const source = readFileSync(new URL("../lib/money.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const match of source.matchAll(/from "(\.[^"]+)"/g)) assert.match(match[1], /\.ts$/);
  assert.doesNotMatch(source, /^\s*enum\s/m);
});
