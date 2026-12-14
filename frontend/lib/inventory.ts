// ERP-S03 (stock list and history panel): request paths, wording and the receipt hand-off from ERP-S04.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { formatCount } from "./format.ts";
import { historyPageSize, inventoryListSchema, toApiQuery, toExportQuery, type ListState } from "./list-query.ts";
import type { AdjustReason, MovementType, StockMovement } from "./erp.ts";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// The list read of the page and of the client use the same path, so one list has one key (list-query toApiQuery).
export function stockBalancesPath(orgId: string, state: ListState): string {
  return `${base(orgId)}stock-balances/?${toApiQuery(inventoryListSchema, state)}`;
}

// 2.0 I-10 (SB-ERP-S03-1440-lowstock 2번): the excel export of the list as filtered now. The same filter names as the list, no cursor, no page size:
// the server reads the whole filter result into one file (4-H a).
export function stockExportPath(orgId: string, state: ListState): string {
  const query = toExportQuery(inventoryListSchema, state);
  return `${base(orgId)}stock-balances/export/${query ? `?${query}` : ""}`;
}

// Only the count of the unfiltered list is wanted: one row on one page.
export function stockTotalPath(orgId: string): string {
  return `${base(orgId)}stock-balances/?page_size=1`;
}

// The history is read from the first row, or from `cursor` (the previous response's next_cursor, passed as received).
export function stockMovementsPath(orgId: string, productId: string, cursor: string | null): string {
  const query = new URLSearchParams({ product_id: productId, page_size: String(historyPageSize) });
  if (cursor !== null) query.set("cursor", cursor);
  return `${base(orgId)}stock-movements/?${query.toString()}`;
}

// 2.0 기능 3 (SB-ERP-S03-1440-lowstock 4번): the caption under a low row's 판매 가능 number. The number is the server's `safety_stock`.
export function lowStockCaption(safetyStock: number): string {
  return `안전재고 ${formatCount(safetyStock)} 미만`;
}

// The [부족] toggle's address (`?low_stock=1`) and the area link of ERP-S09 (「재고 부족 전체 보기」) go to the same list.
export function lowStockListHref(orgId: string): string {
  return `${stockListPath(orgId)}?low_stock=1`;
}

// ERP-S09's 재고 부족 area counts only rows with 판매 가능 1 or more (판매 가능 0 belongs to 판매 불가, 3-D), so its 「전체 보기」 link adds
// stock_state=AVAILABLE: the list it opens has the same rows as the area's count.
export function lowStockAreaHref(orgId: string): string {
  return `${stockListPath(orgId)}?stock_state=AVAILABLE&low_stock=1`;
}

// A row patched at once with the server's confirmed numbers (an adjustment, a receipt, a 409 STOCK_CHANGED) keeps its 부족 flag in step
// until the list is read again: the server's rule (사용 중 and 판매 가능 below a safety stock above 0) applied to those same numbers.
// Without it the caption could stay next to a number that is no longer low, for good if the re-read fails.
export function lowStockAfter(row: { isActive: boolean; safetyStock: number }, available: number): boolean {
  return row.isActive && row.safetyStock > 0 && available < row.safetyStock;
}

// DESIGN HistoryPanel: the change type is one of six words (2.0 I-5 added 반품) (the API value stays out of the screen).
export const movementTypeLabels: Record<MovementType, string> = {
  RECEIPT: "입고",
  RESERVE: "확정 예약",
  SHIP: "출고",
  RELEASE: "예약 해제",
  ADJUST: "재고 조정",
  RETURN: "반품",
};

// 1.0 기능 3 (SB-ERP-S03-1440-adjust 5번): the four reasons, in the order of the radio group. A history row reads 「재고 조정 · 실사 차이」.
export const adjustReasonLabels: Record<AdjustReason, string> = {
  OPENING_STOCK: "기초재고",
  COUNT_DIFF: "실사 차이",
  DAMAGE_LOSS: "파손·분실",
  OTHER: "기타",
};

export const adjustReasonOptions: readonly AdjustReason[] = ["OPENING_STOCK", "COUNT_DIFF", "DAMAGE_LOSS", "OTHER"];

// Rows from several pages in order, each id once. The dedup is defensive only: cursor pages do not drift when new movements
// arrive, so the same movement is not expected on two pages.
export function mergeMovements(pages: readonly (readonly StockMovement[])[]): StockMovement[] {
  const seen = new Set<string>();
  const rows: StockMovement[] = [];
  for (const page of pages) {
    for (const row of page) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
  }
  return rows;
}

// Why a read failed, in the words of the list and panel alerts (the sheets: "서버가 응답하지 않았습니다.").
export type ReadFailureKind = "problem" | "unavailable" | "aborted" | "shape";

export function readFailureCause(kind: ReadFailureKind): string {
  if (kind === "shape") return "서버 응답을 읽지 못했습니다.";
  if (kind === "problem") return "서버가 요청을 처리하지 못했습니다.";
  return "서버가 응답하지 않았습니다.";
}

// ---------------------------------------------------------------------------------------------
// The hand-off from ERP-S04 (Rulings G11, 화면정의서 receipt row): the page address says which row to select
// (?sku=<SKU>&product=<id>) and a one-time note in sessionStorage carries the numbers for the success alert. ERP-S04 writes
// it just before it leaves, ERP-S03 takes it once. The note holds only what the server confirmed.

export const receiptFlashKey = "smartflow:receipt-flash";

// A note that was never taken (the move failed) must not announce a success later. The time limit is Claude's choice.
export const receiptFlashTtlMs = 10 * 60 * 1000;

export type ReceiptFlash = {
  userId: string;
  orgId: string;
  productId: string;
  sku: string;
  // The quantity that was received and the server's sellable number after it (화면정의서: "판매 가능 {서버 값}개").
  quantity: number;
  available: number;
  // 1.0 기능 7: the amount the server worked out for the receipt (quantity x unit cost, in won). Absent: the server sent none.
  amount?: number;
  savedAt: number;
};

type FlashStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseFlash(raw: string | null): ReceiptFlash | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  if (typeof note.userId !== "string" || typeof note.orgId !== "string" || typeof note.productId !== "string" ||
      typeof note.sku !== "string" || !note.sku || !isCount(note.quantity) || !isCount(note.available) ||
      typeof note.savedAt !== "number") {
    return null;
  }
  return {
    userId: note.userId, orgId: note.orgId, productId: note.productId, sku: note.sku,
    quantity: note.quantity, available: note.available, savedAt: note.savedAt,
    ...(isCount(note.amount) ? { amount: note.amount } : {}),
  };
}

export function saveReceiptFlash(storage: FlashStorage, flash: ReceiptFlash): boolean {
  try {
    storage.setItem(receiptFlashKey, JSON.stringify(flash));
    return true;
  } catch {
    return false;
  }
}

// Reads the note and removes it in the same call, whether or not it fits this visit: a note is for one arrival. It fits
// when it is this user's, this organization's, for the row the address names, and not older than the limit.
// Anything else gives null and is gone.
export function takeReceiptFlash(
  storage: FlashStorage,
  who: { userId: string; orgId: string; productId: string | null; now: number },
): ReceiptFlash | null {
  let raw: string | null;
  try {
    raw = storage.getItem(receiptFlashKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  // The note belongs to the arrival with its address. Another address (the person opened the list by hand) leaves it for
  // the arrival it was written for, until it expires.
  const flash = parseFlash(raw);
  if (flash === null) {
    try { storage.removeItem(receiptFlashKey); } catch { /* nothing to do */ }
    return null;
  }
  if (who.productId === null || flash.productId !== who.productId) {
    if (who.now - flash.savedAt > receiptFlashTtlMs) {
      try { storage.removeItem(receiptFlashKey); } catch { /* nothing to do */ }
    }
    return null;
  }
  try { storage.removeItem(receiptFlashKey); } catch { /* nothing to do */ }
  if (flash.userId !== who.userId || flash.orgId !== who.orgId) return null;
  if (who.now - flash.savedAt > receiptFlashTtlMs || flash.savedAt > who.now + 60_000) return null;
  return flash;
}

// ---------------------------------------------------------------------------------------------
// ERP-S04 (receipt registration): the read of one product's balance by its SKU, the leave dialog words and the way back to ERP-S03.

// A read by SKU prefix returns at most 20 products. (The picker modal reads 8 at a time: skuPickerPageSize below.)
export const skuSearchPageSize = 20;

// The stock balances of the organization read by SKU prefix (the backend lowercases and matches the start of the SKU). The
// receipt form reads the product it just picked with it (its real stock and the server's time), and ERP-S07 reads the
// reference numbers of the lines it shows. An empty prefix is the first 20 products.
export function skuSearchPath(orgId: string, prefix: string): string {
  const query = new URLSearchParams({ page_size: String(skuSearchPageSize) });
  if (prefix) query.set("sku", prefix);
  return `${base(orgId)}stock-balances/?${query.toString()}`;
}

// ERP-S07's reference read of a draft line (판매 가능 (참고)): the same read as skuSearchPath, but it also returns products that are
// switched off (include_inactive=1) so a line keeps its number and the page can say the product is off before the confirm.
export function referenceSearchPath(orgId: string, prefix: string): string {
  return `${skuSearchPath(orgId, prefix)}&include_inactive=1`;
}

// ---------------------------------------------------------------------------------------------
// The SKU picker modal (Decisions 147, 148, 150): one list read, GET stock-balances/, 8 rows a page.

export const skuPickerPageSize = 8;

// "available" = 판매 가능 1 or more (stock_state=AVAILABLE), "out" = 판매 가능 0 (OUT_OF_STOCK), "all" = no filter.
export type SkuPickerStatus = "all" | "available" | "out";

const skuPickerStockState: Record<SkuPickerStatus, string | null> = {
  all: null,
  available: "AVAILABLE",
  out: "OUT_OF_STOCK",
};

// `q` matches a SKU prefix or a product-name substring, case-insensitively (the server trims it, at most 200 characters).
// `cursor` is the previous response's next_cursor or previous_cursor, passed as received. When `q` or `status` changes, the
// caller drops the cursor and reads the first page again (API 명세서 3절 목록).
export function skuPickerPath(
  orgId: string,
  options: { q?: string; status?: SkuPickerStatus; cursor?: string | null } = {},
): string {
  const query = new URLSearchParams({ page_size: String(skuPickerPageSize) });
  const text = (options.q ?? "").trim();
  if (text) query.set("q", text);
  const stockState = skuPickerStockState[options.status ?? "all"];
  if (stockState !== null) query.set("stock_state", stockState);
  if (options.cursor) query.set("cursor", options.cursor);
  return `${base(orgId)}stock-balances/?${query.toString()}`;
}

export function stockListPath(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/inventory`;
}

export function receiptFormPath(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/receipts/new`;
}

// ERP-S03 with the saved SKU's row selected and its history open (화면정의서 ERP-S04 상태, Rulings G11).
export function receiptDoneHref(orgId: string, sku: string, productId: string): string {
  const query = new URLSearchParams({ sku, product: productId });
  return `${stockListPath(orgId)}?${query.toString()}`;
}

// What is lost when the person leaves (DESIGN Dialog 입력 폐기 확인, Decisions 59): the SKU and the quantity when both are
// filled, only the filled one otherwise, and no values when only a search text was typed.
export function receiptLeaveSummary(sku: string | null, quantityText: string): string {
  const quantity = quantityText.trim();
  if (sku && quantity) return `입력 중인 입고(${sku} · ${quantity}개)`;
  if (sku) return `입력 중인 입고(${sku})`;
  if (quantity) return `입력 중인 입고(수량 ${quantity}개)`;
  return "입고 등록에 입력한 내용";
}

// ---------------------------------------------------------------------------------------------
// The stock adjustment dialog (ERP-S03, 1.0 기능 3: SB-ERP-S03-1440-adjust, -390-adjust).

// The server's bounds (backend inventory.models.STOCK_LIMIT and MAX_ADJUST_NOTE).
export const stockLimit = 2147483647;
export const adjustNoteMaxLength = 200;

// The counted quantity as the person typed it: digits, with spaces and thousands commas allowed. Nothing else is a number.
export type CountedInput = { kind: "empty" } | { kind: "invalid" } | { kind: "ok"; value: number };

export function readCountedInput(text: string): CountedInput {
  const compact = text.replace(/[\s,]/gu, "");
  if (compact === "") return { kind: "empty" };
  if (!/^\d{1,10}$/u.test(compact)) return { kind: "invalid" };
  const value = Number(compact);
  return value > stockLimit ? { kind: "invalid" } : { kind: "ok", value };
}

export const adjustRequiredMessages = {
  counted: "실사 수량을 입력하세요",
  reason: "사유를 고르세요",
  note: "사유가 기타이면 메모를 입력하세요",
} as const;

export const adjustInvalidMessage = "실사 수량은 0 이상의 정수로 입력하세요";

// The `code` of the server's 400 on /counted_quantity when the count is below what confirmed orders reserve (1.0 계획 3-B). The screen shows
// the link to the SKU's confirmed orders by this code, not by the sentence. Whether the count is below the reserved quantity, or the same as
// the current one, is the server's decision: the numbers the screen holds can be old.
export const belowReservedCode = "BELOW_RESERVED";

// The SKU's confirmed orders: the order list with the awaiting-ship filter (confirmed and partly shipped orders both keep a reservation, 2.0 I-4)
// and the SKU as the search (it matches an order number or an item SKU).
export function confirmedOrdersOfSkuHref(orgId: string, sku: string): string {
  const query = new URLSearchParams({ status: "CONFIRMED,PARTIALLY_SHIPPED", q: sku });
  return `/o/${encodeURIComponent(orgId)}/orders?${query.toString()}`;
}

// What is lost when the dialog closes with input in it (SB-09-1 입력 폐기 확인).
export function adjustLeaveSummary(input: { counted: string; reason: AdjustReason | null; note: string }): string {
  const counted = input.counted.trim();
  const parts = [counted ? `실사 ${counted}개` : "", input.reason ? adjustReasonLabels[input.reason] : ""].filter(Boolean);
  return parts.length > 0 ? `입력 중인 재고 조정(${parts.join(" · ")})` : "재고 조정에 입력한 내용";
}
