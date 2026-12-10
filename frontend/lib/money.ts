// 1.0 기능 7 단가와 금액: the won amount fields and how an amount is written. Pure and erasable TypeScript: node --test imports it directly.
//
// An amount is whole won, written 「1,234,000원」 with the thousands commas (DESIGN Decisions 161, 167). No VAT is worked out
// (the caption says so). A number that was not saved yet (the receipt preview, an unsaved line, the unsaved total) is only an
// estimate: the screens draw it with the word 「예상」 in text-muted; the amounts the server sent are drawn without it in text-strong.

import { formatCount } from "./format.ts";
import { cleanQuantityInput, formatQuantityInput } from "./quantity.ts";

// The server's upper limit of a unit price (backend config/money.py MAX_UNIT_AMOUNT).
export const unitPriceMax = 100_000_000;

export const priceMessages = {
  // The sentence of an invalid price in an order line and in the product dialog (SB-ERP-S10-1440-price).
  invalid: "원 단위 정수로 0 이상 입력하세요.",
  tooMany: `${formatCount(unitPriceMax)}원 이하로 입력하세요.`,
  // A price that is missing where one is required (the receipt's 매입 단가, an order line that is confirmed without one).
  costEmpty: "매입 단가를 입력하세요.",
  lineEmpty: "단가를 입력하세요.",
} as const;

export const vatCaption = "부가세 별도 계산 안 함";

// 「1,234,000원」.
export function formatWon(value: number): string {
  return `${formatCount(value)}원`;
}

// The empty value of an amount cell: the existing blank rule 「-」 (the sheets draw 「—」; the app's rule wins, report).
export const blankAmount = "-";

// What the person typed in a price field: the keys that may be typed (digits, commas, a dot and a minus to be told they are not allowed).
export const cleanPriceInput = cleanQuantityInput;

// The price text with thousands commas ("8,900"). Text that is not a plain whole number stays as typed.
export const formatPriceInput = formatQuantityInput;

// The price shown in a field for a number (null: an empty field).
export function priceInputText(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : formatPriceInput(String(value));
}

// The result of reading a price field. `value` is null for an empty field: an order line may stay without a price (the draft is
// saved with it and the confirm names it); the receipt and the product dialog decide for themselves what an empty field means.
export type PriceCheck = { ok: true; value: number | null } | { ok: false; message: string };

export function parsePrice(text: string): PriceCheck {
  const plain = text.replace(/[,\s]/g, "");
  if (plain === "") return { ok: true, value: null };
  if (!/^\d+$/.test(plain)) return { ok: false, message: priceMessages.invalid };
  // More than 15 digits would lose digits as a number: it is over the limit anyway.
  if (plain.length > 15) return { ok: false, message: priceMessages.tooMany };
  const value = Number(plain);
  if (value > unitPriceMax) return { ok: false, message: priceMessages.tooMany };
  return { ok: true, value };
}

// A required price (the receipt's 매입 단가): empty is a message of its own.
export function parseRequiredPrice(text: string, emptyMessage: string): { ok: true; value: number } | { ok: false; message: string } {
  const check = parsePrice(text);
  if (!check.ok) return check;
  return check.value === null ? { ok: false, message: emptyMessage } : { ok: true, value: check.value };
}

// The estimate of quantity x price: null when either is missing or invalid. Whole won in an exact integer: both numbers are limited
// (quantity 1,000,000, price 100,000,000), so the product is far below 2^53.
export function estimateAmount(quantityValid: number | null, price: number | null): number | null {
  if (quantityValid === null || price === null) return null;
  return quantityValid * price;
}
