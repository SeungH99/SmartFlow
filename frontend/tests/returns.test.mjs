import assert from "node:assert/strict";
import test from "node:test";
import {
  canReturnOrder,
  checkReturnReason,
  cleanReturnInput,
  initialReturnValues,
  isReturnableStatus,
  parseReturnQuantity,
  planReturn,
  returnLeaveSentence,
  returnLeaveSummary,
  returnMessages,
  returnOverMessage,
  returnReasonLabels,
  returnReasonOptions,
  returnRequestBody,
  returnableOf,
  returnableTotal,
  returnedDetail,
  returnedTitle,
} from "../lib/returns.ts";

// 2.0 I-5 반품(ERP-S17): 칸, 합계, 사유, 요청 본문, 알림 문장의 순수 계산.
const rows = [
  { id: "l-1", sku: "TWL-4080-GY", name: "극세사 수건", shipped: 360, returned: 20 },
  { id: "l-2", sku: "CNT-GLS-1L", name: "유리 밀폐용기", shipped: 125, returned: 125 },
  { id: "l-3", sku: "BOX-STR-500", name: "밀폐 보관용기", shipped: 48, returned: 0 },
];

test("what can still be returned is shipped minus returned and never below 0", () => {
  assert.deepEqual(rows.map(returnableOf), [340, 0, 48]);
  assert.equal(returnableOf({ shipped: 2, returned: 5 }), 0);
  assert.equal(returnableTotal(rows), 388);
});

test("the quantity box takes digits only and starts at 0", () => {
  assert.equal(cleanReturnInput("1,2a.3-"), "123");
  assert.deepEqual(initialReturnValues(rows), { "l-1": "0", "l-2": "0", "l-3": "0" });
});

test("a box reads empty as 0, accepts up to the returnable quantity and refuses one more", () => {
  assert.deepEqual(parseReturnQuantity("", 340), { ok: true, value: 0 });
  assert.deepEqual(parseReturnQuantity("340", 340), { ok: true, value: 340 });
  assert.deepEqual(parseReturnQuantity("341", 340), { ok: false, message: "반품 가능 340개 이하로 입력하세요" });
  assert.deepEqual(parseReturnQuantity("99999999999999", 340), { ok: false, message: returnOverMessage(340) });
});

test("the plan sums the boxes, counts the lines and leaves a line with nothing returnable out", () => {
  const plan = planReturn(rows, { "l-1": "20", "l-2": "5", "l-3": "" });
  // l-2 has nothing returnable (the box is not there), so its text is not read.
  assert.deepEqual(plan, { quantities: { "l-1": 20, "l-3": 0 }, errors: {}, total: 20, lineCount: 1, empty: false });
  assert.equal(planReturn(rows, initialReturnValues(rows)).empty, true);
  const over = planReturn(rows, { "l-1": "341", "l-3": "1" });
  assert.deepEqual(over.errors, { "l-1": "반품 가능 340개 이하로 입력하세요" });
  assert.equal(over.total, 1);
  assert.equal(over.empty, false);
});

test("reasons come in the planned order with the planned words, and Other needs a memo", () => {
  assert.deepEqual(returnReasonOptions.map((reason) => returnReasonLabels[reason]), ["고객 변심", "불량·파손", "오배송", "기타"]);
  assert.deepEqual(checkReturnReason(null, ""), { reason: returnMessages.reason });
  assert.deepEqual(checkReturnReason("DEFECT_DAMAGE", ""), {});
  assert.deepEqual(checkReturnReason("OTHER", "  "), { note: returnMessages.note });
  assert.deepEqual(checkReturnReason("OTHER", "포장 훼손"), {});
  assert.deepEqual(checkReturnReason("WRONG_DELIVERY", "가".repeat(201)), { note: returnMessages.noteTooLong });
  assert.deepEqual(checkReturnReason("WRONG_DELIVERY", "가".repeat(200)), {});
});

test("the request body lists only lines with a quantity and sends the memo only when there is one", () => {
  const quantities = { "l-1": 20, "l-3": 0 };
  assert.deepEqual(returnRequestBody(8, "DEFECT_DAMAGE", " 포장이 뜯김 ", rows, quantities), {
    version: 8,
    reason: "DEFECT_DAMAGE",
    note: "포장이 뜯김",
    lines: [{ line_id: "l-1", quantity: 20 }],
  });
  assert.deepEqual(returnRequestBody(8, "CHANGE_OF_MIND", "  ", rows, quantities), {
    version: 8,
    reason: "CHANGE_OF_MIND",
    lines: [{ line_id: "l-1", quantity: 20 }],
  });
});

test("the leave question names only what was typed, with the right particle", () => {
  assert.equal(returnLeaveSummary({ total: 0, reason: null, note: "" }), "반품에 입력한 내용");
  assert.equal(returnLeaveSummary({ total: 20, reason: "DEFECT_DAMAGE", note: "메모" }), "입력 중인 반품(20개 · 불량·파손 · 메모)");
  assert.equal(returnLeaveSentence("입력 중인 반품(20개)"), "이 창을 닫으면 입력 중인 반품(20개)이 사라집니다.");
  assert.equal(returnLeaveSentence("반품에 입력한 내용"), "이 창을 닫으면 반품에 입력한 내용이 사라집니다.");
});

test("the success alert says the server's numbers", () => {
  assert.equal(returnedTitle(20, "RT-2026-000044"), "재고 +20개, 반품 RT-2026-000044를 등록했습니다");
  assert.equal(
    returnedDetail([{ sku: "TWL-4080-GY", quantity: 20 }], "출고 완료"),
    "TWL-4080-GY 20개가 실재고와 판매 가능에 더해졌습니다. 주문 상태는 그대로 출고 완료입니다.",
  );
});

test("only an admin and a warehouse worker can return, and only an order that went out", () => {
  assert.deepEqual(["ADMIN", "WAREHOUSE", "SALES"].map(canReturnOrder), [true, true, false]);
  assert.deepEqual(
    ["DRAFT", "CONFIRMED", "PARTIALLY_SHIPPED", "SHIPPED", "CLOSED", "CANCELLED"].map(isReturnableStatus),
    [false, false, true, true, true, false],
  );
});
