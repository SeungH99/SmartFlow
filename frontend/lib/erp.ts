// What the screens may trust from the ERP API, and how a write's response is classified.
//
// Every parse function takes the already-decoded JSON and returns the typed value, or null when
// the shape is not the documented one ("the shape is unknown"). A screen draws only a non-null
// result, so a number the server did not send never reaches the page (SB-09-2, SB-09-4). Rows
// are all-or-nothing: one bad row makes the whole page null instead of showing the good rows
// next to a silent gap.
//
// The module is imported by node --test directly, so it uses only erasable TypeScript syntax
// (no enum, namespace or parameter properties) and relative imports with the .ts extension.

import type { ApiResult, Problem } from "./api.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

// A stock quantity, a count or a version: never negative.
function isCount(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

// The API writes every time as a UTC ISO 8601 string.
function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));
}

// ---------------------------------------------------------------------------------------------
// Response shapes

export type Product = { id: string; sku: string; name: string };

// One row of the product screen's list (ERP-S10, 1.0 기능 2). `hasHistory`: a receipt, an order line or a stock movement exists,
// so the SKU is locked and the product cannot be deleted. `createdAt` is the registration time (shown as a date).
// `defaultPrice` (1.0 기능 7): the product's default selling price in won, null when it has none. `defaultCost`: the default purchase
// price in won (a receipt without a purchase price takes it), null when it has none.
export type ProductRow = Product & {
  isActive: boolean;
  hasHistory: boolean;
  createdAt: string;
  defaultPrice: number | null;
  defaultCost: number | null;
  // 2.0 기능 3: the safety stock in units. 0 means no alert (사용 안 함). A body from before the field existed reads as 0.
  safetyStock: number;
};

// 1.0 기능 4: a customer as an order carries it (id, name and whether it is still in use: an order keeps a customer that was switched off later).
export type CustomerRef = { id: string; name: string; isActive: boolean };

// One row of the customer screen's list (ERP-S11). contactName and contactMemo are empty strings when nothing was written.
export type CustomerRow = {
  id: string;
  name: string;
  contactName: string;
  contactMemo: string;
  isActive: boolean;
  createdAt: string;
};

// 2.0 I-6: a supplier as a purchase order carries it (id, name and whether it is still in use: an order keeps a supplier that was switched off later).
export type SupplierRef = { id: string; name: string; isActive: boolean };

// One row of the supplier screen's list (ERP-S14). The same shape as a customer row.
export type SupplierRow = {
  id: string;
  name: string;
  contactName: string;
  contactMemo: string;
  isActive: boolean;
  createdAt: string;
};

// 2.0 I-6 purchase orders (ERP-S15, S16). PARTIALLY_RECEIVED and RECEIVED come from receipts linked to an order (I-7). PENDING_APPROVAL (waiting for an admin) and REJECTED (the admin
// turned it down, final) come from the approval flow (I-8).
export type PurchaseOrderStatus = "DRAFT" | "PENDING_APPROVAL" | "REJECTED" | "ORDERED" | "PARTIALLY_RECEIVED" | "RECEIVED" | "CLOSED" | "CANCELLED";

export type PurchaseOrderSummary = {
  id: string;
  poNo: string;
  status: PurchaseOrderStatus;
  supplier: SupplierRef;
  // The server's sum of quantity x unit cost, in won.
  totalAmount: number;
  // The progress "n/m 품목": how many lines have been received in full / how many lines the order has. Both are the server's numbers.
  lineCount: number;
  receivedLineCount: number;
  updatedAt: string;
};

export type PurchaseOrderLine = {
  id: string;
  product: Product;
  quantity: number;
  unitCost: number;
  lineAmount: number;
  receivedQuantity: number;
  remainingQuantity: number;
};

// 2.0 I-7: RECEIVED is a receipt linked to the order (the event carries it in `receipt`).
// 2.0 I-8: SUBMITTED is the approval request (only an order that needed approval has it), APPROVED confirms the order (no ORDERED line then), REJECTED carries the reason in `note`.
export type PurchaseOrderEventKind = "CREATED" | "SUBMITTED" | "APPROVED" | "REJECTED" | "ORDERED" | "RECEIVED" | "CANCELLED" | "CLOSED";
export type PurchaseOrderEvent = {
  kind: PurchaseOrderEventKind;
  at: string;
  by: { userId: string; displayName: string } | null;
  note: string | null;
  // APPROVED only: the server's "approved by the person who asked" (본인 승인), never worked out on the screen.
  selfApproved?: boolean;
  receipt?: { id: string; receiptNo: string; sku: string; quantity: number };
};

// A receipt linked to a line of the order (the 연결된 입고 list, latest first). `unitCostDifference` is the receipt's unit cost minus the order's (the server's number,
// information only, 1-E).
export type PurchaseOrderReceipt = {
  id: string;
  receiptNo: string;
  receivedAt: string;
  receivedBy: { userId: string; displayName: string } | null;
  product: Product;
  quantity: number;
  unitCost: number;
  unitCostDifference: number;
};

export type PurchaseOrderDetail = {
  id: string;
  poNo: string;
  status: PurchaseOrderStatus;
  version: number;
  supplier: SupplierRef;
  note: string | null;
  lines: PurchaseOrderLine[];
  totalAmount: number;
  createdAt: string;
  createdBy: { userId: string; displayName: string } | null;
  updatedAt: string;
  orderedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: { userId: string; displayName: string } | null;
  cancelNote: string | null;
  closedAt: string | null;
  closedBy: { userId: string; displayName: string } | null;
  closeNote: string | null;
  // 2.0 I-8. requiresApproval: a draft carries the server's preview from the organization's current threshold (it labels [승인 요청] or [발주 확정]; submit decides again), every
  // other state the decision stored at the request. approvalThreshold: the same (the organization's current one for a draft, the one at the request after that; null: no threshold).
  requiresApproval: boolean | null;
  approvalThreshold: number | null;
  submittedAt: string | null;
  submittedBy: { userId: string; displayName: string } | null;
  approvedAt: string | null;
  approvedBy: { userId: string; displayName: string } | null;
  // The server's "the person who asked also approved" (본인 승인).
  selfApproved: boolean;
  rejectedAt: string | null;
  rejectedBy: { userId: string; displayName: string } | null;
  rejectNote: string | null;
  // The linked receipts, the latest first (the server's order).
  receipts: PurchaseOrderReceipt[];
  // The history, the earliest first (the screen shows the latest first).
  history: PurchaseOrderEvent[];
};

// One row of the member screen's list (ERP-S12, 1.0 기능 5). userId is the server's user id as a string. `name` is the person's
// name (the username when the server has no name). `role` is the person's role in THIS organization. `isSelf`: the signed-in user.
export type MemberRole = "ADMIN" | "SALES" | "WAREHOUSE";
export type MemberRow = {
  userId: string;
  username: string;
  name: string;
  role: MemberRole;
  department: string;
  isActive: boolean;
  isSelf: boolean;
  // A public demo account (everyone shares it): the server refuses to change it, so the screen shows a sentence instead of buttons.
  isProtected: boolean;
};

// The body of a member add and of a password reset: the row and the temporary password, which the server sends exactly once.
// `temporaryPassword` is null on a replay (a retry after a lost answer): the server does not keep the password and cannot give it again.
export type MemberSecret = { member: MemberRow; temporaryPassword: string | null };

export type StockBalance = {
  product: Product;
  onHand: number;
  reserved: number;
  available: number;
  updatedAt: string;
  // false: the product is switched off. Only a read that asks for include_inactive can return such a row (the order page's
  // reference read). A body without the field is an active product.
  isActive: boolean;
  // 1.0 기능 7: the default selling price in won (null: none). The SKU picker of an order fills a new line's unit price with it.
  defaultPrice: number | null;
  // The default purchase price in won (null: none). The receipt form fills the purchase price field with it.
  defaultCost: number | null;
  // 2.0 기능 3: the product's safety stock (0: no alert) and whether the SERVER found 판매 가능 below it. The screen does not work the
  // flag out from its own numbers (설계: 값은 서버가 계산한다); only a row patched with the server's confirmed numbers follows them
  // (inventory.ts lowStockAfter) until the re-read. A body from before the field existed reads as 0 and false.
  safetyStock: number;
  isLowStock: boolean;
};

// 2.0 I-5: RETURN is a return of shipped goods to the on-hand quantity (on-hand up, reserved unchanged).
export type MovementType = "RECEIPT" | "RESERVE" | "SHIP" | "RELEASE" | "ADJUST" | "RETURN";

// 2.0 I-5: the four reasons of a return (the server's values; returns.ts has the words). OTHER needs a memo.
export type ReturnReason = "CHANGE_OF_MIND" | "DEFECT_DAMAGE" | "WRONG_DELIVERY" | "OTHER";

// 1.0 기능 3: the four reasons of a stock adjustment (the server's values; inventory.ts has the words).
export type AdjustReason = "OPENING_STOCK" | "COUNT_DIFF" | "DAMAGE_LOSS" | "OTHER";

export type MovementSource =
  | { type: "RECEIPT"; receiptId: string; receiptNo: string }
  // 2.0 I-5: the source of a RETURN movement also names the return (returnId, returnNo); the other movement types have neither.
  | { type: "SALES_ORDER"; orderId: string; orderLineId: string; orderNo: string; returnId?: string; returnNo?: string }
  // An adjustment has no document: its reason and memo stand in for it. `note` is null when the person left the memo empty.
  | { type: "ADJUST"; reason: AdjustReason; note: string | null };

export type StockMovement = {
  id: string;
  product: Product;
  type: MovementType;
  onHandDelta: number;
  reservedDelta: number;
  actor: { userId: string; displayName: string };
  occurredAt: string;
  source: MovementSource;
};

export type Receipt = {
  id: string;
  // null: a receipt stored before receipt numbers existed, replayed by an idempotent retry. The screen shows no number.
  receiptNo: string | null;
  product: Product;
  quantity: number;
  // 1.0 기능 7: the purchase price per unit and the amount the server worked out (quantity x unit cost), in won. null for a body
  // stored before they existed (an idempotent replay).
  unitCost: number | null;
  amount: number | null;
  balance: { onHand: number; reserved: number; available: number };
  movementId: string;
  createdAt: string;
  // 2.0 I-7: present only on a receipt linked to a purchase order line: the order after this receipt and the line's numbers (all the server's).
  purchaseOrder?: {
    id: string;
    poNo: string;
    status: PurchaseOrderStatus;
    version: number;
    line: { id: string; quantity: number; receivedQuantity: number; remainingQuantity: number };
  };
};

// 2.0 I-4: PARTIALLY_SHIPPED (일부 출고, some of it shipped and the rest still reserved) and CLOSED (종결, the rest of the reservation was released).
export type OrderStatus = "DRAFT" | "CONFIRMED" | "PARTIALLY_SHIPPED" | "SHIPPED" | "CLOSED" | "CANCELLED";

export type OrderSummary = {
  id: string;
  orderNo: string;
  status: OrderStatus;
  updatedAt: string;
  // null: the order has no customer (the customer is optional).
  customer: CustomerRef | null;
  // 2.0 I-1: the number the order has in the shop or the customer's system (null: none). Typed text, kept as it was typed.
  externalOrderNo: string | null;
  lineCount: number;
  firstProductName: string | null;
  totalQuantity: number;
};

// 1.0 기능 7: `unitPrice` is the saved selling price per unit in won (null: not entered yet) and `lineAmount` is the amount the server worked out
// (quantity x unit price; null without a price). The screen never works out a saved amount itself.
// 2.0 I-4: `shippedQuantity` is what has gone out so far (0 to quantity); what is left to ship is quantity - shippedQuantity. A body stored before the field existed
// (an idempotent replay) has none: that is 0 for a line that was not shipped and the whole quantity for a SHIPPED order, which the parser works out from the status.
export type OrderLine = {
  id: string;
  product: Product;
  quantity: number;
  shippedQuantity: number;
  // 2.0 I-5: what has been returned so far (0 to shippedQuantity); what can still be returned is shippedQuantity - returnedQuantity. A body from before the field existed has none: 0.
  returnedQuantity: number;
  unitPrice: number | null;
  lineAmount: number | null;
};

// 2.0 I-3: one shipment of an order (출고 건): its number, when, by whom, and what went out of which line.
export type Shipment = {
  id: string;
  shipmentNo: string;
  shippedAt: string;
  shippedBy: { userId: string; displayName: string } | null;
  lines: { lineId: string; product: Product; quantity: number }[];
};

// 2.0 I-5: one return of an order (반품 건): its number, when, by whom, why, and what came back from which line.
export type OrderReturn = {
  id: string;
  returnNo: string;
  createdAt: string;
  reason: ReturnReason;
  // null: the person left the memo empty (only OTHER needs one).
  note: string | null;
  createdBy: { userId: string; displayName: string } | null;
  lines: { lineId: string; product: Product; quantity: number }[];
};

export type OrderDetail = {
  id: string;
  orderNo: string;
  status: OrderStatus;
  version: number;
  customer: CustomerRef | null;
  // 2.0 I-1: the original order number. Only a draft can change it; a cancelled order keeps it. null: none.
  externalOrderNo: string | null;
  lines: OrderLine[];
  // 1.0 기능 7: the server's sum of the amounts of the lines that have a price (null when no line has one).
  orderTotal: number | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  // The last (completing) shipment's time: only a SHIPPED order has it (null while PARTIALLY_SHIPPED; the first shipment's time is in `shipments`).
  shippedAt: string | null;
  // 1.0 확정 취소: only a CANCELLED order has them. `cancelNote` is null when the person left the memo empty.
  cancelledAt: string | null;
  cancelledBy: { userId: string; displayName: string } | null;
  cancelNote: string | null;
  // 2.0 I-4 잔량 취소: only a CLOSED order has them. `closeNote` is null when the person left the memo empty.
  closedAt: string | null;
  closedBy: { userId: string; displayName: string } | null;
  closeNote: string | null;
  // 2.0 I-3: the shipments, the earliest first (empty for an order that was never shipped, or a body from before they were read).
  shipments: Shipment[];
  // 2.0 I-5: the returns, the earliest first (empty for an order that was never returned, or a body from before they were read).
  returns: OrderReturn[];
  movementsUrl: string;
};

export type Page<T> = {
  count: number;
  // The keyset cursors the server gave (Decisions 143): null at that end of the list. They are opaque and go back
  // as `cursor` exactly as received.
  nextCursor: string | null;
  previousCursor: string | null;
  results: T[];
};

const orderStatuses: readonly string[] = ["DRAFT", "CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"];
const purchaseOrderStatuses: readonly string[] = ["DRAFT", "PENDING_APPROVAL", "REJECTED", "ORDERED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED", "CANCELLED"];
const purchaseOrderEventKinds: readonly string[] = ["CREATED", "SUBMITTED", "APPROVED", "REJECTED", "ORDERED", "RECEIVED", "CANCELLED", "CLOSED"];
const movementTypes: readonly string[] = ["RECEIPT", "RESERVE", "SHIP", "RELEASE", "ADJUST", "RETURN"];
export const returnReasons: readonly ReturnReason[] = ["CHANGE_OF_MIND", "DEFECT_DAMAGE", "WRONG_DELIVERY", "OTHER"];

export function isReturnReason(value: unknown): value is ReturnReason {
  return typeof value === "string" && (returnReasons as readonly string[]).includes(value);
}
export const adjustReasons: readonly AdjustReason[] = ["OPENING_STOCK", "COUNT_DIFF", "DAMAGE_LOSS", "OTHER"];

export function isAdjustReason(value: unknown): value is AdjustReason {
  return typeof value === "string" && (adjustReasons as readonly string[]).includes(value);
}

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === "string" && orderStatuses.includes(value);
}

export function isPurchaseOrderStatus(value: unknown): value is PurchaseOrderStatus {
  return typeof value === "string" && purchaseOrderStatuses.includes(value);
}

export function parseProduct(data: unknown): Product | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.sku) || typeof data.name !== "string") return null;
  return { id: data.id, sku: data.sku, name: data.name };
}

// An amount in won: a whole number, never negative. Absent or null is "none" (a body from before the field existed); anything else
// that is not an amount makes the whole body unreadable: undefined.
function nullableMoney(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  return isCount(value) ? value : undefined;
}

// The safety stock: a whole number, never negative. Absent is 0 (a body from before the field existed); anything else that is not a
// count makes the whole body unreadable: undefined.
function safetyStockOf(value: unknown): number | undefined {
  if (value === null || value === undefined) return 0;
  return isCount(value) ? value : undefined;
}

export function parseProductRow(data: unknown): ProductRow | null {
  const product = parseProduct(data);
  if (!product || !isRecord(data) || typeof data.is_active !== "boolean" || typeof data.has_history !== "boolean" ||
      !isTimestamp(data.created_at)) {
    return null;
  }
  const defaultPrice = nullableMoney(data.default_price);
  const defaultCost = nullableMoney(data.default_cost);
  const safetyStock = safetyStockOf(data.safety_stock);
  if (defaultPrice === undefined || defaultCost === undefined || safetyStock === undefined) return null;
  return { ...product, isActive: data.is_active, hasHistory: data.has_history, createdAt: data.created_at, defaultPrice, defaultCost, safetyStock };
}

export function parseCustomerRef(data: unknown): CustomerRef | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.name) || typeof data.is_active !== "boolean") return null;
  return { id: data.id, name: data.name, isActive: data.is_active };
}

// The order's customer: null or absent is "no customer" (a body stored before customers existed has no field). Anything else
// that is not a customer makes the whole order unreadable: undefined.
function parseOrderCustomer(value: unknown): CustomerRef | null | undefined {
  if (value === null || value === undefined) return null;
  return parseCustomerRef(value) ?? undefined;
}

// The original order number: null or absent is "none" (a body stored before the field existed has no key). A text is kept as it is; anything
// else makes the whole order unreadable: undefined.
function parseExternalOrderNo(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function parseCustomerRow(data: unknown): CustomerRow | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.name) || typeof data.contact_name !== "string" ||
      typeof data.contact_memo !== "string" || typeof data.is_active !== "boolean" || !isTimestamp(data.created_at)) {
    return null;
  }
  return {
    id: data.id,
    name: data.name,
    contactName: data.contact_name,
    contactMemo: data.contact_memo,
    isActive: data.is_active,
    createdAt: data.created_at,
  };
}

export function parseSupplierRef(data: unknown): SupplierRef | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.name) || typeof data.is_active !== "boolean") return null;
  return { id: data.id, name: data.name, isActive: data.is_active };
}

export function parseSupplierRow(data: unknown): SupplierRow | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.name) || typeof data.contact_name !== "string" ||
      typeof data.contact_memo !== "string" || typeof data.is_active !== "boolean" || !isTimestamp(data.created_at)) {
    return null;
  }
  return {
    id: data.id,
    name: data.name,
    contactName: data.contact_name,
    contactMemo: data.contact_memo,
    isActive: data.is_active,
    createdAt: data.created_at,
  };
}

export function parsePurchaseOrderSummary(data: unknown): PurchaseOrderSummary | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.po_no) || !isPurchaseOrderStatus(data.status) || !isCount(data.total_amount) ||
      !isCount(data.line_count) || !isCount(data.received_line_count) || data.received_line_count > data.line_count || !isTimestamp(data.updated_at)) {
    return null;
  }
  const supplier = parseSupplierRef(data.supplier);
  if (!supplier) return null;
  return {
    id: data.id,
    poNo: data.po_no,
    status: data.status,
    supplier,
    totalAmount: data.total_amount,
    lineCount: data.line_count,
    receivedLineCount: data.received_line_count,
    updatedAt: data.updated_at,
  };
}

function parsePurchaseOrderLine(data: unknown): PurchaseOrderLine | null {
  if (!isRecord(data) || !isText(data.id) || !isCount(data.quantity) || !isCount(data.unit_cost) || !isCount(data.line_amount) ||
      !isCount(data.received_quantity) || data.received_quantity > data.quantity || !isCount(data.remaining_quantity)) {
    return null;
  }
  const product = parseProduct(data.product);
  if (!product) return null;
  return {
    id: data.id,
    product,
    quantity: data.quantity,
    unitCost: data.unit_cost,
    lineAmount: data.line_amount,
    receivedQuantity: data.received_quantity,
    remainingQuantity: data.remaining_quantity,
  };
}

export function parsePurchaseOrderDetail(data: unknown): PurchaseOrderDetail | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.po_no) || !isPurchaseOrderStatus(data.status) || !isCount(data.version) ||
      !Array.isArray(data.lines) || !Array.isArray(data.history) || !isCount(data.total_amount) || !isTimestamp(data.created_at) ||
      !isTimestamp(data.updated_at) || (data.note !== null && typeof data.note !== "string") ||
      (data.cancel_note !== null && typeof data.cancel_note !== "string") || (data.close_note !== null && typeof data.close_note !== "string") ||
      (data.reject_note !== null && typeof data.reject_note !== "string") ||
      (data.requires_approval !== null && typeof data.requires_approval !== "boolean") || typeof data.self_approved !== "boolean" ||
      (data.approval_threshold !== null && !isCount(data.approval_threshold))) {
    return null;
  }
  const supplier = parseSupplierRef(data.supplier);
  const createdBy = parseActor(data.created_by);
  const cancelledBy = parseActor(data.cancelled_by);
  const closedBy = parseActor(data.closed_by);
  const submittedBy = parseActor(data.submitted_by);
  const approvedBy = parseActor(data.approved_by);
  const rejectedBy = parseActor(data.rejected_by);
  const orderedAt = nullableTimestamp(data.ordered_at);
  const cancelledAt = nullableTimestamp(data.cancelled_at);
  const closedAt = nullableTimestamp(data.closed_at);
  const submittedAt = nullableTimestamp(data.submitted_at);
  const approvedAt = nullableTimestamp(data.approved_at);
  const rejectedAt = nullableTimestamp(data.rejected_at);
  if (!supplier || createdBy === undefined || cancelledBy === undefined || closedBy === undefined || submittedBy === undefined || approvedBy === undefined ||
      rejectedBy === undefined || orderedAt === undefined || cancelledAt === undefined || closedAt === undefined || submittedAt === undefined ||
      approvedAt === undefined || rejectedAt === undefined) {
    return null;
  }
  const lines: PurchaseOrderLine[] = [];
  for (const row of data.lines) {
    const line = parsePurchaseOrderLine(row);
    if (!line) return null;
    lines.push(line);
  }
  const history: PurchaseOrderEvent[] = [];
  for (const row of data.history) {
    if (!isRecord(row) || typeof row.kind !== "string" || !purchaseOrderEventKinds.includes(row.kind) || !isTimestamp(row.at) ||
        (row.note !== null && typeof row.note !== "string")) {
      return null;
    }
    const by = parseActor(row.by);
    if (by === undefined) return null;
    let receipt: PurchaseOrderEvent["receipt"];
    if (row.kind === "RECEIVED") {
      const raw = row.receipt;
      if (!isRecord(raw) || !isText(raw.id) || !isText(raw.receipt_no) || !isText(raw.sku) || !isCount(raw.quantity)) return null;
      receipt = { id: raw.id, receiptNo: raw.receipt_no, sku: raw.sku, quantity: raw.quantity };
    }
    if (row.kind === "APPROVED" && typeof row.self_approved !== "boolean") return null;
    history.push({
      kind: row.kind as PurchaseOrderEventKind,
      at: row.at,
      by,
      note: row.note,
      ...(receipt ? { receipt } : {}),
      ...(row.kind === "APPROVED" ? { selfApproved: row.self_approved as boolean } : {}),
    });
  }
  // The linked receipts. Absent (a body from before I-7) is none; a row that cannot be read makes the body unreadable.
  const receipts: PurchaseOrderReceipt[] = [];
  for (const row of Array.isArray(data.receipts) ? data.receipts : []) {
    const product = isRecord(row) ? parseProduct(row.product) : null;
    const receivedBy = isRecord(row) ? parseActor(row.received_by) : undefined;
    if (!isRecord(row) || !product || receivedBy === undefined || !isText(row.id) || !isText(row.receipt_no) || !isTimestamp(row.received_at) ||
        !isCount(row.quantity) || !isCount(row.unit_cost) || !isInteger(row.unit_cost_difference)) {
      return null;
    }
    receipts.push({
      id: row.id,
      receiptNo: row.receipt_no,
      receivedAt: row.received_at,
      receivedBy,
      product,
      quantity: row.quantity,
      unitCost: row.unit_cost,
      unitCostDifference: row.unit_cost_difference,
    });
  }
  return {
    id: data.id,
    poNo: data.po_no,
    status: data.status,
    version: data.version,
    supplier,
    note: data.note,
    lines,
    totalAmount: data.total_amount,
    createdAt: data.created_at,
    createdBy,
    updatedAt: data.updated_at,
    orderedAt,
    cancelledAt,
    cancelledBy,
    cancelNote: data.cancel_note,
    closedAt,
    closedBy,
    closeNote: data.close_note,
    requiresApproval: data.requires_approval,
    approvalThreshold: data.approval_threshold,
    submittedAt,
    submittedBy,
    approvedAt,
    approvedBy,
    selfApproved: data.self_approved,
    rejectedAt,
    rejectedBy,
    rejectNote: data.reject_note,
    receipts,
    history,
  };
}

// 2.0 I-8: 조직의 발주 승인 기준 금액(GET/PATCH settings/purchase-approval/). null은 승인 없음이다.
export function parsePurchaseApprovalSetting(data: unknown): { threshold: number | null } | null {
  if (!isRecord(data)) return null;
  const value = data.purchase_approval_threshold;
  if (value === null) return { threshold: null };
  return isCount(value) ? { threshold: value } : null;
}

const memberRoles: readonly string[] = ["ADMIN", "SALES", "WAREHOUSE"];

export function parseMemberRow(data: unknown): MemberRow | null {
  if (!isRecord(data) || !isText(data.user_id) || !/^[0-9]+$/.test(data.user_id) || !isText(data.username) || !isText(data.name) ||
      typeof data.role !== "string" || !memberRoles.includes(data.role) || typeof data.department !== "string" ||
      typeof data.is_active !== "boolean" || typeof data.is_self !== "boolean" || typeof data.is_protected !== "boolean") {
    return null;
  }
  return {
    userId: data.user_id,
    username: data.username,
    name: data.name,
    role: data.role as MemberRole,
    department: data.department,
    isActive: data.is_active,
    isSelf: data.is_self,
    isProtected: data.is_protected,
  };
}

export function parseMemberSecret(data: unknown): MemberSecret | null {
  const member = parseMemberRow(data);
  if (!member || !isRecord(data)) return null;
  const password = data.temporary_password;
  if (password !== null && !isText(password)) return null;
  return { member, temporaryPassword: password };
}

// 2.0 I-9 엑셀 일괄 등록. 검증(?dry_run=1)의 200 본문과 적용의 201 본문.
export type ImportKind = "products" | "customers";
// One row error: the file row (the header is row 1), the column header ("" when the error is about the row), and the sentence.
export type ImportRowError = { row: number; column: string; message: string };
export type ImportPreview = { kind: ImportKind; rowCount: number; createCount: number; errorCount: number; errors: ImportRowError[] };
export type ImportResult = { kind: ImportKind; createdCount: number };

function isImportKind(value: unknown): value is ImportKind {
  return value === "products" || value === "customers";
}

function parseImportRowError(data: unknown): ImportRowError | null {
  if (!isRecord(data) || !isCount(data.row) || typeof data.column !== "string" || !isText(data.message)) return null;
  return { row: data.row, column: data.column, message: data.message };
}

export function parseImportPreview(data: unknown): ImportPreview | null {
  if (!isRecord(data) || !isImportKind(data.kind) || data.dry_run !== true) return null;
  if (!isCount(data.row_count) || !isCount(data.create_count) || !isCount(data.error_count) || !Array.isArray(data.errors)) return null;
  const errors: ImportRowError[] = [];
  for (const row of data.errors) {
    const parsed = parseImportRowError(row);
    if (!parsed) return null;
    errors.push(parsed);
  }
  return { kind: data.kind, rowCount: data.row_count, createCount: data.create_count, errorCount: data.error_count, errors };
}

export function parseImportResult(data: unknown): ImportResult | null {
  if (!isRecord(data) || !isImportKind(data.kind) || !isCount(data.created_count)) return null;
  return { kind: data.kind, createdCount: data.created_count };
}

// The list envelope shared by every list endpoint. parseRow decides what a row is.
export function parsePage<T>(data: unknown, parseRow: (row: unknown) => T | null): Page<T> | null {
  if (!isRecord(data) || !isCount(data.count) || !Array.isArray(data.results)) return null;
  if (data.next_cursor !== null && typeof data.next_cursor !== "string") return null;
  if (data.previous_cursor !== null && typeof data.previous_cursor !== "string") return null;
  const results: T[] = [];
  for (const row of data.results) {
    const parsed = parseRow(row);
    if (parsed === null) return null;
    results.push(parsed);
  }
  return { count: data.count, nextCursor: data.next_cursor, previousCursor: data.previous_cursor, results };
}

export function parseStockBalance(data: unknown): StockBalance | null {
  if (!isRecord(data)) return null;
  const product = parseProduct(data.product);
  if (!product || !isCount(data.on_hand) || !isCount(data.reserved) || !isCount(data.available) ||
      !isTimestamp(data.updated_at)) {
    return null;
  }
  const isActive = data.is_active ?? true;
  if (typeof isActive !== "boolean") return null;
  const defaultPrice = nullableMoney(data.default_price);
  const defaultCost = nullableMoney(data.default_cost);
  const safetyStock = safetyStockOf(data.safety_stock);
  const isLowStock = data.is_low_stock ?? false;
  if (defaultPrice === undefined || defaultCost === undefined || safetyStock === undefined || typeof isLowStock !== "boolean") return null;
  return {
    product,
    onHand: data.on_hand,
    reserved: data.reserved,
    available: data.available,
    updatedAt: data.updated_at,
    isActive,
    defaultPrice,
    defaultCost,
    safetyStock,
    isLowStock,
  };
}

function parseMovementSource(data: unknown): MovementSource | null {
  if (!isRecord(data)) return null;
  if (data.type === "RECEIPT") {
    if (!isText(data.receipt_id) || !isText(data.receipt_no)) return null;
    return { type: "RECEIPT", receiptId: data.receipt_id, receiptNo: data.receipt_no };
  }
  if (data.type === "SALES_ORDER") {
    if (!isText(data.order_id) || !isText(data.order_line_id) || !isText(data.order_no)) return null;
    if (data.return_no === undefined && data.return_id === undefined) {
      return { type: "SALES_ORDER", orderId: data.order_id, orderLineId: data.order_line_id, orderNo: data.order_no };
    }
    if (!isText(data.return_id) || !isText(data.return_no)) return null;
    return {
      type: "SALES_ORDER",
      orderId: data.order_id,
      orderLineId: data.order_line_id,
      orderNo: data.order_no,
      returnId: data.return_id,
      returnNo: data.return_no,
    };
  }
  if (data.type === "ADJUST") {
    const note = data.note ?? null;
    if (!isAdjustReason(data.reason) || (note !== null && typeof note !== "string")) return null;
    return { type: "ADJUST", reason: data.reason, note };
  }
  return null;
}

export function parseStockMovement(data: unknown): StockMovement | null {
  if (!isRecord(data) || !isText(data.id)) return null;
  const product = parseProduct(data.product);
  const source = parseMovementSource(data.source);
  const actor = data.actor;
  if (!product || !source || typeof data.type !== "string" || !movementTypes.includes(data.type) ||
      !isInteger(data.on_hand_delta) || !isInteger(data.reserved_delta) || !isTimestamp(data.occurred_at) ||
      !isRecord(actor) || !isText(actor.user_id) || typeof actor.display_name !== "string") {
    return null;
  }
  return {
    id: data.id,
    product,
    type: data.type as MovementType,
    onHandDelta: data.on_hand_delta,
    reservedDelta: data.reserved_delta,
    actor: { userId: actor.user_id, displayName: actor.display_name },
    occurredAt: data.occurred_at,
    source,
  };
}

// The 200 body of a stock adjustment: the balance the server holds after it and the movement it wrote.
export type StockAdjustment = {
  product: Product;
  reason: AdjustReason;
  note: string | null;
  // The signed change of the on-hand quantity (the ADJUST movement's on_hand_delta).
  delta: number;
  balance: { onHand: number; reserved: number; available: number };
  movementId: string;
  createdAt: string;
};

export function parseStockAdjustment(data: unknown): StockAdjustment | null {
  if (!isRecord(data) || !isText(data.movement_id)) return null;
  const product = parseProduct(data.product);
  const balance = data.balance;
  const note = data.note ?? null;
  if (!product || !isAdjustReason(data.reason) || (note !== null && typeof note !== "string") || !isInteger(data.delta) ||
      !isTimestamp(data.created_at) || !isRecord(balance) || !isCount(balance.on_hand) || !isCount(balance.reserved) ||
      !isCount(balance.available)) {
    return null;
  }
  return {
    product,
    reason: data.reason,
    note,
    delta: data.delta,
    balance: { onHand: balance.on_hand, reserved: balance.reserved, available: balance.available },
    movementId: data.movement_id,
    createdAt: data.created_at,
  };
}

export function parseReceipt(data: unknown): Receipt | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.movement_id)) return null;
  // receipt_no may be missing or null in a replay of a response stored before the migration. A present value must be text.
  const receiptNo = data.receipt_no ?? null;
  if (receiptNo !== null && !isText(receiptNo)) return null;
  const product = parseProduct(data.product);
  const balance = data.balance;
  const unitCost = nullableMoney(data.unit_cost);
  const amount = nullableMoney(data.amount);
  if (!product || !isCount(data.quantity) || !isTimestamp(data.created_at) || !isRecord(balance) ||
      !isCount(balance.on_hand) || !isCount(balance.reserved) || !isCount(balance.available) ||
      unitCost === undefined || amount === undefined) {
    return null;
  }
  // 2.0 I-7: the purchase order part exists only for a linked receipt. One that cannot be read is dropped (the receipt itself was saved).
  let purchaseOrder: Receipt["purchaseOrder"];
  const po = data.purchase_order;
  if (isRecord(po) && isRecord(po.line) && isText(po.id) && isText(po.po_no) && isPurchaseOrderStatus(po.status) && isCount(po.version) &&
      isText(po.line.id) && isCount(po.line.quantity) && isCount(po.line.received_quantity) && isCount(po.line.remaining_quantity)) {
    purchaseOrder = {
      id: po.id,
      poNo: po.po_no,
      status: po.status,
      version: po.version,
      line: {
        id: po.line.id,
        quantity: po.line.quantity,
        receivedQuantity: po.line.received_quantity,
        remainingQuantity: po.line.remaining_quantity,
      },
    };
  }
  return {
    id: data.id,
    receiptNo,
    product,
    quantity: data.quantity,
    unitCost,
    amount,
    balance: { onHand: balance.on_hand, reserved: balance.reserved, available: balance.available },
    movementId: data.movement_id,
    createdAt: data.created_at,
    ...(purchaseOrder ? { purchaseOrder } : {}),
  };
}

export function parseOrderSummary(data: unknown): OrderSummary | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.order_no) || !isOrderStatus(data.status) ||
      !isTimestamp(data.updated_at) || !isCount(data.line_count) || !isCount(data.total_quantity) ||
      (data.first_product_name !== null && typeof data.first_product_name !== "string")) {
    return null;
  }
  const customer = parseOrderCustomer(data.customer);
  const externalOrderNo = parseExternalOrderNo(data.external_order_no);
  if (customer === undefined || externalOrderNo === undefined) return null;
  return {
    id: data.id,
    orderNo: data.order_no,
    status: data.status,
    updatedAt: data.updated_at,
    customer,
    externalOrderNo,
    lineCount: data.line_count,
    firstProductName: data.first_product_name,
    totalQuantity: data.total_quantity,
  };
}

function parseOrderLine(data: unknown, shippedWhole: boolean): OrderLine | null {
  if (!isRecord(data) || !isText(data.id) || !isCount(data.quantity)) return null;
  const product = parseProduct(data.product);
  const unitPrice = nullableMoney(data.unit_price);
  const lineAmount = nullableMoney(data.line_amount);
  if (!product || unitPrice === undefined || lineAmount === undefined) return null;
  // Absent: a body stored before the field existed. Such a body is a whole shipment or nothing shipped.
  const shippedQuantity = data.shipped_quantity === undefined ? (shippedWhole ? data.quantity : 0) : data.shipped_quantity;
  if (!isCount(shippedQuantity) || shippedQuantity > data.quantity) return null;
  // Absent: a body stored before the field existed (nothing was returned then).
  const returnedQuantity = data.returned_quantity === undefined ? 0 : data.returned_quantity;
  if (!isCount(returnedQuantity) || returnedQuantity > shippedQuantity) return null;
  return { id: data.id, product, quantity: data.quantity, shippedQuantity, returnedQuantity, unitPrice, lineAmount };
}

function parseActor(value: unknown): { userId: string; displayName: string } | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isRecord(value) || !isText(value.user_id) || typeof value.display_name !== "string") return undefined;
  return { userId: value.user_id, displayName: value.display_name };
}

// The shipments of the order detail. Absent (a body from before the field existed) is none; a shipment that cannot be read makes the body unreadable.
function parseShipments(value: unknown): Shipment[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const shipments: Shipment[] = [];
  for (const row of value) {
    if (!isRecord(row) || !isText(row.id) || !isText(row.shipment_no) || !isTimestamp(row.shipped_at) || !Array.isArray(row.lines)) return undefined;
    const shippedBy = parseActor(row.shipped_by);
    if (shippedBy === undefined) return undefined;
    const lines: Shipment["lines"] = [];
    for (const item of row.lines) {
      const product = isRecord(item) ? parseProduct(item.product) : null;
      if (!isRecord(item) || !isText(item.line_id) || !product || !isCount(item.quantity)) return undefined;
      lines.push({ lineId: item.line_id, product, quantity: item.quantity });
    }
    shipments.push({ id: row.id, shipmentNo: row.shipment_no, shippedAt: row.shipped_at, shippedBy, lines });
  }
  return shipments;
}

// The returns of the order detail (2.0 I-5). Absent (a body from before the field existed) is none; a return that cannot be read makes the body unreadable.
function parseReturns(value: unknown): OrderReturn[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const returns: OrderReturn[] = [];
  for (const row of value) {
    if (!isRecord(row) || !isText(row.id) || !isText(row.return_no) || !isTimestamp(row.created_at) || !isReturnReason(row.reason) ||
        !Array.isArray(row.lines) || (row.note !== null && typeof row.note !== "string")) {
      return undefined;
    }
    const createdBy = parseActor(row.created_by);
    if (createdBy === undefined) return undefined;
    const lines: OrderReturn["lines"] = [];
    for (const item of row.lines) {
      const product = isRecord(item) ? parseProduct(item.product) : null;
      if (!isRecord(item) || !isText(item.line_id) || !product || !isCount(item.quantity)) return undefined;
      lines.push({ lineId: item.line_id, product, quantity: item.quantity });
    }
    returns.push({ id: row.id, returnNo: row.return_no, createdAt: row.created_at, reason: row.reason, note: row.note, createdBy, lines });
  }
  return returns;
}

function nullableTimestamp(value: unknown): string | null | undefined {
  if (value === null) return null;
  return isTimestamp(value) ? value : undefined;
}

export function parseOrderDetail(data: unknown): OrderDetail | null {
  if (!isRecord(data) || !isText(data.id) || !isText(data.order_no) || !isOrderStatus(data.status) ||
      !isCount(data.version) || !Array.isArray(data.lines) || !isTimestamp(data.created_at) ||
      !isTimestamp(data.updated_at) || !isText(data.movements_url)) {
    return null;
  }
  const confirmedAt = nullableTimestamp(data.confirmed_at);
  const shippedAt = nullableTimestamp(data.shipped_at);
  if (confirmedAt === undefined || shippedAt === undefined) return null;
  // The cancel fields are absent from a body stored before they existed (an idempotent replay): absent is the same as null.
  const cancelledAt = nullableTimestamp(data.cancelled_at ?? null);
  const cancelledBy = parseActor(data.cancelled_by);
  const cancelNote = data.cancel_note ?? null;
  // The close fields (2.0 I-4) are absent from a body stored before they existed: absent is the same as null.
  const closedAt = nullableTimestamp(data.closed_at ?? null);
  const closedBy = parseActor(data.closed_by);
  const closeNote = data.close_note ?? null;
  const shipments = parseShipments(data.shipments);
  const returns = parseReturns(data.returns);
  const customer = parseOrderCustomer(data.customer);
  const externalOrderNo = parseExternalOrderNo(data.external_order_no);
  const orderTotal = nullableMoney(data.order_total);
  if (customer === undefined || externalOrderNo === undefined || orderTotal === undefined) return null;
  if (cancelledAt === undefined || cancelledBy === undefined || (cancelNote !== null && typeof cancelNote !== "string")) return null;
  if (closedAt === undefined || closedBy === undefined || (closeNote !== null && typeof closeNote !== "string") || shipments === undefined || returns === undefined) return null;
  const lines: OrderLine[] = [];
  for (const row of data.lines) {
    const line = parseOrderLine(row, data.status === "SHIPPED");
    if (!line) return null;
    lines.push(line);
  }
  return {
    id: data.id,
    orderNo: data.order_no,
    status: data.status,
    version: data.version,
    customer,
    externalOrderNo,
    lines,
    orderTotal,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    confirmedAt,
    shippedAt,
    cancelledAt,
    cancelledBy,
    cancelNote,
    closedAt,
    closedBy,
    closeNote,
    shipments,
    returns,
    movementsUrl: data.movements_url,
  };
}

// The 200 body of POST orders/ship-batch/: the orders that were shipped, with their new versions.
export function parseShipBatch(data: unknown): { id: string; version: number }[] | null {
  if (!isRecord(data) || !Array.isArray(data.orders)) return null;
  const orders: { id: string; version: number }[] = [];
  for (const row of data.orders) {
    if (!isRecord(row) || !isText(row.id) || !isCount(row.version)) return null;
    orders.push({ id: row.id, version: row.version });
  }
  return orders;
}

// The SKU picker modal (Decisions 147, 148) reads GET stock-balances/ with `q`, `stock_state` and page_size=8. That response
// also carries `as_of`: the server time the page was read, i.e. the moment its numbers (`available`) are true. The order
// modal shows `available` as "판매 가능 (참고)" next to this time; the receipt modal shows only available/out from it.
export type SkuPickerPage = Page<StockBalance> & { asOf: string };

export function parseSkuPickerPage(data: unknown): SkuPickerPage | null {
  const page = parseStockBalancePage(data);
  if (page === null || !isRecord(data) || !isTimestamp(data.as_of)) return null;
  return { ...page, asOf: data.as_of };
}

export const parseProductPage = (data: unknown) => parsePage(data, parseProductRow);
export const parseCustomerPage = (data: unknown) => parsePage(data, parseCustomerRow);
export const parseSupplierPage = (data: unknown) => parsePage(data, parseSupplierRow);
export const parsePurchaseOrderPage = (data: unknown) => parsePage(data, parsePurchaseOrderSummary);
export const parseMemberPage = (data: unknown) => parsePage(data, parseMemberRow);
export const parseStockBalancePage = (data: unknown) => parsePage(data, parseStockBalance);
export const parseStockMovementPage = (data: unknown) => parsePage(data, parseStockMovement);
export const parseOrderPage = (data: unknown) => parsePage(data, parseOrderSummary);

// ---------------------------------------------------------------------------------------------
// Write actions

export type WriteActionName =
  | "receipt" | "draft-create" | "draft-update" | "draft-delete" | "confirm" | "cancel" | "ship" | "ship-batch" | "close-remaining" | "return" | "rewrite"
  | "product-create" | "product-update" | "product-delete" | "stock-adjust" | "customer-create" | "customer-update"
  | "supplier-create" | "supplier-update" | "po-create" | "po-update" | "po-delete" | "po-submit" | "po-approve" | "po-reject" | "po-withdraw" | "po-threshold" | "po-cancel" | "po-close"
  | "member-create" | "member-update" | "member-reset-password"
  | "product-import" | "customer-import";

// Where [원래 요청 결과 보기] leads after a confirmed-original key conflict found while rechecking
// (D16): the stock screen, the order list, or the order's own detail.
export type ConflictDestination =
  | "stock" | "orders" | "order-detail" | "products" | "customers" | "members" | "suppliers" | "purchase-orders" | "purchase-order-detail";

export type WriteAction = {
  // The word in the alert titles: "{label} 요청을 보내지 못했습니다" and so on (DESIGN write table).
  label: string;
  method: "POST" | "PATCH" | "DELETE";
  // The path below /api/v1/organizations/{orgId}/ and the key part that says what is written.
  // Creations use "collection". The others use the order id.
  path: (target: string) => string;
  // "read-order": look the order up first and decide from its status (confirm and ship, D18).
  // "resend": send the stored key and body once more (the rest; an order edit is never decided
  // by reading, D18).
  recheck: "read-order" | "resend";
  // For read-order: the statuses that mean the write took effect.
  doneStatuses?: readonly OrderStatus[];
  // A request that is lost without a result leaves a bodyless mark for 7 days (D11).
  leaveMarker: boolean;
  conflictDestination: ConflictDestination;
};

export const writeActions: Record<WriteActionName, WriteAction> = {
  receipt: {
    label: "입고", method: "POST", path: () => "receipts/", recheck: "resend",
    leaveMarker: true, conflictDestination: "stock",
  },
  "draft-create": {
    label: "초안 저장", method: "POST", path: () => "orders/", recheck: "resend",
    leaveMarker: true, conflictDestination: "orders",
  },
  "draft-update": {
    label: "초안 저장", method: "PATCH", path: (target) => `orders/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "order-detail",
  },
  // 1.0 기능 1. 초안 삭제는 지운 뒤의 재시도가 저장된 200을 재생하므로(서버가 키로 먼저 찾는다) 결과 확인은 같은 키로 다시 보낸다.
  "draft-delete": {
    label: "초안 삭제", method: "DELETE", path: (target) => `orders/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "orders",
  },
  confirm: {
    label: "주문 확정", method: "POST", path: (target) => `orders/${encodeURIComponent(target)}/confirm/`,
    // A cancelled order was confirmed first (only a CONFIRMED order is cancelled), so the confirm took effect. So did a shipped, a partly shipped and a closed one (2.0 I-4).
    recheck: "read-order", doneStatuses: ["CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"], leaveMarker: false, conflictDestination: "order-detail",
  },
  cancel: {
    label: "확정 취소", method: "POST", path: (target) => `orders/${encodeURIComponent(target)}/cancel/`,
    recheck: "read-order", doneStatuses: ["CANCELLED"], leaveMarker: false, conflictDestination: "order-detail",
  },
  // [다시 작성]: 취소된 주문의 품목으로 새 초안을 만든다. 서버에는 따로 엔드포인트가 없고 초안 만들기(POST orders/)를 쓴다.
  // 새 주문이 아직 없으니 결과 확인은 같은 키로 다시 보낸다(같은 본문, 같은 키는 같은 새 초안을 돌려준다). 취소된 주문의 상세에서
  // 보내므로 대상은 취소된 주문의 id이고, 초안 만들기 화면(draft-create)의 보류 요청과 겹치지 않는다.
  rewrite: {
    label: "다시 작성", method: "POST", path: () => "orders/", recheck: "resend",
    leaveMarker: false, conflictDestination: "order-detail",
  },
  // 1.0 기능 2: 상품 등록, 수정(이름, SKU, 사용 여부), 삭제. 결과 확인은 같은 키로 다시 보낸다(서버가 키로 먼저 찾아 같은 응답을 준다).
  // 등록은 대상이 없어 "collection", 수정과 삭제는 상품 id가 대상이다. 잃어버린 요청의 표시는 남기지 않는다(대화상자를 다시 열면 된다).
  "product-create": {
    label: "상품 등록", method: "POST", path: () => "products/", recheck: "resend",
    leaveMarker: false, conflictDestination: "products",
  },
  "product-update": {
    label: "상품 수정", method: "PATCH", path: (target) => `products/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "products",
  },
  "product-delete": {
    label: "상품 삭제", method: "DELETE", path: (target) => `products/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "products",
  },
  // 1.0 기능 4: 거래처 등록과 수정(이름, 담당자, 연락처 메모, 사용 여부). 삭제는 없다. 결과 확인은 같은 키로 다시 보낸다.
  "customer-create": {
    label: "거래처 등록", method: "POST", path: () => "customers/", recheck: "resend",
    leaveMarker: false, conflictDestination: "customers",
  },
  "customer-update": {
    label: "거래처 수정", method: "PATCH", path: (target) => `customers/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "customers",
  },
  // 2.0 I-9: 엑셀·CSV 일괄 등록(ERP-S18). 본문이 JSON이 아니라 multipart 파일이라 use-write의 저장 요청을 쓰지 않고 대화상자가 같은 키와 같은 파일을 메모리에 쥐고
  // classifyWrite의 같은 표로 결과를 가른다(저장되는 409 IMPORT_CONFLICT의 재생도 이 표가 settled로 본다). 결과 확인은 같은 키로 같은 파일을 다시 보낸다.
  "product-import": {
    label: "일괄 등록", method: "POST", path: () => "products/import/", recheck: "resend",
    leaveMarker: false, conflictDestination: "products",
  },
  "customer-import": {
    label: "일괄 등록", method: "POST", path: () => "customers/import/", recheck: "resend",
    leaveMarker: false, conflictDestination: "customers",
  },
  // 2.0 I-6: 공급처 등록과 수정(이름, 담당자, 연락처 메모, 사용 여부). 삭제는 없다. 결과 확인은 같은 키로 다시 보낸다.
  "supplier-create": {
    label: "공급처 등록", method: "POST", path: () => "suppliers/", recheck: "resend",
    leaveMarker: false, conflictDestination: "suppliers",
  },
  "supplier-update": {
    label: "공급처 수정", method: "PATCH", path: (target) => `suppliers/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "suppliers",
  },
  // 2.0 I-6: 발주 작성(초안 저장), 수정, 삭제, 확정(submit), 취소, 잔량 종료. 결과 확인은 모두 같은 키로 다시 보낸다(서버가 키로 먼저 찾아 같은 응답을 준다).
  // 작성(po-create)은 대상이 없어 "collection"이고 나머지는 발주 id가 대상이다. 확정 뒤에도 같은 키 재전송이 저장된 200을 되돌려주므로 상태를 읽어 판정하지 않는다.
  "po-create": {
    label: "발주 저장", method: "POST", path: () => "purchase-orders/", recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-orders",
  },
  "po-update": {
    label: "발주 저장", method: "PATCH", path: (target) => `purchase-orders/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  "po-delete": {
    label: "초안 삭제", method: "DELETE", path: (target) => `purchase-orders/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-orders",
  },
  "po-submit": {
    label: "발주 확정", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/submit/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  // 2.0 I-8: 승인, 반려(사유 필수), 철회(승인 대기 -> 초안). 대상은 발주 id이고 결과 확인은 같은 키로 다시 보낸다(저장된 409도 그대로 재생된다).
  "po-approve": {
    label: "발주 승인", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/approve/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  "po-reject": {
    label: "발주 반려", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/reject/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  "po-withdraw": {
    label: "승인 요청 철회", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/withdraw/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  // 2.0 I-8: 승인 기준 금액 저장(ADMIN). 조직의 값 하나라 대상은 "purchase-approval"이다. 결과 확인은 같은 키로 다시 보낸다.
  "po-threshold": {
    label: "승인 기준 저장", method: "PATCH", path: () => "settings/purchase-approval/", recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-orders",
  },
  "po-cancel": {
    label: "발주 취소", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/cancel/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  "po-close": {
    label: "잔량 종료", method: "POST", path: (target) => `purchase-orders/${encodeURIComponent(target)}/close/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "purchase-order-detail",
  },
  // 1.0 기능 5: 구성원 추가, 역할 변경과 비활성(수정), 비밀번호 재설정. 대상은 사용자 id다. 결과 확인은 같은 키로 다시 보낸다. 추가와
  // 재설정의 재생은 임시 비밀번호가 null이다(서버가 비밀번호를 저장하지 않는다). 화면이 그 경우를 따로 알린다.
  "member-create": {
    label: "구성원 추가", method: "POST", path: () => "members/", recheck: "resend",
    leaveMarker: false, conflictDestination: "members",
  },
  "member-update": {
    label: "구성원 변경", method: "PATCH", path: (target) => `members/${encodeURIComponent(target)}/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "members",
  },
  "member-reset-password": {
    label: "비밀번호 재설정", method: "POST", path: (target) => `members/${encodeURIComponent(target)}/reset-password/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "members",
  },
  // 1.0 기능 3: 재고 조정. 대상은 상품 id다(상품마다 보류 요청이 따로다). 결과 확인은 같은 키로 다시 보낸다(서버가 키로 먼저 찾아 같은 응답을
  // 준다. 그사이 입고가 있었다면 다시 보낸 요청은 STOCK_CHANGED가 아니라 저장된 첫 응답을 받는다).
  "stock-adjust": {
    label: "재고 조정", method: "POST", path: (target) => `stock-balances/${encodeURIComponent(target)}/adjust/`, recheck: "resend",
    leaveMarker: false, conflictDestination: "stock",
  },
  // 2.0 I-4: a ship leaves the order PARTIALLY_SHIPPED after the first partial shipment and again after the second, so the status alone cannot tell whether a
  // lost request took effect. The check sends the same key and body again and the server replays the stored answer (2.0 계획 E2-9).
  ship: {
    label: "출고", method: "POST", path: (target) => `orders/${encodeURIComponent(target)}/ship/`,
    recheck: "resend", leaveMarker: false, conflictDestination: "order-detail",
  },
  // 2.0 I-4 잔량 취소: PARTIALLY_SHIPPED -> CLOSED. The check sends the same key and body again (the same reason as the ship).
  "close-remaining": {
    label: "잔량 취소", method: "POST", path: (target) => `orders/${encodeURIComponent(target)}/close-remaining/`,
    recheck: "resend", leaveMarker: false, conflictDestination: "order-detail",
  },
  // 2.0 I-5 반품: SHIPPED, PARTIALLY_SHIPPED, CLOSED 주문의 출고분을 되돌린다. 주문 상태가 그대로라 상태를 읽어서는 반영 여부를 알 수 없다: 같은 키로 다시 보낸다.
  return: {
    label: "반품", method: "POST", path: (target) => `orders/${encodeURIComponent(target)}/return/`,
    recheck: "resend", leaveMarker: false, conflictDestination: "order-detail",
  },
  // Not in the brief's five. Added so the batch ship dialog (T6 of the design plan) uses the
  // same hook. There is no single order to read, so the check resends once.
  "ship-batch": {
    label: "출고", method: "POST", path: () => "orders/ship-batch/", recheck: "resend",
    leaveMarker: false, conflictDestination: "orders",
  },
};

// ---------------------------------------------------------------------------------------------
// Write result classification: the table in open-items.md ("쓰기 훅 상태 표")

export type WritePhase = "first" | "recheck";

export type WriteKind =
  | "success"
  | "invalid-input"
  | "business-conflict"
  | "key-conflict"
  | "session-expired"
  | "csrf-failed"
  | "access-denied"
  | "storage-busy"
  | "unconfirmed"
  | "not-sent"
  // A 4xx the table does not know, with a known problem body (Q5): "요청을 처리하지 못했습니다".
  | "rejected";

// What the screen or the hook does next.
//   none       finished
//   edit       the input is kept; a corrected request is a new request with a new key
//   reread     read the stock or the order again, then decide
//   resubmit   the same screen may send again (a new request, except after a first 503)
//   recheck    [결과 확인] is offered once
//   blocked    no more check; new writes of this action stay blocked; the request id is shown
//   navigate   [원래 요청 결과 보기] leads to the destination without sending again
//   login      the session has ended
//   access     the access screen replaces the page
export type WriteNext =
  | "none" | "edit" | "reread" | "resubmit" | "recheck" | "blocked" | "navigate" | "login" | "access";

export type WriteClassification = {
  kind: WriteKind;
  phase: WritePhase;
  // The server's decision on whether the write took effect is known.
  settled: boolean;
  // The stored key and body are deleted. False keeps them for a later check.
  clearStore: boolean;
  // The form's inputs are readonly and new writes of the action are blocked.
  lock: boolean;
  // The user's input stays on the form.
  keepInput: boolean;
  next: WriteNext;
  // The attempt uses up the one [결과 확인].
  consumesRecheck: boolean;
  // After a first 503 STORAGE_BUSY the hook remembers the key for the same input (D19).
  reuseKey: boolean;
  // A bodyless mark is left when the action leaves one (D16).
  leaveMarker: boolean;
};

type Cell = Omit<WriteClassification, "phase">;

const done: Cell = {
  kind: "success", settled: true, clearStore: true, lock: false, keepInput: false, next: "none",
  consumesRecheck: false, reuseKey: false, leaveMarker: false,
};

function settled(kind: WriteKind, next: WriteNext, keepInput = true): Cell {
  return { ...done, kind, keepInput, next };
}

// Held: the request may or may not have been applied, or this attempt was only refused.
function held(kind: WriteKind, next: WriteNext, consumesRecheck: boolean, keepInput = true): Cell {
  return { ...done, kind, settled: false, clearStore: false, lock: true, keepInput, next, consumesRecheck };
}

// The status is part of the match: a code with a status the backend never pairs it with is not
// the documented response, so it falls to the unknown rows.
function matches(problem: Problem, status: number, ...codes: Problem["code"][]): boolean {
  return problem.status === status && codes.includes(problem.code);
}

function classifyFirst(result: ApiResult): Cell {
  switch (result.kind) {
    case "success":
      return done;
    case "not-sent":
    case "aborted":
      // Nothing reached the write endpoint, so it cannot have been applied (R6, D17).
      return settled("not-sent", "resubmit");
    case "unavailable":
      // No response, or a response that is not a known problem.
      return held("unconfirmed", "recheck", false);
    case "problem": {
      const { problem } = result;
      if (matches(problem, 400, "INVALID_INPUT")) return settled("invalid-input", "edit");
      if (matches(problem, 409, "INSUFFICIENT_STOCK", "ORDER_STATE_CONFLICT", "PO_STATE_CONFLICT", "STOCK_CHANGED", "SHIP_QUANTITY_EXCEEDS_REMAINING", "RETURN_EXCEEDS_RETURNABLE", "PO_RECEIPT_EXCEEDS_REMAINING", "IMPORT_CONFLICT")) {
        return settled("business-conflict", "reread");
      }
      // User decision 2026-12-08 (SB-09-2 number 4): the first send found the key taken by another body. The stored
      // request is dropped, the form is free with its input, and the next submit is a new request with a new key. This
      // replaces the open-items 75 row for the first send. The result check (below) keeps its own row.
      if (matches(problem, 409, "IDEMPOTENCY_KEY_CONFLICT")) return settled("key-conflict", "resubmit");
      if (matches(problem, 403, "AUTH_REQUIRED")) return settled("session-expired", "login", false);
      if (matches(problem, 403, "CSRF_FAILED")) return settled("csrf-failed", "resubmit");
      if (matches(problem, 403, "ROLE_REQUIRED") || matches(problem, 404, "NOT_FOUND")) {
        return settled("access-denied", "access", false);
      }
      // Only a 503 that carries the code and a request id is the server's "rolled back" (R8).
      if (matches(problem, 503, "STORAGE_BUSY") && problem.requestId) {
        return { ...settled("storage-busy", "resubmit"), reuseKey: true };
      }
      // INTERNAL_ERROR, STORAGE_INTEGRITY_ERROR, a 503 without a request id, any other 5xx (Q5).
      if (problem.status >= 500) return held("unconfirmed", "recheck", false);
      // A 4xx the table does not list. The server answered before doing the work (Q5).
      return settled("rejected", "resubmit");
    }
  }
}

function classifyRecheck(result: ApiResult): Cell {
  switch (result.kind) {
    case "success":
      return done;
    case "not-sent":
    case "aborted":
      // The check did not go out, so it does not count (D17). The first request stays unknown.
      return held("not-sent", "recheck", false);
    case "unavailable":
      return held("unconfirmed", "blocked", true);
    case "problem": {
      const { problem } = result;
      if (matches(problem, 400, "INVALID_INPUT")) return settled("invalid-input", "edit"); // D15
      if (matches(problem, 409, "INSUFFICIENT_STOCK", "ORDER_STATE_CONFLICT", "STOCK_CHANGED")) return settled("business-conflict", "reread");
      // 2.0 I-4: the stored 409 of a ship that asked for more than a line had left is replayed. Nothing was shipped, so it is settled like the first answer: the page reads
      // the order again for the quantities that are left (the check of a ship is a resend, so a replayed answer is what it gets).
      if (matches(problem, 409, "SHIP_QUANTITY_EXCEEDS_REMAINING")) return settled("business-conflict", "reread");
      // 2.0 I-5: the same for the stored 409 of a return that asked for more than a line could still give back (the return's check is a resend too).
      if (matches(problem, 409, "RETURN_EXCEEDS_RETURNABLE")) return settled("business-conflict", "reread");
      // 2.0 I-6: the stored 409 of a purchase order write that found another status or version is replayed (the check of these writes is a resend). Nothing changed, so it
      // is settled like the first answer: the page reads the purchase order again.
      if (matches(problem, 409, "PO_STATE_CONFLICT")) return settled("business-conflict", "reread");
      // 2.0 I-7: the stored 409 of a linked receipt that asked for more than the line had left is replayed too. Nothing was received, so it is settled like the first answer:
      // the screen reads the purchase order again for the quantity that is left.
      if (matches(problem, 409, "PO_RECEIPT_EXCEEDS_REMAINING")) return settled("business-conflict", "reread");
      // 2.0 I-9: the stored 409 of an excel import whose rows were taken between the check and the apply is replayed (the key and the file are the same). Nothing was
      // written, so it is settled like the first answer: the dialog goes back to the first step and the list is read again.
      if (matches(problem, 409, "IMPORT_CONFLICT")) return settled("business-conflict", "reread");
      // 2.0 I-6: the stored 409 of a supplier name that was taken is replayed. Nothing was saved, so the form is free as after the first send (the field's sentence shows).
      if (matches(problem, 409, "SUPPLIER_NAME_ALREADY_EXISTS")) return settled("rejected", "resubmit");
      // D16: the original request is on the server with another body. Show where it can be seen.
      if (matches(problem, 409, "IDEMPOTENCY_KEY_CONFLICT")) {
        return { ...settled("key-conflict", "navigate"), leaveMarker: true };
      }
      // 2.0 I-1: the stored 409 is replayed (the server keeps a deterministic 409 with the key). Nothing was saved, so the form is free as after
      // the first send: the screen shows the field's sentence and the link to the order that has the number.
      if (matches(problem, 409, "EXTERNAL_ORDER_NO_ALREADY_EXISTS")) return settled("rejected", "resubmit");
      // Only this attempt was refused. Whether the first request took effect is still unknown, so
      // the stored request stays. After logging in again as the same user the check is still
      // open (R7), so the attempt is not counted.
      if (matches(problem, 403, "AUTH_REQUIRED")) return held("session-expired", "login", false, false);
      if (matches(problem, 403, "CSRF_FAILED")) return held("csrf-failed", "blocked", true);
      if (matches(problem, 403, "ROLE_REQUIRED") || matches(problem, 404, "NOT_FOUND")) {
        return held("access-denied", "access", false, false);
      }
      // 503 STORAGE_BUSY while checking is not a rollback proof (R8), nor is any other answer.
      return held("unconfirmed", "blocked", true);
    }
  }
}

// Reads one write response into what to do with it. Pure: the same result and phase give the
// same classification. "first" is the original send, "recheck" the one check with the same key
// and body.
export function classifyWrite(result: ApiResult, phase: WritePhase): WriteClassification {
  return { ...(phase === "first" ? classifyFirst(result) : classifyRecheck(result)), phase };
}

function stable(value: unknown): string | undefined {
  if (Array.isArray(value)) return `[${value.map((item) => stable(item) ?? "null").join(",")}]`;
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .flatMap((key) => {
        const encoded = stable(value[key]);
        return encoded === undefined ? [] : [`${JSON.stringify(key)}:${encoded}`];
      });
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

// The stable form of a request body, for telling whether the input is the same as before. Object
// keys are sorted (their order means nothing to the server), array order is kept (a line's
// position is part of the request, API spec section 5).
export function stableStringify(value: unknown): string {
  return stable(value) ?? "null";
}
