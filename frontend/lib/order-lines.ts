// The line items of an order draft (ERP-S06; the same editor serves ERP-S07): the pure rules, away from the screen.
// Erasable TypeScript and relative .ts imports: node --test imports it directly.
//
// A line keeps the order the person entered it in: the request lists the lines in that order and the backend compares them in
// that order (API 명세서 POST orders/). Nothing here sorts.

import { formatCount } from "./format.ts";
import { formatQuantityInput, parseQuantity, type QuantityCheck } from "./quantity.ts";
import type { OrderLine } from "./erp.ts";

export const maxOrderLines = 20;

// DESIGN LineItemEditor, SB-ERP-S06 (the sentences are the sheet's and DESIGN's).
export const lineMessages = {
  empty: "품목을 1개 이상 추가해야 저장할 수 있습니다.",
  limit: "품목은 최대 20개입니다. 추가하려면 기존 품목을 삭제하세요.",
  duplicate: "이미 추가된 품목입니다.",
  // The sentence of a SKU trigger that has no pick (the modal is not opened for it, Decisions 145).
  pickFirst: "SKU를 선택하세요.",
} as const;

export type DraftLine = {
  // Stable for the life of the row (a counter), so a row's field keeps its identity while rows come and go.
  key: string;
  productId: string;
  sku: string;
  name: string;
  // The sellable number the search gave when the line was added. A reference, never the server's answer for the order.
  available?: number;
  // What the person typed in the quantity field (commas allowed, checked by parseQuantity).
  quantityText: string;
  // ERP-S07 (the draft that is edited): the quantity the last saved version has for this product. A line without it is new.
  savedQuantity?: number;
  // ERP-S07: a saved line the person deleted. It stays in the list (struck through, [되살리기]) until the draft is saved,
  // keeps its place in `lines`, and is not part of the request.
  removed?: boolean;
};

export type LineErrors = {
  // A problem of the list as a whole (no line at all).
  list: string | null;
  // The message of a row, by row key.
  rows: Record<string, string>;
};

export function lineQuantity(line: DraftLine): QuantityCheck {
  return parseQuantity(line.quantityText);
}

// The lines the request carries and the count shows: the ones not deleted, in the order entered.
export function activeLines(lines: readonly DraftLine[]): DraftLine[] {
  return lines.filter((line) => !line.removed);
}

// ERP-S07: the editor's lines for a saved order, in the order the server has them. `references` is the sellable number read for each
// product (a reference); a product without one has none shown.
export function linesFromOrder(lines: readonly OrderLine[], references: Readonly<Record<string, number>> = {}): DraftLine[] {
  return lines.map((line) => ({
    key: `s-${line.id}`,
    productId: line.product.id,
    sku: line.product.sku,
    name: line.product.name,
    ...(references[line.product.id] !== undefined ? { available: references[line.product.id] } : {}),
    quantityText: formatQuantityInput(String(line.quantity)),
    savedQuantity: line.quantity,
  }));
}

// What the person changed in a line, against the last saved version (DESIGN LineItemEditor, Decisions 127): a new line, a deleted
// one, or a saved one whose quantity differs. A quantity that is not a valid number counts as changed (it is not the saved one).
export type LineChange = "added" | "removed" | "edited";

export function lineChange(line: DraftLine): LineChange | null {
  if (line.savedQuantity === undefined) return line.removed ? null : "added";
  if (line.removed) return "removed";
  const check = lineQuantity(line);
  return check.ok && check.value === line.savedQuantity ? null : "edited";
}

export function isDraftChanged(lines: readonly DraftLine[]): boolean {
  return lines.some((line) => lineChange(line) !== null);
}

// How many lines ask for more than their reference sellable number (the 「판매 가능 초과 n행」 summary).
export function excessRowCount(lines: readonly DraftLine[]): number {
  return activeLines(lines).filter((line) => referenceExcess(line) > 0).length;
}

// The body of PATCH orders/{id}/: the version that was read and the complete list of lines, in the order entered, or null while a
// quantity is not valid or no line is left.
// `customerId` is the order's customer after the edit (1.0 기능 4): a string, or null for none. Left out (undefined) the key is not sent and the
// server keeps the customer.
export function updateRequestBody(
  lines: readonly DraftLine[],
  version: number,
  customerId?: string | null,
): { version: number; lines: { product_id: string; quantity: number }[]; customer_id?: string | null } | null {
  const body = draftRequestBody(activeLines(lines));
  if (!body) return null;
  return customerId === undefined ? { version, lines: body.lines } : { version, lines: body.lines, customer_id: customerId };
}

// ERP-S07 409 INSUFFICIENT_STOCK: the shortages the server named, by the key of the line of that SKU. The numbers are the server's.
export type Shortage = { sku: string; requestedQuantity: number; available: number };

export function shortageRows(lines: readonly DraftLine[], shortages: readonly Shortage[]): Record<string, Shortage> {
  const rows: Record<string, Shortage> = {};
  for (const shortage of shortages) {
    const line = activeLines(lines).find((candidate) => candidate.sku === shortage.sku);
    if (line) rows[line.key] = shortage;
  }
  return rows;
}

// 409 PRODUCT_INACTIVE: the lines whose SKU the server named (SB-ERP-S07-1440-inactive number 2).
export function inactiveRows(lines: readonly DraftLine[], skus: readonly string[]): string[] {
  const named = new Set(skus);
  return activeLines(lines).filter((line) => named.has(line.sku)).map((line) => line.key);
}

export const inactiveMessage = "사용 안 함 상품입니다. 행을 지우거나 다른 상품으로 바꾸세요.";

// 「판매 가능 0개 · 12개 부족」 (SB-ERP-S07-1440-409 number 3).
export function shortageMessage(shortage: Shortage): string {
  return `판매 가능 ${formatCount(shortage.available)}개 · ${formatCount(shortage.requestedQuantity - shortage.available)}개 부족`;
}

// What is wrong with the lines as they are now. The checks run on every line; which of them the person sees is decided by
// visibleLineErrors.
export function clientLineErrors(lines: readonly DraftLine[]): LineErrors {
  const rows: Record<string, string> = {};
  const seen = new Set<string>();
  const shown = activeLines(lines);
  for (const line of shown) {
    if (seen.has(line.productId)) {
      rows[line.key] = lineMessages.duplicate;
      continue;
    }
    seen.add(line.productId);
    const check = lineQuantity(line);
    if (!check.ok) rows[line.key] = check.message;
  }
  const list = shown.length === 0 ? lineMessages.empty : shown.length > maxOrderLines ? lineMessages.limit : null;
  return { list, rows };
}

// The body of POST orders/ in the order of the lines, or null while a quantity is not valid.
export function draftRequestBody(lines: readonly DraftLine[]): { lines: { product_id: string; quantity: number }[] } | null {
  const body: { product_id: string; quantity: number }[] = [];
  for (const line of lines) {
    const check = lineQuantity(line);
    if (!check.ok) return null;
    body.push({ product_id: line.productId, quantity: check.value });
  }
  return body.length === 0 ? null : { lines: body };
}

// How many more than the reference sellable number a quantity asks for (0 when it does not, or when no reference is known).
// DESIGN 참고 판매 가능 초과: the caption 「참고 판매 가능보다 n개 많음 · 확정 때 다시 확인」. The compared value is the one the
// search gave at the time the line was added; no result number is worked out.
export function referenceExcess(line: DraftLine): number {
  if (line.available === undefined) return 0;
  const check = lineQuantity(line);
  return check.ok && check.value > line.available ? check.value - line.available : 0;
}

// 1.0 기능 4: the server's 400 about the customer (/customer_id: switched off, not a UUID) goes to the customer field, not to the lines.
// Returns its sentence (null when there is none) and the other errors for serverLineProblems.
export function splitCustomerError<T extends { field?: string; message: string }>(errors: readonly T[]): { customer: string | null; rest: T[] } {
  const found = errors.find((error) => error.field === "/customer_id" && error.message);
  return { customer: found?.message ?? null, rest: errors.filter((error) => error.field !== "/customer_id") };
}

// The server's 400 errors by place (Rulings G20): /lines/N/... goes to the N-th line as entered, /lines to the list, and the rest
// stay for the summary. An index that names no line is kept for the summary as well.
// `kinds` says whether a row's message was about its SKU or its quantity (the summary names it: 「3행 수량」, 「7행 SKU」).
export type ServerLineProblems = {
  list: string | null;
  rows: Record<string, string>;
  kinds: Record<string, "sku" | "quantity">;
  other: string[];
};

export function serverLineProblems(
  errors: readonly { field?: string; message: string }[],
  lines: readonly DraftLine[],
): ServerLineProblems {
  const problems: ServerLineProblems = { list: null, rows: {}, kinds: {}, other: [] };
  for (const error of errors) {
    if (!error.message) continue;
    const match = /^\/lines\/(\d+)(?:\/(product_id|quantity))?$/.exec(error.field ?? "");
    if (error.field === "/lines") {
      problems.list ??= error.message;
    } else if (match && lines[Number(match[1])]) {
      const key = lines[Number(match[1])].key;
      if (problems.rows[key] === undefined) {
        problems.rows[key] = error.message;
        problems.kinds[key] = match[2] === "product_id" ? "sku" : "quantity";
      }
    } else {
      problems.other.push(error.message);
    }
  }
  return problems;
}

// The errors on screen. The client's checks show after a try to save, or for a row whose quantity the person has left; the
// server's messages show always, and replace the client's for the same row.
export function visibleLineErrors(
  lines: readonly DraftLine[],
  options: { submitted: boolean; touched: ReadonlySet<string>; server: ServerLineProblems | null },
): LineErrors {
  const client = clientLineErrors(lines);
  const rows: Record<string, string> = {};
  for (const line of lines) {
    const server = options.server?.rows[line.key];
    if (server !== undefined) rows[line.key] = server;
    else if (client.rows[line.key] !== undefined && (options.submitted || options.touched.has(line.key))) {
      rows[line.key] = client.rows[line.key];
    }
  }
  return { list: options.server?.list ?? (options.submitted ? client.list : null), rows };
}

// One entry of the summary alert 「입력을 확인하세요 (n개)」: where it is (the list, or a line by its key; null for a message that has
// no place), what to call it and the message. Entries follow the order of the lines as entered, the list first.
export type LineProblem = { label: string; message: string; target: string | null };

export function lineProblemList(
  lines: readonly DraftLine[],
  errors: LineErrors,
  extra: readonly string[] = [],
  kinds: Readonly<Record<string, "sku" | "quantity">> = {},
): LineProblem[] {
  const list: LineProblem[] = [];
  if (errors.list) list.push({ label: "품목", message: errors.list, target: "list" });
  lines.forEach((line, index) => {
    const message = errors.rows[line.key];
    if (message === undefined) return;
    const sku = kinds[line.key] === "sku" || message === lineMessages.duplicate;
    list.push({ label: `${index + 1}행 ${sku ? "SKU" : "수량"}`, message, target: line.key });
  });
  for (const message of extra) list.push({ label: "입력", message, target: null });
  return list;
}

// The problems of the screen's own check as one sentence for the assertive line (DESIGN Decisions 145): "품목: ... 1행 수량: ...".
export function lineProblemSentence(lines: readonly DraftLine[], errors: LineErrors): string {
  return lineProblemList(lines, errors).map((problem) => `${problem.label}: ${problem.message}`).join(" ");
}
