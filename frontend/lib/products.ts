// ERP-S10 상품 (1.0 기능 2, SB-ERP-S10-*): 목록의 주소 규칙, 요청 경로, 문구.
// Pure and erasable TypeScript: node --test imports it directly (relative imports with the .ts extension, no enum).

import { toApiQuery, type FilterSpec, type ListSchema, type ListState } from "./list-query.ts";
import type { ProductRow } from "./erp.ts";
import { formatCount } from "./format.ts";
import { stockLimit } from "./inventory.ts";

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

// 안전재고 칸(2.0 기능 3, SB-ERP-S10-1440-create 6번): 개수(정수), 비우거나 0이면 「사용 안 함」이다. 서버가 받는 길이(backend catalog/views.py)와 같다: 0 이상 stockLimit 이하.
export const safetyStockMessages = {
  invalid: `0 이상 ${formatCount(stockLimit)} 이하의 정수로 입력하세요.`,
  help: "판매 가능이 이 수량보다 작아지면 재고 화면과 대시보드에 「안전재고 n 미만」으로 알립니다. 0이면 알리지 않습니다(사용 안 함).",
  // 390px 시트(SB-ERP-S10-390)의 문구: 대시보드를 말하지 않는다.
  helpNarrow: "판매 가능이 이 수량보다 작아지면 재고 화면에 「안전재고 n 미만」으로 알립니다. 0이면 알리지 않습니다.",
} as const;

// 칸을 읽은 값. 비운 칸은 0(사용 안 함)이다. 숫자가 아니거나 상한을 넘으면 ok가 false다. 쉼표와 공백은 천 단위 표시로 보고 지운다.
export type SafetyStockCheck = { ok: true; value: number } | { ok: false; message: string };

export function readSafetyStock(text: string): SafetyStockCheck {
  const plain = text.replace(/[,\s]/gu, "");
  if (plain === "") return { ok: true, value: 0 };
  if (!/^\d{1,10}$/u.test(plain)) return { ok: false, message: safetyStockMessages.invalid };
  const value = Number(plain);
  return value > stockLimit ? { ok: false, message: safetyStockMessages.invalid } : { ok: true, value };
}

// 칸에 쓰는 글자: 0(사용 안 함)은 빈 칸이고 그 밖은 천 단위 쉼표가 붙는다.
export function safetyStockInputText(value: number | null | undefined): string {
  return value === null || value === undefined || value === 0 ? "" : formatCount(value);
}

// 수정 대화상자가 보낼 본문: 바뀐 칸만 담는다. 바뀐 것이 없으면 null(저장을 누르면 보내지 않고 닫기만 한다).
// 1.0 기능 7: `defaultPrice` is the reading of the 「기본 판매가」 field (null: empty, which clears the price; undefined: the field was not read, so it is left out).
// `defaultCost` is the same for the 「기본 매입가」 field.
// 2.0 기능 3: `safetyStock` is the reading of the 「안전재고」 field (an empty field reads 0; undefined: not read, so it is left out). A row from before the field counts as 0.
export type ProductChanges = { sku?: string; name?: string; default_price?: number | null; default_cost?: number | null; safety_stock?: number };

export function changedFields(
  row: Pick<ProductRow, "sku" | "name" | "hasHistory"> & { defaultPrice?: number | null; defaultCost?: number | null; safetyStock?: number },
  input: { sku: string; name: string; defaultPrice?: number | null; defaultCost?: number | null; safetyStock?: number },
): ProductChanges | null {
  const body: ProductChanges = {};
  // SKU가 잠겨 있으면 칸이 읽기 전용이라 바뀔 수 없고 보내지도 않는다. 대소문자와 공백만 다른 값은 같은 SKU다.
  if (!row.hasHistory && input.sku.replace(/\s+/gu, "").toUpperCase() !== row.sku) body.sku = input.sku;
  if (input.name.trim() !== row.name) body.name = input.name;
  if (input.defaultPrice !== undefined && input.defaultPrice !== (row.defaultPrice ?? null)) body.default_price = input.defaultPrice;
  if (input.defaultCost !== undefined && input.defaultCost !== (row.defaultCost ?? null)) body.default_cost = input.defaultCost;
  if (input.safetyStock !== undefined && input.safetyStock !== (row.safetyStock ?? 0)) body.safety_stock = input.safetyStock;
  return Object.keys(body).length > 0 ? body : null;
}

// 입력 폐기 확인(SB-09-1)의 「사라지는 것」.
export function productLeaveSummary(mode: "create" | "edit", input: { sku: string; name: string }): string {
  const sku = input.sku.trim();
  const name = input.name.trim();
  const what = [sku, name].filter(Boolean).join(" · ");
  return mode === "create" ? `입력 중인 상품(${what})` : `고친 내용(${what})`;
}
