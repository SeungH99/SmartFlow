// ERP-S14 공급처, ERP-S15 발주 목록, ERP-S16 발주 작성·상세 (2.0 I-6, SB-ERP-S14-*, S15-*, S16-*): 목록의 주소 규칙, 요청 경로, 문구, 품목 편집기의 검사와 요청 본문.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { toApiQuery, type ListSchema, type ListState } from "./list-query.ts";
import type { PurchaseOrderDetail, PurchaseOrderEventKind, PurchaseOrderStatus, PurchaseOrderSummary, SupplierRow } from "./erp.ts";
import { formatCount } from "./format.ts";
import { parsePrice, parseRequiredPrice, priceMessages } from "./money.ts";
import { parseQuantity } from "./quantity.ts";

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// ---------------------------------------------------------------------------------------------
// ERP-S14 공급처: 거래처(ERP-S11)와 같은 틀이다.

// 목록은 50행씩. 검색(q)은 이름 부분 일치뿐이고 사용 여부 필터는 두지 않는다(목록에 함께 보이고 배지로 구분한다).
export const supplierListSchema: ListSchema = { pageSize: 50, search: "q", filters: {} };

export function suppliersListPath(orgId: string, state: ListState): string {
  return `${base(orgId)}suppliers/?${toApiQuery(supplierListSchema, state)}`;
}

// 검색 조건이 없을 때의 전체 건수(「N곳 중 0곳」). 한 쪽에 한 행만 읽는다.
export function suppliersTotalPath(orgId: string): string {
  return `${base(orgId)}suppliers/?page_size=1`;
}

export function suppliersListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/suppliers`;
}

// 발주의 공급처 선택 칸이 읽는 사용 중인 공급처(최신 등록순, 한 번에 50곳).
export function activeSuppliersPath(orgId: string): string {
  return `${base(orgId)}suppliers/?status=ACTIVE&page_size=50`;
}

// 서버가 받는 길이(backend purchasing/models.py)와 같다.
export const supplierNameMaxLength = 200;
export const supplierContactNameMaxLength = 100;
export const supplierContactMemoMaxLength = 500;

export const supplierRequiredMessages = { name: "공급처 이름을 입력하세요" } as const;
export const supplierNameTakenMessage = "이미 있는 공급처 이름입니다";

export type SupplierInput = { name: string; contactName: string; contactMemo: string; isActive: boolean };
export type SupplierChange = { name?: string; contact_name?: string; contact_memo?: string; is_active?: boolean };

// 수정 대화상자가 보낼 본문: 바뀐 칸만 담는다. 바뀐 것이 없으면 null(저장을 누르면 보내지 않고 닫기만 한다).
export function supplierChangedFields(row: Pick<SupplierRow, "name" | "contactName" | "contactMemo" | "isActive">, input: SupplierInput): SupplierChange | null {
  const body: SupplierChange = {};
  if (input.name.trim() !== row.name) body.name = input.name;
  if (input.contactName.trim() !== row.contactName) body.contact_name = input.contactName;
  if (input.contactMemo.trim() !== row.contactMemo) body.contact_memo = input.contactMemo;
  if (input.isActive !== row.isActive) body.is_active = input.isActive;
  return Object.keys(body).length > 0 ? body : null;
}

// 등록 본문: 이름은 필수, 나머지는 비어도 보낸다(서버는 빈 칸을 빈 문자열로 둔다).
export function supplierCreateBody(input: SupplierInput): { name: string; contact_name: string; contact_memo: string } {
  return { name: input.name, contact_name: input.contactName, contact_memo: input.contactMemo };
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function supplierLeaveSummary(mode: "create" | "edit", input: Pick<SupplierInput, "name" | "contactName">): string {
  const what = [input.name.trim(), input.contactName.trim()].filter(Boolean).join(" · ");
  return mode === "create" ? `입력 중인 공급처${what ? `(${what})` : ""}` : `고친 내용${what ? `(${what})` : ""}`;
}

// ---------------------------------------------------------------------------------------------
// ERP-S15 발주 목록

// 상태 필터는 한 번에 하나다. 「발주됨」은 ORDERED(일부 입고 포함) 전부라 입고를 기다리는 발주를 모아 보는 필터다(SB-ERP-S15-1440 3번).
// 순서는 SB-ERP-S15-1440-dialog의 필터 줄이다: 전체 · 초안 · 승인 대기 · 발주됨 · 입고 완료 · 반려 · 종결 · 취소됨(2.0 I-8이 승인 대기와 반려를 더했다).
export const purchaseOrderOrderedFilter = "ORDERED,PARTIALLY_RECEIVED";

export const purchaseOrderListSchema: ListSchema = {
  pageSize: 50,
  search: "q",
  filters: {
    status: {
      allowed: ["DRAFT", "PENDING_APPROVAL", purchaseOrderOrderedFilter, "RECEIVED", "REJECTED", "CLOSED", "CANCELLED", "ALL"],
      fallback: "ALL",
      omitFromApi: ["ALL"],
    },
  },
};

export const purchaseOrderStatusOptions = [
  { value: "ALL", label: "전체" },
  { value: "DRAFT", label: "초안" },
  { value: "PENDING_APPROVAL", label: "승인 대기" },
  { value: purchaseOrderOrderedFilter, label: "발주됨" },
  { value: "RECEIVED", label: "입고 완료" },
  { value: "REJECTED", label: "반려" },
  { value: "CLOSED", label: "종결" },
  { value: "CANCELLED", label: "취소됨" },
] as const;

export function purchaseOrderFilterLabel(value: string | undefined): string | undefined {
  return purchaseOrderStatusOptions.find((option) => option.value === value && option.value !== "ALL")?.label;
}

export function purchaseOrdersListPath(orgId: string, state: ListState): string {
  return `${base(orgId)}purchase-orders/?${toApiQuery(purchaseOrderListSchema, state)}`;
}

export function purchaseOrdersTotalPath(orgId: string): string {
  return `${base(orgId)}purchase-orders/?page_size=1`;
}

export function purchaseOrdersListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/purchase-orders`;
}

export function purchaseOrderNewHref(orgId: string, fromId?: string): string {
  const path = `/o/${encodeURIComponent(orgId)}/purchase-orders/new`;
  return fromId ? `${path}?from=${encodeURIComponent(fromId)}` : path;
}

export function purchaseOrderDetailHref(orgId: string, purchaseOrderId: string): string {
  return `/o/${encodeURIComponent(orgId)}/purchase-orders/${encodeURIComponent(purchaseOrderId)}`;
}

export function purchaseOrderPath(orgId: string, purchaseOrderId: string): string {
  return `${base(orgId)}purchase-orders/${encodeURIComponent(purchaseOrderId)}/`;
}

// 입고 대상이 아닌 상태: 초안, 승인 대기, 반려, 취소됨(승인 대기와 반려와 취소된 발주는 대사 대상이 아니다, 2.0 계획 8절).
export function isNotReceivable(status: PurchaseOrderStatus): boolean {
  return status === "DRAFT" || status === "PENDING_APPROVAL" || status === "REJECTED" || status === "CANCELLED";
}

// 입고 진행 열의 글자(SB-ERP-S15-1440 6번): 입고 대상이 아닌 상태는 null(「-」)이다. 숫자는 서버 값이다.
export function receivingProgress(row: Pick<PurchaseOrderSummary, "status" | "lineCount" | "receivedLineCount">): string | null {
  if (isNotReceivable(row.status)) return null;
  return `${row.receivedLineCount}/${row.lineCount} 품목 입고`;
}

// 390px 행의 둘째 줄: 「입고 2/5」, 입고 대상이 아니면 「입고 없음」(SB-ERP-S15-390).
export function receivingProgressShort(row: Pick<PurchaseOrderSummary, "status" | "lineCount" | "receivedLineCount">): string {
  if (isNotReceivable(row.status)) return "입고 없음";
  return `입고 ${row.receivedLineCount}/${row.lineCount}`;
}

// 배지가 되는 값: 일부 입고(PARTIALLY_RECEIVED)는 배지가 아니라 「발주됨」이 남는다(X-1 b).
export function purchaseOrderBadgeStatus(
  status: PurchaseOrderStatus,
): "DRAFT" | "PENDING_APPROVAL" | "REJECTED" | "ORDERED" | "RECEIVED" | "CLOSED" | "CANCELLED" {
  return status === "PARTIALLY_RECEIVED" ? "ORDERED" : status;
}

// ---------------------------------------------------------------------------------------------
// ERP-S16 발주 작성·상세의 품목 편집기

export const poMaxLines = 20;

export const poMessages = {
  supplier: "공급처를 고르세요",
  list: "품목을 하나 이상 추가하세요.",
  cost: priceMessages.lineEmpty,
} as const;

// 편집기의 한 품목: 입력은 글자 그대로 둔다(쉼표 포함). key는 화면 안의 이름표다(저장된 품목은 서버 id).
export type PoLine = {
  key: string;
  productId: string;
  sku: string;
  name: string;
  quantityText: string;
  costText: string;
  // 이 품목을 마지막으로 저장한 값(저장된 발주를 고칠 때만): 바뀐 칸을 알아보는 데 쓴다.
  saved?: { quantity: number; unitCost: number };
};

export function poLinesFromDetail(lines: PurchaseOrderDetail["lines"]): PoLine[] {
  return lines.map((line) => ({
    key: line.id,
    productId: line.product.id,
    sku: line.product.sku,
    name: line.product.name,
    quantityText: formatCount(line.quantity),
    costText: formatCount(line.unitCost),
    saved: { quantity: line.quantity, unitCost: line.unitCost },
  }));
}

// 「다시 작성」: 취소된 발주의 품목으로 새 초안을 채운다(저장된 값이 아니라 새 품목이다).
export function poLinesAsNew(lines: PurchaseOrderDetail["lines"]): PoLine[] {
  return poLinesFromDetail(lines).map(({ saved: _saved, ...line }, index) => ({ ...line, key: `copy-${index}-${line.productId}` }));
}

export type PoErrors = {
  supplier: string | null;
  list: string | null;
  // 품목 key -> 문장.
  quantities: Record<string, string>;
  costs: Record<string, string>;
  // 서버가 준 칸과 닿지 않는 문장(요약에 그대로 쓴다).
  other: string[];
};

export const noPoErrors: PoErrors = { supplier: null, list: null, quantities: {}, costs: {}, other: [] };

export function hasPoErrors(errors: PoErrors): boolean {
  return (
    errors.supplier !== null ||
    errors.list !== null ||
    Object.keys(errors.quantities).length > 0 ||
    Object.keys(errors.costs).length > 0 ||
    errors.other.length > 0
  );
}

// 보내기 전에 화면이 하는 검사: 공급처, 품목 없음, 수량(1~1,000,000 정수), 단가(필수, 0 이상 정수, 상한 이하).
export function poClientErrors(supplierId: string | null, lines: readonly PoLine[]): PoErrors {
  const errors: PoErrors = { supplier: null, list: null, quantities: {}, costs: {}, other: [] };
  if (!supplierId) errors.supplier = poMessages.supplier;
  if (lines.length === 0) errors.list = poMessages.list;
  for (const line of lines) {
    const quantity = parseQuantity(line.quantityText);
    if (!quantity.ok) errors.quantities[line.key] = quantity.message;
    const cost = parseRequiredPrice(line.costText, poMessages.cost);
    if (!cost.ok) errors.costs[line.key] = cost.message;
  }
  return errors;
}

// 문제의 수(요약과 소리 내어 읽는 문장이 쓴다).
export function poErrorCount(errors: PoErrors): number {
  return (
    (errors.supplier ? 1 : 0) +
    (errors.list ? 1 : 0) +
    Object.keys(errors.quantities).length +
    Object.keys(errors.costs).length +
    errors.other.length
  );
}

// 요청 본문(검사를 통과한 입력만). 품목 순서가 표시 순서다. 수정은 version을 더한다.
export function poRequestBody(supplierId: string, lines: readonly PoLine[], version?: number) {
  const body = {
    supplier_id: supplierId,
    lines: lines.map((line) => {
      const quantity = parseQuantity(line.quantityText);
      const cost = parsePrice(line.costText);
      return {
        product_id: line.productId,
        quantity: quantity.ok ? quantity.value : 0,
        unit_cost: cost.ok && cost.value !== null ? cost.value : 0,
      };
    }),
  };
  return version === undefined ? body : { ...body, version };
}

// 서버의 400(/supplier_id, /lines/n/quantity, /lines/n/unit_cost, 그 밖)을 편집기의 칸에 나눈다. 순번 n은 요청 배열의 위치다.
export function poServerErrors(errors: readonly { field: string; message: string }[], lines: readonly PoLine[]): PoErrors {
  const found: PoErrors = { supplier: null, list: null, quantities: {}, costs: {}, other: [] };
  for (const error of errors) {
    const match = /^\/lines\/(\d+)\/(quantity|unit_cost|product_id)$/.exec(error.field);
    if (error.field === "/supplier_id") found.supplier = error.message;
    else if (error.field === "/lines") found.list = error.message;
    else if (match && lines[Number(match[1])]) {
      const key = lines[Number(match[1])].key;
      if (match[2] === "quantity") found.quantities[key] = error.message;
      else if (match[2] === "unit_cost") found.costs[key] = error.message;
      else found.other.push(`${lines[Number(match[1])].sku}: ${error.message}`);
    } else found.other.push(error.message);
  }
  return found;
}

// 예상 합계: 수량과 단가가 모두 올바른 품목만 더한다(단가가 빈 행은 합계에 넣지 않는다, SB-ERP-S16-1440-draft 5번). amount가 null이면 더할 것이 없다.
export function poEstimate(lines: readonly PoLine[]): { amount: number | null; skipped: number } {
  let amount = 0;
  let counted = 0;
  let skipped = 0;
  for (const line of lines) {
    const quantity = parseQuantity(line.quantityText);
    const cost = parsePrice(line.costText);
    if (quantity.ok && cost.ok && cost.value !== null) {
      amount += quantity.value * cost.value;
      counted += 1;
    } else skipped += 1;
  }
  return { amount: counted > 0 ? amount : null, skipped };
}

// 저장된 발주와 입력이 다른가(저장하지 않은 수정이 있는가).
export function isPoChanged(saved: PurchaseOrderDetail, supplierId: string | null, lines: readonly PoLine[]): boolean {
  if (supplierId !== saved.supplier.id) return true;
  if (lines.length !== saved.lines.length) return true;
  return lines.some((line, index) => {
    const original = saved.lines[index];
    if (!original || line.productId !== original.product.id) return true;
    const quantity = parseQuantity(line.quantityText);
    const cost = parsePrice(line.costText);
    return !quantity.ok || quantity.value !== original.quantity || !cost.ok || cost.value !== original.unitCost;
  });
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function poLeaveSummary(lineCount: number): string {
  return lineCount > 0 ? `입력 중인 발주 초안(품목 ${lineCount}개)` : "입력 중인 발주 초안";
}

// 이력의 한 줄(SB-ERP-S16-1440-closed 7번): 구분, 내용. 숫자는 서버 값(합계, 잔량)이다.
export function historyKindLabel(kind: PurchaseOrderEventKind): string {
  return {
    CREATED: "작성",
    SUBMITTED: "승인 요청",
    APPROVED: "승인",
    REJECTED: "반려",
    ORDERED: "발주 확정",
    RECEIVED: "입고",
    CANCELLED: "취소",
    CLOSED: "잔량 종료",
  }[kind];
}

// 입고 행의 내용은 입고 번호(링크로 그린다)가 앞에 오고 뒤는 「SKU n개」다(SB-ERP-S16-1440-partial 7번).
export function historyReceiptText(receipt: { sku: string; quantity: number }): string {
  return `${receipt.sku} ${formatCount(receipt.quantity)}개`;
}

export function historyContent(
  event: { kind: PurchaseOrderEventKind; note: string | null; receipt?: { sku: string; quantity: number } },
  detail: Pick<PurchaseOrderDetail, "totalAmount" | "lines"> & Partial<Pick<PurchaseOrderDetail, "approvalThreshold">>,
): string {
  if (event.kind === "CREATED") return "초안 저장";
  // 승인 요청: 요청 때 저장된 기준을 쓴다(그 뒤 기준을 바꿔도 이 줄은 그대로다). 합계는 서버 값이다.
  if (event.kind === "SUBMITTED") {
    const threshold = detail.approvalThreshold;
    return threshold == null
      ? `합계 ${formatCount(detail.totalAmount)}원`
      : `합계 ${formatCount(detail.totalAmount)}원 (승인 기준 ${formatCount(threshold)}원 초과)`;
  }
  if (event.kind === "APPROVED") return "승인 → 발주됨";
  if (event.kind === "REJECTED") return event.note ? `사유: ${event.note}` : "반려";
  if (event.kind === "RECEIVED") return event.receipt ? historyReceiptText(event.receipt) : "";
  if (event.kind === "ORDERED") return `합계 ${formatCount(detail.totalAmount)}원 (승인 불필요)`;
  if (event.kind === "CANCELLED") return event.note ?? "입고가 없어 발주를 취소했습니다";
  const remaining = detail.lines.reduce((sum, line) => sum + line.remainingQuantity, 0);
  return event.note ?? `남은 수량 ${formatCount(remaining)}개는 입고하지 않습니다`;
}

export function isBlankName(value: string): boolean {
  return value.trim() === "";
}

// 목록의 빈 칸 표시: 담당자나 메모가 비면 「-」(text-muted)다.
export function isEmptyText(value: string): boolean {
  return value.trim() === "";
}

// 주소의 id 값이 UUID 모양이면 그대로, 아니면 null(`?from=`이 엉뚱한 값이면 빈 초안으로 연다).
export function parseUuidParam(value: string | undefined): string | null {
  return value !== undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}

// ---------------------------------------------------------------------------------------------
// ERP-S04 발주에서 입고 (2.0 I-7, SB-ERP-S04-1440-from-po, -from-po-states, -390-from-po)

// S16의 [입고 등록]이 S04를 여는 주소(DR-3): 쿼리로 발주 id를 넘긴다. 발주 없이 열면 1.0 화면 그대로다(연결 없음, 1-B).
export function receiptFromPoHref(orgId: string, purchaseOrderId: string): string {
  return `/o/${encodeURIComponent(orgId)}/receipts/new?purchase_order=${encodeURIComponent(purchaseOrderId)}`;
}

// 칸 문장(SB-ERP-S04-1440-from-po 4번, -states 2번). 숫자는 서버 값(잔량)이다.
export function remainingHelp(line: { quantity: number; receivedQuantity: number; remainingQuantity: number }): string {
  return `이 품목의 발주 잔량은 ${formatCount(line.remainingQuantity)}개입니다(발주 ${formatCount(line.quantity)} · 입고 누계 ${formatCount(line.receivedQuantity)}).`;
}

export function exceedsRemainingMessage(remaining: number): string {
  return `발주 잔량 ${formatCount(remaining)}개를 넘을 수 없습니다`;
}

export function unitCostFilledHelp(unitCost: number): string {
  return `이 발주의 단가 ${formatCount(unitCost)}원이 채워졌습니다. 값을 바꿀 수 있고, 비우면 발주 단가를 씁니다.`;
}

// 저장 직후 발주 상세가 한 번 보이는 성공 알림(SB-ERP-S16 알림): 쓰기 결과와 서버가 준 잔량이다. 브라우저 sessionStorage에 한 번만 남긴다.
export const poReceiptFlashKey = "smartflow:po-receipt-flash";
export const poReceiptFlashTtlMs = 10 * 60 * 1000;

export type PoReceiptFlash = {
  userId: string;
  orgId: string;
  purchaseOrderId: string;
  receiptNo: string | null;
  sku: string;
  quantity: number;
  // 이 품목의 잔량과 입고 뒤 발주 상태(서버 값).
  remaining: number;
  status: "PARTIALLY_RECEIVED" | "RECEIVED";
  savedAt: number;
};

type FlashStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function savePoReceiptFlash(storage: FlashStorage, flash: PoReceiptFlash): boolean {
  try {
    storage.setItem(poReceiptFlashKey, JSON.stringify(flash));
    return true;
  } catch {
    return false;
  }
}

function parsePoReceiptFlash(raw: string): PoReceiptFlash | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const note = value as Record<string, unknown>;
  const count = (item: unknown): item is number => typeof item === "number" && Number.isInteger(item) && item >= 0;
  if (typeof note.userId !== "string" || typeof note.orgId !== "string" || typeof note.purchaseOrderId !== "string" || typeof note.sku !== "string" ||
      !note.sku || !count(note.quantity) || !count(note.remaining) || typeof note.savedAt !== "number" ||
      (note.status !== "PARTIALLY_RECEIVED" && note.status !== "RECEIVED") || (note.receiptNo !== null && typeof note.receiptNo !== "string")) {
    return null;
  }
  return {
    userId: note.userId, orgId: note.orgId, purchaseOrderId: note.purchaseOrderId, receiptNo: note.receiptNo, sku: note.sku,
    quantity: note.quantity, remaining: note.remaining, status: note.status, savedAt: note.savedAt,
  };
}

// 쪽지를 읽으며 지운다: 한 번의 도착을 위한 것이다. 다른 발주의 상세를 열었으면 쪽지가 쓰일 도착을 위해 남기고(기한까지), 사용자·조직이 다르거나 기한이 지났으면 지운다.
export function takePoReceiptFlash(
  storage: FlashStorage,
  who: { userId: string; orgId: string; purchaseOrderId: string; now: number },
): PoReceiptFlash | null {
  let raw: string | null;
  try {
    raw = storage.getItem(poReceiptFlashKey);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const flash = parsePoReceiptFlash(raw);
  const drop = () => {
    try { storage.removeItem(poReceiptFlashKey); } catch { /* nothing to do */ }
  };
  if (flash === null) {
    drop();
    return null;
  }
  if (flash.purchaseOrderId !== who.purchaseOrderId) {
    if (who.now - flash.savedAt > poReceiptFlashTtlMs) drop();
    return null;
  }
  drop();
  if (flash.userId !== who.userId || flash.orgId !== who.orgId) return null;
  if (who.now - flash.savedAt > poReceiptFlashTtlMs || flash.savedAt > who.now + 60_000) return null;
  return flash;
}

// ---------------------------------------------------------------------------------------------
// 발주 승인 (2.0 I-8, SB-ERP-S15-1440-dialog, S16-1440-pending, -reject, -rejected)

// 승인 기준 금액(조직 설정) 읽기와 저장 경로. 값은 정수 원이고 null은 승인 없음이다.
export function purchaseApprovalPath(orgId: string): string {
  return `${base(orgId)}settings/purchase-approval/`;
}

// 서버가 받는 상한(backend organizations/models.py MAX_PURCHASE_APPROVAL_THRESHOLD, 발주 합계의 최대).
export const purchaseApprovalMax = 2_000_000_000_000_000;
export const thresholdInvalidMessage = "숫자만 입력하세요(예: 5,000,000)";

// 금액 칸의 글자를 값으로 바꾼다: 비면 null(승인 없음), 쉼표는 뺀다. 숫자가 아니거나 음수이거나 상한을 넘으면 ok:false(문장은 칸 아래에 쓴다).
export function parseThresholdInput(text: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d{1,3}(,\d{3})*$|^\d+$/.test(trimmed)) return { ok: false, message: thresholdInvalidMessage };
  const value = Number(trimmed.replaceAll(",", ""));
  if (!Number.isSafeInteger(value) || value > purchaseApprovalMax) return { ok: false, message: thresholdInvalidMessage };
  return { ok: true, value };
}

// 금액 칸에 채울 글자(천 단위 쉼표, 승인 없음은 빈 칸).
export function thresholdInputText(value: number | null): string {
  return value === null ? "" : formatCount(value);
}

// 반려 사유(필수, 서버 상한 200자).
export const rejectNoteMaxLength = 200;
export const rejectNoteRequiredMessage = "반려 사유를 입력하세요";

export function rejectBody(version: number, note: string): { version: number; note: string } {
  return { version, note: note.trim() };
}
