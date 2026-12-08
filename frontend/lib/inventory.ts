// ERP-S03 (stock list and history panel): request paths, wording and the receipt hand-off from ERP-S04.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { historyPageSize, inventoryListSchema, toApiQuery, type ListState } from "./list-query.ts";
import type { MovementType, StockMovement } from "./erp.ts";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// The list read of the page and of the client use the same path, so one list has one key (list-query toApiQuery).
export function stockBalancesPath(orgId: string, state: ListState): string {
  return `${base(orgId)}stock-balances/?${toApiQuery(inventoryListSchema, state)}`;
}

// Only the count of the unfiltered list is wanted: one row on one page.
export function stockTotalPath(orgId: string): string {
  return `${base(orgId)}stock-balances/?page=1&page_size=1`;
}

export function stockMovementsPath(orgId: string, productId: string, page: number): string {
  const query = new URLSearchParams({ product_id: productId, page: String(page), page_size: String(historyPageSize) });
  return `${base(orgId)}stock-movements/?${query.toString()}`;
}

// DESIGN HistoryPanel: the change type is one of three words (the API value stays out of the screen).
export const movementTypeLabels: Record<MovementType, string> = {
  RECEIPT: "입고",
  RESERVE: "확정 예약",
  SHIP: "출고",
};

// The page of the history that comes after `loaded` pages, or undefined at the end (the API says only how many rows).
export function nextHistoryPage(loadedPages: number, count: number): number | undefined {
  return loadedPages * historyPageSize < count ? loadedPages + 1 : undefined;
}

// Rows from several pages in order, each id once (a row that arrived while the person was reading moves the page
// boundary, and the same movement could be on two pages).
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
