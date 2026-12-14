// ERP-S05 (order list): request paths, wording and the one-time note that returns the focus to a row.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { orderListSchema, toApiQuery, toExportQuery, type ListState } from "./list-query.ts";
import type { OrderStatus } from "./erp.ts";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// The page (server) and the browser use the same path, so one list has one key (list-query toApiQuery).
// `status=ALL` is not sent: the API reads an absent status as every status.
export function ordersListPath(orgId: string, role: string, state: ListState): string {
  return `${base(orgId)}orders/?${toApiQuery(orderListSchema(role), state)}`;
}

// 2.0 I-10 (SB-ERP-S05-1440-external 2번): the excel export of the list as filtered now (search and status), one file for the whole result.
// The role gives the status filter its fallback (WAREHOUSE's 출고 대기), exactly as the list read does.
export function ordersExportPath(orgId: string, role: string, state: ListState): string {
  const query = toExportQuery(orderListSchema(role), state);
  return `${base(orgId)}orders/export/${query ? `?${query}` : ""}`;
}

// Only the count of the unfiltered list is wanted: one row on one page.
export function ordersTotalPath(orgId: string): string {
  return `${base(orgId)}orders/?page_size=1`;
}

// ERP-S07 (order detail) is a page of its own: a whole-document move (Global 6).
export function orderDetailHref(orgId: string, orderId: string): string {
  return `/o/${encodeURIComponent(orgId)}/orders/${encodeURIComponent(orderId)}`;
}

// The API paths of one order (ERP-S07). The ledger of an order is read with page_size 100: an order has at most 20 lines and
// each line is reserved once and shipped once, so one page holds the whole history.
export function orderPath(orgId: string, orderId: string): string {
  return `${base(orgId)}orders/${encodeURIComponent(orderId)}/`;
}

export function orderMovementsPath(orgId: string, orderId: string): string {
  const query = new URLSearchParams({ order_id: orderId, page_size: "100" });
  return `${base(orgId)}stock-movements/?${query.toString()}`;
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
  PARTIALLY_SHIPPED: "일부 출고",
  SHIPPED: "출고 완료",
  CLOSED: "종결",
  CANCELLED: "취소됨",
};

// 2.0 I-4 (E2-10): 「출고 대기」 is not a status of its own: it is the two statuses an order can still be shipped from, asked for together
// (`?status=CONFIRMED,PARTIALLY_SHIPPED`). The filter value is that text, and so is the value the API gets.
export const awaitingShipStatus = "CONFIRMED,PARTIALLY_SHIPPED";

export function orderStatusLabel(value: unknown): string | undefined {
  return typeof value === "string" && Object.hasOwn(orderStatusLabels, value) ? orderStatusLabels[value as OrderStatus] : undefined;
}

// The label of a status filter value: "ALL" and anything unknown have none (the list is not narrowed).
export function statusFilterLabel(value: string | undefined): string | undefined {
  if (value === awaitingShipStatus) return "출고 대기";
  return orderStatusLabel(value);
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

// `search` is the query of the list the row was opened from (status, q, cursor): the detail's way back reuses it, so the list
// comes back with its filter (화면정의서 ERP-S05).
export type OrderReturn = { userId: string; orgId: string; orderNo: string; savedAt: number; search?: string };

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
  const search = typeof note.search === "string" && (note.search === "" || note.search.startsWith("?")) ? note.search : undefined;
  return { userId: note.userId, orgId: note.orgId, orderNo: note.orderNo, savedAt: note.savedAt, ...(search !== undefined ? { search } : {}) };
}

function returnFits(note: OrderReturn, who: { userId: string; orgId: string; now: number }): boolean {
  if (note.userId !== who.userId || note.orgId !== who.orgId) return false;
  return !(who.now - note.savedAt > orderReturnTtlMs || note.savedAt > who.now + 60_000);
}

// Reads the note and leaves it in place (the list takes it on arrival). The detail page asks which list its way back leads
// to: the note of this very order, this user and organization, not expired. Anything else gives null.
export function peekOrderReturn(
  storage: ReturnStorage,
  who: { userId: string; orgId: string; now: number; orderNo: string },
): OrderReturn | null {
  let raw: string | null;
  try {
    raw = storage.getItem(orderReturnKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const note = parseReturn(raw);
  return note !== null && note.orderNo === who.orderNo && returnFits(note, who) ? note : null;
}

// The way back to the list: the list the order was opened from with its filter, or the plain list.
export function orderBackHref(listPath: string, note: OrderReturn | null): string {
  return `${listPath}${note?.search ?? ""}`;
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
  if (!returnFits(note, who)) return null;
  return note.orderNo;
}

// ---------------------------------------------------------------------------------------------
// ERP-S06 (order draft): the way back to the list and the words of the leave dialog.

export function ordersListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/orders`;
}

// [출고 대기 주문 목록으로] of the ship success alert (DESIGN Dialog 포커스, Decisions 128, SB-ERP-S07-1440-shipped 3번): the order list with the
// awaiting-ship filter (confirmed and partly shipped), whatever the role's own first filter is (G12: `status` in the address).
export function awaitingShipOrdersHref(orgId: string): string {
  return `${ordersListHref(orgId)}?status=${awaitingShipStatus}`;
}

// [확정 주문 목록으로]: the list narrowed to the confirmed orders only (the batch ship's filter).
export function confirmedOrdersHref(orgId: string): string {
  return `${ordersListHref(orgId)}?status=CONFIRMED`;
}

// Where a saved draft goes: the new order's detail (ERP-S07), which takes the one-time note and tells 「초안 주문 …을 저장했습니다」.
// A 2xx the screen could not read has no order id to go to, so the person goes to the list.
export function draftDoneHref(orgId: string, orderId?: string): string {
  return orderId ? orderDetailHref(orgId, orderId) : ordersListHref(orgId);
}

// 「사라지는 것」 of the leave dialog (SB-09-1, DESIGN 887): 「이 주문 초안의 수정 내용(품목 3개)」. The count is the editor's line count.
// `customerNote` names a customer edit (「거래처 해든유통(가상)」, 「거래처 지움」): it is part of what disappears. With no line it stands alone.
export function draftLeaveSummary(lineCount: number, customerNote?: string | null): string {
  const parts: string[] = [];
  if (lineCount > 0 || !customerNote) parts.push(`품목 ${lineCount}개`);
  if (customerNote) parts.push(customerNote);
  return `이 주문 초안의 수정 내용(${parts.join(", ")})`;
}

// ---------------------------------------------------------------------------------------------
// The hand-off after a saved draft (Task 7 brief, the same way as the receipt note of ERP-S04, Rulings G11): a one-time note in
// sessionStorage with the order number the server gave, taken once by the screen the person arrives on, which writes 「초안 주문
// {주문 번호}을 저장했습니다」. The note holds only what the server confirmed.

export const draftFlashKey = "smartflow:draft-flash";

// A note that was never taken (the move failed) must not announce a success later. The time limit is Claude's choice.
export const draftFlashTtlMs = 10 * 60 * 1000;

export type DraftFlash = { userId: string; orgId: string; orderId: string; orderNo: string; savedAt: number };

function parseDraftFlash(raw: string): DraftFlash | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  if (typeof note.userId !== "string" || typeof note.orgId !== "string" || typeof note.orderId !== "string" ||
      typeof note.orderNo !== "string" || note.orderNo === "" || typeof note.savedAt !== "number") {
    return null;
  }
  return { userId: note.userId, orgId: note.orgId, orderId: note.orderId, orderNo: note.orderNo, savedAt: note.savedAt };
}

export function saveDraftFlash(storage: ReturnStorage, flash: DraftFlash): boolean {
  try {
    storage.setItem(draftFlashKey, JSON.stringify(flash));
    return true;
  } catch {
    return false;
  }
}

// Reads the note and removes it in the same call, whether or not it fits: a note is for one arrival. It fits when it is this
// user's and this organization's and not older than the limit. `orderId` is for a screen that is about one order (the detail
// page): a note for another order stays until it expires.
export function takeDraftFlash(
  storage: ReturnStorage,
  who: { userId: string; orgId: string; now: number; orderId?: string },
): DraftFlash | null {
  let raw: string | null;
  try {
    raw = storage.getItem(draftFlashKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const forget = () => {
    try { storage.removeItem(draftFlashKey); } catch { /* nothing to do */ }
  };
  const flash = parseDraftFlash(raw);
  if (flash === null) {
    forget();
    return null;
  }
  if (who.orderId !== undefined && flash.orderId !== who.orderId) {
    if (who.now - flash.savedAt > draftFlashTtlMs) forget();
    return null;
  }
  forget();
  if (flash.userId !== who.userId || flash.orgId !== who.orgId) return null;
  if (who.now - flash.savedAt > draftFlashTtlMs || flash.savedAt > who.now + 60_000) return null;
  return flash;
}

// ---------------------------------------------------------------------------------------------
// ERP-S05 일괄 출고(T6, Decisions 126): 한 번에 20건까지, 고른 주문의 합계, 요청 본문.

export const batchShipLimit = 20;

// 「한 번에 20건까지 출고할 수 있습니다」. 21건째를 고르려 하거나 머리 체크박스가 20건에서 멈출 때 보인다(DESIGN, 화면 장 1번).
export const batchShipLimitMessage = `한 번에 ${batchShipLimit}건까지 출고할 수 있습니다`;

// 선택 바의 「n건 선택 · 품목 n개 · 총 n개」: 품목은 주문별 품목 수의 합(8 = 2 + 3 + 3)이고 총 수량은 주문별 총 수량의 합이다.
export function selectionTotals(rows: readonly { lineCount: number; totalQuantity: number }[]): {
  count: number;
  lines: number;
  quantity: number;
} {
  let lines = 0;
  let quantity = 0;
  for (const row of rows) {
    lines += row.lineCount;
    quantity += row.totalQuantity;
  }
  return { count: rows.length, lines, quantity };
}

// `POST orders/ship-batch/`의 본문. 주문 배열은 순서에 뜻이 없어 id 순으로 보낸다(API 명세서). 같은 주문과 버전이면 같은 본문이라,
// 서버가 바쁨(503)이었던 요청은 같은 키로 다시 나간다.
export function batchShipBody(orders: readonly { id: string; version: number }[]): { orders: { id: string; version: number }[] } {
  const sorted = orders.map(({ id, version }) => ({ id, version }));
  sorted.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { orders: sorted };
}

// ---------------------------------------------------------------------------------------------
// 1.0 기능 1: 확정 취소, 초안 삭제, 다시 작성 (SB-ERP-S07-1440-cancel / -cancelled / -delete, Decisions 154).

// 확정 취소와 초안 삭제를 보낼 수 있는 역할(확정과 같은 ADMIN, SALES). WAREHOUSE에게는 버튼을 그리지 않는다(서버도 403).
export function canCancelOrder(role: string): boolean {
  return role === "ADMIN" || role === "SALES";
}

// `POST orders/{id}/cancel/`의 본문. 사유 메모는 선택이라 비었으면 키를 보내지 않는다(같은 입력은 같은 본문이다).
export function cancelRequestBody(version: number, note: string | undefined): { version: number; note?: string } {
  const trimmed = note?.trim() ?? "";
  return trimmed === "" ? { version } : { version, note: trimmed };
}

// 2.0 I-4: `POST orders/{id}/close-remaining/`(잔량 취소)의 본문. 확정 취소와 같은 모양이다.
export const closeRequestBody = cancelRequestBody;

// 잔량 취소를 보낼 수 있는 역할(출고와 같은 ADMIN, WAREHOUSE).
export function canCloseRemaining(role: string): boolean {
  return role === "ADMIN" || role === "WAREHOUSE";
}

// 취소하면 풀리는 예약의 합계: 품목 수량의 합이다(대화상자 문장과 취소 직후 알림이 같은 수를 쓴다).
export function releasedTotal(lines: readonly { quantity: number }[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

// [다시 작성]: 취소된 주문의 품목과 수량으로 새 초안을 만드는 본문(기존 `POST orders/`). 순서는 취소된 주문의 표시 순서다.
// 1.0 기능 4: 거래처도 복사한다. 다만 그 거래처가 그사이 사용 안 함이 됐으면 새 초안에는 붙이지 않는다(사용 안 함 거래처는 새로 고를 수 없고
// 서버가 400으로 거절한다). 새 초안에서 다른 거래처를 고를 수 있다. 거래처가 없는 주문은 customer_id 키를 보내지 않는다.
// 1.0 기능 7: a line's unit price is copied too (the new draft starts from what the cancelled order sold at); a line without one sends none.
// 2.0 I-1: the original order number is copied too (Plan 5-B: a cancelled order releases its number so that a rewrite can use it again). An order without
// one, or a caller that leaves it out (the retry that drops it), sends no key. The server may answer 409 when someone else has taken the number since.
export function rewriteRequestBody(
  lines: readonly { product: { id: string }; quantity: number; unitPrice?: number | null }[],
  customer?: { id: string; isActive: boolean } | null,
  externalOrderNo?: string | null,
): {
  lines: { product_id: string; quantity: number; unit_price?: number }[];
  customer_id?: string;
  external_order_no?: string;
} {
  const body = {
    lines: lines.map((line) => ({
      product_id: line.product.id,
      quantity: line.quantity,
      ...(line.unitPrice !== undefined && line.unitPrice !== null ? { unit_price: line.unitPrice } : {}),
    })),
  };
  const withNumber = externalOrderNo ? { ...body, external_order_no: externalOrderNo } : body;
  return customer && customer.isActive ? { ...withNumber, customer_id: customer.id } : withNumber;
}

// ---------------------------------------------------------------------------------------------
// The one-time toast the next screen tells (SB-ERP-S07-1440-cancelled 2번: 「같은 품목으로 새 초안을 만들었습니다」, -delete 4번:
// 「초안을 삭제했습니다」). The move is a whole-document move, so the words wait in sessionStorage like the draft note above and
// the screen the person arrives on takes them once. The note holds only what the server confirmed.

export const arrivalToastKey = "smartflow:arrival-toast";
export const arrivalToastTtlMs = 60 * 1000;
export const rewriteToastMessage = "같은 품목으로 새 초안을 만들었습니다";
// 1.0 기능 4: 그사이 사용 안 함이 된 거래처는 새 초안에 붙지 않는다.
export const rewriteWithoutCustomerToastMessage = "같은 품목으로 새 초안을 만들었습니다. 거래처는 사용 안 함이라 붙이지 않았습니다";
// 2.0 I-1: the number was taken by another order since the cancel, and the person chose to write the draft without it.
export const rewriteWithoutExternalNoToastMessage = "같은 품목으로 새 초안을 만들었습니다. 원본 주문번호는 다른 주문이 쓰고 있어 붙이지 않았습니다";
export const rewriteWithoutCustomerAndExternalNoToastMessage =
  "같은 품목으로 새 초안을 만들었습니다. 거래처는 사용 안 함이고 원본 주문번호는 다른 주문이 쓰고 있어 붙이지 않았습니다";
export const deleteToastMessage = "초안을 삭제했습니다";

export type ArrivalToast = { userId: string; orgId: string; message: string; savedAt: number };

export function saveArrivalToast(storage: ReturnStorage, toast: ArrivalToast): boolean {
  try {
    storage.setItem(arrivalToastKey, JSON.stringify(toast));
    return true;
  } catch {
    return false;
  }
}

// Reads the note and removes it in the same call, whether or not it fits: a note is for one arrival. Another person's or
// organization's note, an expired one and anything unreadable give null.
export function takeArrivalToast(storage: ReturnStorage, who: { userId: string; orgId: string; now: number }): string | null {
  let raw: string | null;
  try {
    raw = storage.getItem(arrivalToastKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try { storage.removeItem(arrivalToastKey); } catch { /* nothing to do */ }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  if (typeof note.userId !== "string" || typeof note.orgId !== "string" || typeof note.message !== "string" ||
      note.message === "" || typeof note.savedAt !== "number") {
    return null;
  }
  if (note.userId !== who.userId || note.orgId !== who.orgId) return null;
  if (who.now - note.savedAt > arrivalToastTtlMs || note.savedAt > who.now + 60_000) return null;
  return note.message;
}
