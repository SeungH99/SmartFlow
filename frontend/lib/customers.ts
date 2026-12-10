// ERP-S11 거래처 (1.0 기능 4, SB-ERP-S11-*): 목록의 주소 규칙, 요청 경로, 문구.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { toApiQuery, type ListSchema, type ListState } from "./list-query.ts";
import type { CustomerRow } from "./erp.ts";

// 목록은 50행씩(SB-ERP-S11-1440 4번). 검색(q)은 거래처 이름 부분 일치뿐이고 사용 여부 필터는 두지 않는다(목록에 함께 보이고 배지로 구분한다).
export const customerListSchema: ListSchema = {
  pageSize: 50,
  search: "q",
  filters: {},
};

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// 서버 페이지와 브라우저가 같은 경로를 쓴다(한 목록에 한 키). 서버는 최신 등록순으로만 돌려준다.
export function customersListPath(orgId: string, state: ListState): string {
  return `${base(orgId)}customers/?${toApiQuery(customerListSchema, state)}`;
}

// 검색 조건이 없을 때의 전체 건수(조건에 맞는 거래처가 없을 때의 「N곳 중 0곳」). 한 쪽에 한 행만 읽는다.
export function customersTotalPath(orgId: string): string {
  return `${base(orgId)}customers/?page_size=1`;
}

export function customersListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/customers`;
}

// 선택 모달의 읽기(8개씩, 사용 중인 거래처만). cursor는 서버가 준 값 그대로다.
export const customerPickerPageSize = 8;

export function customerPickerPath(orgId: string, view: { q: string; cursor: string | null }): string {
  const query = new URLSearchParams({ status: "ACTIVE", page_size: String(customerPickerPageSize) });
  if (view.q) query.set("q", view.q);
  if (view.cursor) query.set("cursor", view.cursor);
  return `${base(orgId)}customers/?${query.toString()}`;
}

// 서버가 받는 길이(backend customers/models.py)와 같다.
export const customerNameMaxLength = 200;
export const contactNameMaxLength = 100;
export const contactMemoMaxLength = 500;

export const requiredMessages = { name: "거래처 이름을 입력하세요" } as const;
export const nameTakenMessage = "이미 있는 거래처 이름입니다";

export function isBlankName(value: string): boolean {
  return value.trim() === "";
}

// 수정 대화상자가 보낼 본문: 바뀐 칸만 담는다. 바뀐 것이 없으면 null(저장을 누르면 보내지 않고 닫기만 한다).
export type CustomerInput = { name: string; contactName: string; contactMemo: string; isActive: boolean };
export type CustomerChange = { name?: string; contact_name?: string; contact_memo?: string; is_active?: boolean };

export function changedFields(row: Pick<CustomerRow, "name" | "contactName" | "contactMemo" | "isActive">, input: CustomerInput): CustomerChange | null {
  const body: CustomerChange = {};
  if (input.name.trim() !== row.name) body.name = input.name;
  if (input.contactName.trim() !== row.contactName) body.contact_name = input.contactName;
  if (input.contactMemo.trim() !== row.contactMemo) body.contact_memo = input.contactMemo;
  if (input.isActive !== row.isActive) body.is_active = input.isActive;
  return Object.keys(body).length > 0 ? body : null;
}

// 등록 본문: 이름은 필수, 나머지는 비어도 보낸다(서버는 빈 칸을 빈 문자열로 둔다).
export function createBody(input: CustomerInput): { name: string; contact_name: string; contact_memo: string } {
  return { name: input.name, contact_name: input.contactName, contact_memo: input.contactMemo };
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function customerLeaveSummary(mode: "create" | "edit", input: Pick<CustomerInput, "name" | "contactName">): string {
  const what = [input.name.trim(), input.contactName.trim()].filter(Boolean).join(" · ");
  return mode === "create" ? `입력 중인 거래처${what ? `(${what})` : ""}` : `고친 내용${what ? `(${what})` : ""}`;
}

// 목록의 빈 칸 표시: 담당자나 메모가 비면 「-」(text-muted)다.
export function isEmptyText(value: string): boolean {
  return value.trim() === "";
}
