// 부분 출고(2.0 I-4, ERP-S08)의 순수 계산: 품목별 출고 수량 칸, 합계와 나머지, 요청 본문, 출고 직후 알림의 수.
// 서버가 확인하기 전의 값(칸에 입력한 수량)을 합하는 것은 요약 상자 안에서만 쓰고 확정값처럼 그리지 않는다(SB-ERP-S08-1440 3번).
// node --test가 직접 가져오므로 지울 수 있는 TypeScript 문법만 쓰고 상대 경로(.ts)로 가져온다.

import { formatCount } from "./format.ts";

export type ShipRow = {
  id: string;
  sku: string;
  name: string;
  // 주문한 수량과 지금까지 나간 수량(서버 값). 잔량은 quantity - shipped다.
  quantity: number;
  shipped: number;
};

export const shipMessages = {
  // 합계가 0이다: 서버로 보내지 않고 첫 수량 칸으로 포커스를 옮긴다(Design Review Pass 2).
  needOne: "출고할 수량을 1개 이상 입력하세요",
} as const;

export function remainingOf(row: Pick<ShipRow, "quantity" | "shipped">): number {
  return Math.max(0, row.quantity - row.shipped);
}

// 칸에 입력할 수 있는 글자: 숫자만 받는다(음수, 소수, 쉼표는 칸이 받지 않는다, SB-ERP-S08-1440-errors 1번).
export function cleanShipInput(text: string): string {
  return text.replace(/[^0-9]/g, "");
}

export type ShipCheck = { ok: true; value: number } | { ok: false; message: string };

// 「출고 가능 n개 이하로 입력하세요」(칸 아래 오류, SB-ERP-S08-1440-errors 1번).
export function shipOverMessage(remaining: number): string {
  return `출고 가능 ${formatCount(remaining)}개 이하로 입력하세요`;
}

// 칸의 글자를 수량으로 읽는다. 비어 있으면 0이다(그 품목은 이번에 내보내지 않는다). 잔량보다 크면 그 칸의 오류다.
export function parseShipQuantity(text: string, remaining: number): ShipCheck {
  const plain = cleanShipInput(text);
  if (plain === "") return { ok: true, value: 0 };
  // 아주 긴 숫자는 Number로 읽으면 자릿수를 잃는다. 어차피 잔량(1,000,000 이하)을 넘는다.
  if (plain.length > 9) return { ok: false, message: shipOverMessage(remaining) };
  const value = Number(plain);
  if (value > remaining) return { ok: false, message: shipOverMessage(remaining) };
  return { ok: true, value };
}

// 처음 칸 값: 잔량 전부(그대로 누르면 전량 출고).
export function initialShipValues(rows: readonly ShipRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, String(remainingOf(row))]));
}

export type ShipPlan = {
  // 칸마다 읽은 수량(오류가 있는 칸은 없다)과 오류 문장.
  quantities: Record<string, number>;
  errors: Record<string, string>;
  // 이번에 내보내는 합계와, 이번 뒤에도 남는 합계(오류 칸은 0개로 본다).
  total: number;
  rest: number;
  // 합계가 0이다(오류 칸이 없을 때만 참).
  empty: boolean;
};

// 잔량이 0인 품목(「출고 끝」)은 칸이 없어 값이 있어도 읽지 않는다.
export function planShipment(rows: readonly ShipRow[], values: Record<string, string>): ShipPlan {
  const quantities: Record<string, number> = {};
  const errors: Record<string, string> = {};
  let total = 0;
  let remainingTotal = 0;
  for (const row of rows) {
    const remaining = remainingOf(row);
    remainingTotal += remaining;
    if (remaining === 0) continue;
    const check = parseShipQuantity(values[row.id] ?? "", remaining);
    if (check.ok) {
      quantities[row.id] = check.value;
      total += check.value;
    } else {
      errors[row.id] = check.message;
    }
  }
  return { quantities, errors, total, rest: remainingTotal - total, empty: Object.keys(errors).length === 0 && total === 0 };
}

// `POST orders/{id}/ship/`의 본문. 모든 품목의 잔량 전부를 내보내면 `lines`를 보내지 않는다(서버가 잔량 전부를 출고한다, 옛 본문과 같다).
// 그렇지 않으면 수량이 1 이상인 품목만 `lines`에 담는다(0은 서버가 400으로 거절한다).
export function shipRequestBody(
  version: number,
  rows: readonly ShipRow[],
  quantities: Record<string, number>,
): { version: number; lines?: { line_id: string; quantity: number }[] } {
  const open = rows.filter((row) => remainingOf(row) > 0);
  if (open.every((row) => quantities[row.id] === remainingOf(row))) return { version };
  return {
    version,
    lines: open.filter((row) => (quantities[row.id] ?? 0) > 0).map((row) => ({ line_id: row.id, quantity: quantities[row.id] })),
  };
}

// 출고 직후의 알림에 쓰는 수: 마지막 출고 건의 수량 합과, 지금 남은 수량의 합(서버가 돌려준 주문의 값).
export function shipmentTotal(lines: readonly { quantity: number }[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function remainingTotal(lines: readonly Pick<ShipRow, "quantity" | "shipped">[]): number {
  return lines.reduce((sum, line) => sum + remainingOf(line), 0);
}
