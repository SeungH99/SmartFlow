// 반품(2.0 I-5, ERP-S17)의 순수 계산: 품목별 반품 수량 칸, 합계, 사유 문구, 요청 본문, 입력 폐기 요약.
// 서버가 확인하기 전의 값(칸에 입력한 수량)을 합하는 것은 요약 상자 안에서만 쓰고 확정값처럼 그리지 않는다(SB-ERP-S17-1440 4번).
// node --test가 직접 가져오므로 지울 수 있는 TypeScript 문법만 쓰고 상대 경로(.ts)로 가져온다.

import { formatCount } from "./format.ts";
import { subjectParticle } from "./korean.ts";

export type ReturnRow = {
  id: string;
  sku: string;
  name: string;
  // 지금까지 출고한 수량과 반품한 수량(서버 값). 반품 가능 수량은 shipped - returned다.
  shipped: number;
  returned: number;
};

export type ReturnReasonValue = "CHANGE_OF_MIND" | "DEFECT_DAMAGE" | "WRONG_DELIVERY" | "OTHER";

// 화면 문구(계획 7-C, 디자인 리뷰 Pass 7): 고객 변심, 불량·파손, 오배송, 기타. 라디오 순서와 같다.
export const returnReasonOptions: readonly ReturnReasonValue[] = ["CHANGE_OF_MIND", "DEFECT_DAMAGE", "WRONG_DELIVERY", "OTHER"];
export const returnReasonLabels: Record<ReturnReasonValue, string> = {
  CHANGE_OF_MIND: "고객 변심",
  DEFECT_DAMAGE: "불량·파손",
  WRONG_DELIVERY: "오배송",
  OTHER: "기타",
};

// 서버의 사유 메모 상한(backend sales.models.MAX_RETURN_NOTE)과 같다.
export const returnNoteMaxLength = 200;

export const returnMessages = {
  // 합계가 0이다: 서버로 보내지 않고 첫 수량 칸으로 포커스를 옮긴다(#56, SB-ERP-S17-1440 5번).
  needOne: "반품할 수량을 입력하세요",
  reason: "반품 사유를 선택하세요",
  note: "사유가 기타이면 메모를 입력하세요",
  noteTooLong: `메모는 ${returnNoteMaxLength}자 이하로 입력하세요`,
} as const;

export function returnableOf(row: Pick<ReturnRow, "shipped" | "returned">): number {
  return Math.max(0, row.shipped - row.returned);
}

export function returnableTotal(rows: readonly Pick<ReturnRow, "shipped" | "returned">[]): number {
  return rows.reduce((sum, row) => sum + returnableOf(row), 0);
}

// 칸에 입력할 수 있는 글자: 숫자만 받는다(음수, 소수, 쉼표는 칸이 받지 않는다).
export function cleanReturnInput(text: string): string {
  return text.replace(/[^0-9]/g, "");
}

// 「반품 가능 n개 이하로 입력하세요」(칸 아래 오류, SB-ERP-S17-1440 칸 오류 장).
export function returnOverMessage(returnable: number): string {
  return `반품 가능 ${formatCount(returnable)}개 이하로 입력하세요`;
}

export type ReturnCheck = { ok: true; value: number } | { ok: false; message: string };

// 칸의 글자를 수량으로 읽는다. 비어 있으면 0이다(그 품목은 이번에 되돌리지 않는다). 반품 가능 수량보다 크면 그 칸의 오류다.
export function parseReturnQuantity(text: string, returnable: number): ReturnCheck {
  const plain = cleanReturnInput(text);
  if (plain === "") return { ok: true, value: 0 };
  // 아주 긴 숫자는 Number로 읽으면 자릿수를 잃는다. 어차피 반품 가능 수량(1,000,000 이하)을 넘는다.
  if (plain.length > 9) return { ok: false, message: returnOverMessage(returnable) };
  const value = Number(plain);
  if (value > returnable) return { ok: false, message: returnOverMessage(returnable) };
  return { ok: true, value };
}

// 처음 칸 값: 0(기본 0, 최대는 반품 가능 수량).
export function initialReturnValues(rows: readonly ReturnRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, "0"]));
}

export type ReturnPlan = {
  // 칸마다 읽은 수량(오류가 있는 칸은 없다)과 오류 문장.
  quantities: Record<string, number>;
  errors: Record<string, string>;
  // 이번에 되돌리는 합계와 수량이 1 이상인 품목 수(오류 칸은 0으로 본다).
  total: number;
  lineCount: number;
  // 합계가 0이다(오류 칸이 없을 때만 참).
  empty: boolean;
};

// 반품 가능 수량이 0인 품목은 칸이 없어(「-」) 값이 있어도 읽지 않는다.
export function planReturn(rows: readonly ReturnRow[], values: Record<string, string>): ReturnPlan {
  const quantities: Record<string, number> = {};
  const errors: Record<string, string> = {};
  let total = 0;
  let lineCount = 0;
  for (const row of rows) {
    const returnable = returnableOf(row);
    if (returnable === 0) continue;
    const check = parseReturnQuantity(values[row.id] ?? "", returnable);
    if (check.ok) {
      quantities[row.id] = check.value;
      total += check.value;
      if (check.value > 0) lineCount += 1;
    } else {
      errors[row.id] = check.message;
    }
  }
  return { quantities, errors, total, lineCount, empty: Object.keys(errors).length === 0 && total === 0 };
}

// 사유와 메모의 검사(서버가 같은 규칙으로 다시 검사한다). 사유를 고르지 않았거나, 기타인데 메모가 비었거나, 메모가 너무 길면 문장을 돌려준다.
export function checkReturnReason(reason: ReturnReasonValue | null, note: string): { reason?: string; note?: string } {
  const errors: { reason?: string; note?: string } = {};
  if (reason === null) errors.reason = returnMessages.reason;
  const trimmed = note.trim();
  if (reason === "OTHER" && trimmed === "") errors.note = returnMessages.note;
  else if (trimmed.length > returnNoteMaxLength) errors.note = returnMessages.noteTooLong;
  return errors;
}

// `POST orders/{id}/return/`의 본문. 수량이 1 이상인 품목만 `lines`에 담는다(0은 서버가 400으로 거절한다). 메모는 비었으면 키를 보내지 않는다.
export function returnRequestBody(
  version: number,
  reason: ReturnReasonValue,
  note: string,
  rows: readonly ReturnRow[],
  quantities: Record<string, number>,
): { version: number; reason: ReturnReasonValue; note?: string; lines: { line_id: string; quantity: number }[] } {
  const trimmed = note.trim();
  return {
    version,
    reason,
    ...(trimmed === "" ? {} : { note: trimmed }),
    lines: rows.filter((row) => (quantities[row.id] ?? 0) > 0).map((row) => ({ line_id: row.id, quantity: quantities[row.id] })),
  };
}

// 확인 요약 「재고 +n개 · 품목 m개」(서버가 확인하기 전의 값, 요약 상자 안에서만).
export function returnSummaryText(total: number, lineCount: number): string {
  return `재고 +${formatCount(total)}개 · 품목 ${formatCount(lineCount)}개`;
}

// 입력 폐기 확인(SB-09-1)의 「이 창을 닫으면 {무엇}이 사라집니다」의 무엇: 입력한 것만 말한다(재고 조정의 adjustLeaveSummary와 같은 틀).
export function returnLeaveSummary(input: { total: number; reason: ReturnReasonValue | null; note: string }): string {
  const parts: string[] = [];
  if (input.total > 0) parts.push(`${formatCount(input.total)}개`);
  if (input.reason !== null) parts.push(returnReasonLabels[input.reason]);
  if (input.note.trim() !== "") parts.push("메모");
  return parts.length > 0 ? `입력 중인 반품(${parts.join(" · ")})` : "반품에 입력한 내용";
}

// 위 문장의 끝: 「…이 사라집니다」「…가 사라집니다」.
export function returnLeaveSentence(what: string): string {
  return `이 창을 닫으면 ${what}${subjectParticle(what)} 사라집니다.`;
}

// 반품 직후 알림(SB-ERP-S07-1440-returned 4번): 제목 「재고 +n개, 반품 RT-…를 등록했습니다」와 본문에 쓰는 품목별 수량.
export function returnedTitle(total: number, returnNo: string): string {
  return `재고 +${formatCount(total)}개, 반품 ${returnNo}를 등록했습니다`;
}

export function returnedDetail(lines: readonly { sku: string; quantity: number }[], statusLabel: string): string {
  const items = lines.map((line) => `${line.sku} ${formatCount(line.quantity)}개`).join(" · ");
  return `${items}가 실재고와 판매 가능에 더해졌습니다. 주문 상태는 그대로 ${statusLabel}입니다.`;
}

// 반품을 보낼 수 있는 역할(출고와 같은 ADMIN, WAREHOUSE, 계획 7-D).
export function canReturnOrder(role: string): boolean {
  return role === "ADMIN" || role === "WAREHOUSE";
}

// 반품할 수 있는 주문 상태(출고한 적이 있는 주문, E2-8로 종결 포함).
export function isReturnableStatus(status: string): boolean {
  return status === "SHIPPED" || status === "PARTIALLY_SHIPPED" || status === "CLOSED";
}
