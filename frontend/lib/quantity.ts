// The whole-number quantity field (DESIGN Field "정수 수량" and its four messages; ERP-S04, and the order line of S06 and S07
// use the same words). Pure and erasable TypeScript: node --test imports it directly.

export const quantityMin = 1;
export const quantityMax = 1_000_000;

// The messages are DESIGN's four, word for word.
export const quantityMessages = {
  empty: "수량을 입력하세요.",
  atLeastOne: "1개 이상으로 입력하세요.",
  decimal: "소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.",
  tooMany: "1,000,000개 이하로 입력하세요.",
} as const;

export type QuantityCheck = { ok: true; value: number } | { ok: false; message: string };

// The characters a person can type into the field: digits, the thousands comma, a dot (to be told it is not allowed)
// and a minus (to be told 1 is the least). Anything else (letters, spaces) is not kept.
export function cleanQuantityInput(text: string): string {
  return text.replace(/[^0-9,.\-]/g, "");
}

// Reads the text as the person typed it. Commas are the thousands separators the field shows, so they are taken out
// before the number is read (DESIGN: "제출 전에 제거한다").
export function parseQuantity(text: string): QuantityCheck {
  const plain = text.replace(/[,\s]/g, "");
  if (plain === "") return { ok: false, message: quantityMessages.empty };
  // 12.5, 5.0, .5 and 5. are all decimals: the server takes whole numbers only.
  if (/^-?\d*\.\d*$/.test(plain) && /\d/.test(plain)) return { ok: false, message: quantityMessages.decimal };
  // Text that is typed but not a whole number ("5-", "--5", "1.2.3", a lone dot) is told what the field takes. The empty
  // message is only for an empty field. A lone minus sign is a number below 1. (Open question: DESIGN has no separate sentence
  // for malformed text, so the whole-number sentence is the closest.)
  if (plain === "-") return { ok: false, message: quantityMessages.atLeastOne };
  if (!/^-?\d+$/.test(plain)) return { ok: false, message: quantityMessages.decimal };
  const value = Number(plain);
  if (value < quantityMin) return { ok: false, message: quantityMessages.atLeastOne };
  if (value > quantityMax) return { ok: false, message: quantityMessages.tooMany };
  return { ok: true, value };
}

const grouped = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

// A whole number written with the thousands commas ("1,200"). Text that is not a plain whole number (12.5, 0, a minus
// sign, nothing) stays as it is, so the person sees what they typed.
export function formatQuantityInput(text: string): string {
  const plain = text.replace(/[,\s]/g, "");
  // A long run of digits is already past the limit and would lose digits as a number: leave it as typed.
  if (!/^\d{1,9}$/.test(plain)) return text;
  return grouped.format(Number(plain));
}
