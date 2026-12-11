// ERP-S10 상품 (1.0 기능 2, SB-ERP-S10-*): 목록의 주소 규칙, 요청 경로, 문구.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { toApiQuery, type FilterSpec, type ListSchema, type ListState } from "./list-query.ts";
import type { ProductRow } from "./erp.ts";

// 목록은 50행씩(SB-ERP-S10-1440 4번). 검색(q)은 SKU 앞부분 또는 상품명이고, 상태는 전체 · 사용 · 사용 안 함이다.
// "ALL"은 API에 보내지 않는다(없으면 전체).
export const productStatusFilter: FilterSpec = {
  allowed: ["ALL", "ACTIVE", "INACTIVE"],
  fallback: "ALL",
  omitFromApi: ["ALL"],
};

export const productListSchema: ListSchema = {
  pageSize: 50,
  search: "q",
  filters: { status: productStatusFilter },
};

export const productStatusOptions = [
  { value: "ALL", label: "전체" },
  { value: "ACTIVE", label: "사용" },
  { value: "INACTIVE", label: "사용 안 함" },
] as const;

export function productStatusLabel(status: string | undefined): string | undefined {
  return productStatusOptions.find((option) => option.value === status && option.value !== "ALL")?.label;
}

function base(orgId: string): string {
  return `/api/v1/organizations/${encodeURIComponent(orgId)}/`;
}

// 서버 페이지와 브라우저가 같은 경로를 쓴다(한 목록에 한 키). 등록한 상품이 맨 위에 보이도록 최신 등록순이다(ordering=newest).
export function productsListPath(orgId: string, state: ListState): string {
  return `${base(orgId)}products/?${toApiQuery(productListSchema, state)}&ordering=newest`;
}

// 필터 없는 전체 건수(조건에 맞는 상품이 없을 때의 「N개 중 0개」). 한 쪽에 한 행만 읽는다.
export function productsTotalPath(orgId: string): string {
  return `${base(orgId)}products/?page_size=1&ordering=newest`;
}

export function productsListHref(orgId: string): string {
  return `/o/${encodeURIComponent(orgId)}/products`;
}

// 등록일: 목록 시각(MM-DD HH:mm)이 아니라 날짜만 쓴다. 1440px는 YYYY-MM-DD, 390px는 MM-DD(SB-ERP-S10-390 둘째 줄 「등록 11-18」).
export function registrationDate(createdAt: string, short = false): string | null {
  const parsed = Date.parse(createdAt);
  if (Number.isNaN(parsed)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(parsed));
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return short ? `${value("month")}-${value("day")}` : `${value("year")}-${value("month")}-${value("day")}`;
}

// 서버가 받는 길이(backend catalog/views.py)와 같다.
export const skuMaxLength = 64;
export const productNameMaxLength = 200;

// 저장할 때 서버가 하는 정규화를 보이는 쪽에서 미리 하지 않는다(SB-ERP-S10-1440-create 2번: 입력하는 동안 대문자로 바꿔 보이지 않는다).
// 비었는지만 본다: 모든 공백을 지운 SKU, 앞뒤 공백을 자른 이름.
export function isBlankSku(value: string): boolean {
  return value.replace(/\s+/gu, "") === "";
}

export function isBlankName(value: string): boolean {
  return value.trim() === "";
}

export const requiredMessages = { sku: "SKU를 입력하세요", name: "상품명을 입력하세요" } as const;

// 수정 대화상자가 보낼 본문: 바뀐 칸만 담는다. 바뀐 것이 없으면 null(저장을 누르면 보내지 않고 닫기만 한다).
// 1.0 기능 7: `defaultPrice` is the reading of the 「기본 판매가」 field (null: empty, which clears the price; undefined: the field was not read, so it is left out).
// `defaultCost` is the same for the 「기본 매입가」 field.
export function changedFields(
  row: Pick<ProductRow, "sku" | "name" | "hasHistory"> & { defaultPrice?: number | null; defaultCost?: number | null },
  input: { sku: string; name: string; defaultPrice?: number | null; defaultCost?: number | null },
): { sku?: string; name?: string; default_price?: number | null; default_cost?: number | null } | null {
  const body: { sku?: string; name?: string; default_price?: number | null; default_cost?: number | null } = {};
  // SKU가 잠겨 있으면 칸이 읽기 전용이라 바뀔 수 없고 보내지도 않는다. 대소문자와 공백만 다른 값은 같은 SKU다.
  if (!row.hasHistory && input.sku.replace(/\s+/gu, "").toUpperCase() !== row.sku) body.sku = input.sku;
  if (input.name.trim() !== row.name) body.name = input.name;
  if (input.defaultPrice !== undefined && input.defaultPrice !== (row.defaultPrice ?? null)) body.default_price = input.defaultPrice;
  if (input.defaultCost !== undefined && input.defaultCost !== (row.defaultCost ?? null)) body.default_cost = input.defaultCost;
  return Object.keys(body).length > 0 ? body : null;
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function productLeaveSummary(mode: "create" | "edit", input: { sku: string; name: string }): string {
  const sku = input.sku.trim();
  const name = input.name.trim();
  const what = [sku, name].filter(Boolean).join(" · ");
  return mode === "create" ? `입력 중인 상품(${what})` : `고친 내용(${what})`;
}
