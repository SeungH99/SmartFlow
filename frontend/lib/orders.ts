// ERP-S05 (order list): request paths, wording and the one-time note that returns the focus to a row.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { orderListSchema, toApiQuery, type ListState } from "./list-query.ts";
import type { OrderStatus } from "./erp.ts";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// The page (server) and the browser use the same path, so one list has one key (list-query toApiQuery).
// `status=ALL` is not sent: the API reads an absent status as every status.
export function ordersListPath(orgId: string, role: string, state: ListState): string {
  return `${base(orgId)}orders/?${toApiQuery(orderListSchema(role), state)}`;
}

// Only the count of the unfiltered list is wanted: one row on one page.
export function ordersTotalPath(orgId: string): string {
  return `${base(orgId)}orders/?page=1&page_size=1`;
}

// ERP-S07 (order detail) is a page of its own: a whole-document move (Global 6).
export function orderDetailHref(orgId: string, orderId: string): string {
  return `/o/${encodeURIComponent(orgId)}/orders/${encodeURIComponent(orderId)}`;
}

export function orderNewHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/orders/new`;
}

// Drafts are written by ADMIN and SALES only (화면정의서 ERP-S05). WAREHOUSE gets no button at all.
export function canCreateOrder(role: string): boolean {
  return role === "ADMIN" || role === "SALES";
}

export const orderStatusLabels: Record<OrderStatus, string> = {
  DRAFT: "초안",
  CONFIRMED: "확정",
  SHIPPED: "출고 완료",
};

// The label of a status filter value: "ALL" and anything unknown have none (the list is not narrowed).
export function statusFilterLabel(value: string | undefined): string | undefined {
  return value === "DRAFT" || value === "CONFIRMED" || value === "SHIPPED" ? orderStatusLabels[value] : undefined;
}

// 품목 요약 (Decisions 114): the first line's product name and, when there are more lines, 「외 {n}」 with n the other lines.
// An order the API reports with no line has no name to show.
export function itemSummary(firstProductName: string | null, lineCount: number): string {
  if (firstProductName === null || firstProductName === "") return "";
  return lineCount > 1 ? `${firstProductName} 외 ${lineCount - 1}` : firstProductName;
}

// ---------------------------------------------------------------------------------------------
// Coming back from the detail (화면정의서: 돌아올 때 직전 행의 주문 번호 링크로 포커스를 복원한다). The filter, the search and the
// page are in the address, so only the order number is remembered. The row link writes it when the person opens an order,
// the list takes it once when it opens.

export const orderReturnKey = "smartflow:order-return";

// A note that was never taken (the page did not open) must not move the focus much later. The time limit is Claude's choice.
export const orderReturnTtlMs = 30 * 60 * 1000;

type ReturnStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type OrderReturn = { userId: string; orgId: string; orderNo: string; savedAt: number };

function parseReturn(raw: string): OrderReturn | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  if (typeof note.userId !== "string" || typeof note.orgId !== "string" || typeof note.orderNo !== "string" ||
      note.orderNo === "" || typeof note.savedAt !== "number") {
    return null;
  }
  return { userId: note.userId, orgId: note.orgId, orderNo: note.orderNo, savedAt: note.savedAt };
}

export function saveOrderReturn(storage: ReturnStorage, note: OrderReturn): boolean {
  try {
    storage.setItem(orderReturnKey, JSON.stringify(note));
    return true;
  } catch {
    return false;
  }
}

// Reads the note and removes it in the same call, whether or not it fits: a note is for one arrival. It fits when it is
// this user's and this organization's, and not older than the limit. Anything else gives null and is gone.
export function takeOrderReturn(
  storage: ReturnStorage,
  who: { userId: string; orgId: string; now: number },
): string | null {
  let raw: string | null;
  try {
    raw = storage.getItem(orderReturnKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try { storage.removeItem(orderReturnKey); } catch { /* nothing to do */ }
  const note = parseReturn(raw);
  if (note === null) return null;
  if (note.userId !== who.userId || note.orgId !== who.orgId) return null;
  if (who.now - note.savedAt > orderReturnTtlMs || note.savedAt > who.now + 60_000) return null;
  return note.orderNo;
}
