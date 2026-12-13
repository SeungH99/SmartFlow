import assert from "node:assert/strict";
import test from "node:test";

import { parseListQuery, toApiQuery } from "../lib/list-query.ts";
import {
  isPoChanged,
  noPoErrors,
  poClientErrors,
  poEstimate,
  poRequestBody,
  poServerErrors,
  purchaseOrderBadgeStatus,
  purchaseOrderListSchema,
  purchaseOrderOrderedFilter,
  receivingProgress,
  receivingProgressShort,
  supplierChangedFields,
  historyContent,
  historyKindLabel,
  parseUuidParam,
  receiptFromPoHref,
  remainingHelp,
  exceedsRemainingMessage,
  unitCostFilledHelp,
  historyReceiptText,
  poReceiptFlashKey,
  savePoReceiptFlash,
  takePoReceiptFlash,
} from "../lib/purchasing.ts";

const line = (key, quantityText, costText, sku = "A-1") => ({ key, productId: `p-${key}`, sku, name: `상품 ${key}`, quantityText, costText });

test("발주 목록의 상태 필터는 기본이 전체(API에 보내지 않음)이고 「발주됨」은 두 상태를 함께 보낸다", () => {
  const state = parseListQuery(purchaseOrderListSchema, "");
  assert.equal(toApiQuery(purchaseOrderListSchema, state), "page_size=50");
  const ordered = parseListQuery(purchaseOrderListSchema, `status=${encodeURIComponent(purchaseOrderOrderedFilter)}&q=%EB%8B%A4%EC%98%A8`);
  assert.equal(toApiQuery(purchaseOrderListSchema, ordered), "q=%EB%8B%A4%EC%98%A8&status=ORDERED%2CPARTIALLY_RECEIVED&page_size=50");
  // 승인 대기와 반려(I-8)는 아직 없는 값이라 주소에 있어도 전체로 돌아간다.
  assert.equal(parseListQuery(purchaseOrderListSchema, "status=PENDING_APPROVAL").filters.status, "ALL");
});

test("입고 진행은 서버 숫자를 글자로만 쓰고 초안과 취소됨은 없다", () => {
  assert.equal(receivingProgress({ status: "ORDERED", lineCount: 3, receivedLineCount: 0 }), "0/3 품목 입고");
  assert.equal(receivingProgress({ status: "CLOSED", lineCount: 4, receivedLineCount: 2 }), "2/4 품목 입고");
  assert.equal(receivingProgress({ status: "DRAFT", lineCount: 3, receivedLineCount: 0 }), null);
  assert.equal(receivingProgress({ status: "CANCELLED", lineCount: 3, receivedLineCount: 0 }), null);
  assert.equal(receivingProgressShort({ status: "RECEIVED", lineCount: 4, receivedLineCount: 4 }), "입고 4/4");
  assert.equal(receivingProgressShort({ status: "DRAFT", lineCount: 4, receivedLineCount: 0 }), "입고 없음");
});

test("일부 입고는 배지가 아니라 발주됨 배지가 남는다 (X-1 b)", () => {
  assert.equal(purchaseOrderBadgeStatus("PARTIALLY_RECEIVED"), "ORDERED");
  assert.equal(purchaseOrderBadgeStatus("RECEIVED"), "RECEIVED");
  assert.equal(purchaseOrderBadgeStatus("DRAFT"), "DRAFT");
});

test("화면 검사: 공급처, 품목, 수량(1~1,000,000 정수), 단가(필수)", () => {
  assert.deepEqual(poClientErrors("s-1", [line("a", "10", "5,600")]), noPoErrors);
  const none = poClientErrors(null, []);
  assert.equal(none.supplier, "공급처를 고르세요");
  assert.equal(none.list, "품목을 하나 이상 추가하세요.");
  const bad = poClientErrors("s-1", [line("a", "", "100"), line("b", "0", ""), line("c", "1.5", "x"), line("d", "1,000,001", "100000001")]);
  assert.deepEqual(Object.keys(bad.quantities), ["a", "b", "c", "d"]);
  assert.deepEqual(Object.keys(bad.costs), ["b", "c", "d"]);
  assert.equal(bad.costs.b, "단가를 입력하세요.");
  // 단가 0은 값이다.
  assert.deepEqual(poClientErrors("s-1", [line("a", "1", "0")]), noPoErrors);
});

test("요청 본문은 쉼표를 뗀 정수와 요청 순서를 쓰고 수정은 version을 더한다", () => {
  const lines = [line("a", "1,200", "3,300", "MUG"), line("b", "800", "3,000", "CNT")];
  assert.deepEqual(poRequestBody("s-1", lines), {
    supplier_id: "s-1",
    lines: [
      { product_id: "p-a", quantity: 1200, unit_cost: 3300 },
      { product_id: "p-b", quantity: 800, unit_cost: 3000 },
    ],
  });
  assert.equal(poRequestBody("s-1", lines, 3).version, 3);
});

test("서버의 400은 요청 순번으로 품목 칸에 나뉜다", () => {
  const lines = [line("a", "1", "1"), line("b", "1", "1", "SKU-B")];
  const found = poServerErrors(
    [
      { field: "/supplier_id", message: "공급처 문장" },
      { field: "/lines/1/quantity", message: "수량 문장" },
      { field: "/lines/0/unit_cost", message: "단가 문장" },
      { field: "/lines/1/product_id", message: "같은 상품" },
      { field: "/lines", message: "품목 문장" },
      { field: "", message: "그 밖" },
    ],
    lines,
  );
  assert.equal(found.supplier, "공급처 문장");
  assert.deepEqual(found.quantities, { b: "수량 문장" });
  assert.deepEqual(found.costs, { a: "단가 문장" });
  assert.equal(found.list, "품목 문장");
  assert.deepEqual(found.other, ["SKU-B: 같은 상품", "그 밖"]);
});

test("예상 합계는 올바른 품목만 더한다", () => {
  assert.deepEqual(poEstimate([line("a", "10", "5,600"), line("b", "5", "")]), { amount: 56000, skipped: 1 });
  assert.deepEqual(poEstimate([line("a", "", "")]), { amount: null, skipped: 1 });
  assert.deepEqual(poEstimate([]), { amount: null, skipped: 0 });
});

test("저장된 발주와 다른지는 공급처, 품목 수, 상품, 수량, 단가로 안다", () => {
  const saved = {
    supplier: { id: "s-1" },
    lines: [{ product: { id: "p-a" }, quantity: 10, unitCost: 5600 }],
  };
  assert.equal(isPoChanged(saved, "s-1", [line("a", "10", "5,600")]), false);
  assert.equal(isPoChanged(saved, "s-2", [line("a", "10", "5,600")]), true);
  assert.equal(isPoChanged(saved, "s-1", [line("a", "11", "5,600")]), true);
  assert.equal(isPoChanged(saved, "s-1", [line("a", "10", "5,601")]), true);
  assert.equal(isPoChanged(saved, "s-1", []), true);
});

test("공급처 수정 본문은 바뀐 칸만 담고 바뀐 것이 없으면 null이다", () => {
  const row = { name: "새벽물산", contactName: "윤태오", contactMemo: "", isActive: true };
  assert.equal(supplierChangedFields(row, { name: " 새벽물산 ", contactName: "윤태오", contactMemo: "", isActive: true }), null);
  assert.deepEqual(supplierChangedFields(row, { name: "새벽물산", contactName: "윤태오", contactMemo: "메모", isActive: false }), { contact_memo: "메모", is_active: false });
});

test("이력 문구는 서버 값(합계, 잔량, 사유)으로 쓴다", () => {
  const detail = { totalAmount: 2190000, lines: [{ remainingQuantity: 70 }, { remainingQuantity: 0 }] };
  assert.equal(historyKindLabel("ORDERED"), "발주 확정");
  assert.equal(historyContent({ kind: "CREATED", note: null }, detail), "초안 저장");
  assert.equal(historyContent({ kind: "ORDERED", note: null }, detail), "합계 2,190,000원 (승인 불필요)");
  assert.equal(historyContent({ kind: "CLOSED", note: null }, detail), "남은 수량 70개는 입고하지 않습니다");
  assert.equal(historyContent({ kind: "CANCELLED", note: "공급처 사정" }, detail), "공급처 사정");
});

test("?from= 값은 UUID 모양일 때만 쓴다", () => {
  assert.equal(parseUuidParam("0F8FAD5B-D9CB-469F-A165-70867728950E"), "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(parseUuidParam("x"), null);
  assert.equal(parseUuidParam(undefined), null);
});

// 2.0 I-7 (S04 발주에서 입고)
test("S16의 [입고 등록]은 발주 id를 쿼리로 담아 S04를 연다", () => {
  assert.equal(receiptFromPoHref("org 1", "po/1"), "/o/org%201/receipts/new?purchase_order=po%2F1");
});

test("S04의 칸 문장은 서버 값(잔량, 발주, 입고 누계, 단가)만 쓴다", () => {
  assert.equal(remainingHelp({ quantity: 300, receivedQuantity: 150, remainingQuantity: 150 }), "이 품목의 발주 잔량은 150개입니다(발주 300 · 입고 누계 150).");
  assert.equal(exceedsRemainingMessage(1500), "발주 잔량 1,500개를 넘을 수 없습니다");
  assert.equal(unitCostFilledHelp(3500), "이 발주의 단가 3,500원이 채워졌습니다. 값을 바꿀 수 있고, 비우면 발주 단가를 씁니다.");
});

test("이력의 입고 행은 구분 「입고」이고 내용은 SKU와 수량이다", () => {
  assert.equal(historyKindLabel("RECEIVED"), "입고");
  assert.equal(historyReceiptText({ sku: "CNT-GLS-1L", quantity: 1500 }), "CNT-GLS-1L 1,500개");
  assert.equal(historyContent({ kind: "RECEIVED", note: null, receipt: { sku: "A-1", quantity: 3 } }, { totalAmount: 0, lines: [] }), "A-1 3개");
});

function memoryStorage() {
  const map = new Map();
  return { getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key), map };
}
const flash = { userId: "u-1", orgId: "o-1", purchaseOrderId: "po-1", receiptNo: "RC-2026-000001", sku: "A-1", quantity: 5, remaining: 3, status: "PARTIALLY_RECEIVED", savedAt: 1_000_000 };
const who = { userId: "u-1", orgId: "o-1", purchaseOrderId: "po-1", now: 1_001_000 };

test("입고 성공 쪽지는 그 발주의 상세에서 한 번만 읽히고 지워진다", () => {
  const storage = memoryStorage();
  assert.equal(savePoReceiptFlash(storage, flash), true);
  assert.deepEqual(takePoReceiptFlash(storage, who), flash);
  assert.equal(storage.map.has(poReceiptFlashKey), false);
  assert.equal(takePoReceiptFlash(storage, who), null);
});

test("다른 발주의 상세는 쪽지를 남겨 두고, 다른 사용자나 오래된 쪽지와 깨진 쪽지는 지운다", () => {
  const storage = memoryStorage();
  savePoReceiptFlash(storage, flash);
  assert.equal(takePoReceiptFlash(storage, { ...who, purchaseOrderId: "po-2" }), null);
  assert.equal(storage.map.has(poReceiptFlashKey), true);
  assert.equal(takePoReceiptFlash(storage, { ...who, userId: "u-2" }), null);
  assert.equal(storage.map.has(poReceiptFlashKey), false);
  savePoReceiptFlash(storage, flash);
  assert.equal(takePoReceiptFlash(storage, { ...who, now: flash.savedAt + 11 * 60 * 1000 }), null);
  assert.equal(storage.map.has(poReceiptFlashKey), false);
  storage.setItem(poReceiptFlashKey, "{broken");
  assert.equal(takePoReceiptFlash(storage, who), null);
  assert.equal(storage.map.has(poReceiptFlashKey), false);
});
