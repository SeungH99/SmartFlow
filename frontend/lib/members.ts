// ERP-S12 구성원 (1.0 기능 5, SB-ERP-S12-*): 목록의 주소 규칙, 요청 경로, 문구.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { toApiQuery, type ListSchema, type ListState } from "./list-query.ts";
import type { MemberRole } from "./erp.ts";

// 목록은 50행씩(SB-ERP-S12-1440 3번). 검색과 필터는 두지 않는다(구성원 수가 적다).
export const memberListSchema: ListSchema = {
  pageSize: 50,
  filters: {},
};

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// 서버 페이지와 브라우저가 같은 경로를 쓴다(한 목록에 한 키). 서버는 새로 추가한 순으로만 돌려준다.
export function membersListPath(orgId: string, state: ListState): string {
  return `${base(orgId)}members/?${toApiQuery(memberListSchema, state)}`;
}

export function membersListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/members`;
}

// 서버가 받는 길이(backend members/views.py)와 같다.
export const usernameMaxLength = 150;
export const nameMaxLength = 100;
export const departmentMaxLength = 100;

export const roleOptions: readonly { value: MemberRole; label: string }[] = [
  { value: "ADMIN", label: "관리자" },
  { value: "SALES", label: "영업 담당" },
  { value: "WAREHOUSE", label: "창고 담당" },
];

export const requiredMessages = {
  username: "아이디를 입력하세요",
  name: "이름을 입력하세요",
  role: "역할을 고르세요",
} as const;
export const usernameTakenMessage = "이미 쓰고 있는 아이디입니다";
export const usernameCharsMessage = "아이디는 영문, 숫자, @ . + - _ 만 쓸 수 있습니다";

// 서버가 받는 아이디 모양(Django의 UnicodeUsernameValidator와 같다: 글자, 숫자, @ . + - _).
export function isValidUsername(value: string): boolean {
  return /^[\w.@+-]+$/u.test(value.trim());
}

export function isBlank(value: string): boolean {
  return value.trim() === "";
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function memberLeaveSummary(input: { username: string; name: string }): string {
  const what = [input.name.trim(), input.username.trim()].filter(Boolean).join(" · ");
  return `입력 중인 구성원${what ? `(${what})` : ""}`;
}

// 구성원을 가리키는 말: 「김서연(seoyeon.kim)」(확인 대화상자의 제목).
export function memberLabel(member: { name: string; username: string }): string {
  return member.name === member.username ? member.username : `${member.name}(${member.username})`;
}
