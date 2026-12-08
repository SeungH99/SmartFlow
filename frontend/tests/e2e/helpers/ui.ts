import { expect, type Locator, type Page } from "@playwright/test";
import { accounts, demoPassword, orgAId, type Role } from "./env";
import type { Product } from "./api";

// 화면 조작과 확인에 쓰는 공통 헬퍼. 선택자는 접근성 이름(역할, 라벨)을 우선하고, 표 행만 data-product-id를 쓴다.

export const orgBase = `/o/${orgAId}`;
// 실재고와 예약의 감소를 화면은 유니코드 마이너스(U+2212)로 그린다.
export const minus = "\u2212";

// 로그인 화면에서 계정과 비밀번호를 입력해 로그인한다. 성공하면 조직 화면(/o/...)으로 이동한다.
export async function loginViaUi(page: Page, role: Role): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("계정").fill(accounts[role].username);
  // "비밀번호 보기" 버튼도 라벨에 걸리므로 역할을 지정한다.
  await page.getByRole("textbox", { name: "비밀번호" }).fill(demoPassword);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL(/\/o\/[^/]+\//);
}

// 재고 화면에서 이 상품의 행. SKU로 좁혀 연 목록에서 상품 id로 찾는다.
export function stockRow(page: Page, product: Product): Locator {
  return page.locator(`tr[data-product-id="${product.id}"]`);
}

// 숫자로 끝나는 칸 글자(판매 가능 0은 "판매 불가" 배지가 앞에 붙는다).
function endsWithNumber(value: number): RegExp {
  return new RegExp(`(^|\\D)${value}$`);
}

export type Stock = { onHand: number; reserved: number; available: number };

// 재고 화면을 새로 열어 이 상품의 판매 가능, 실재고, 예약을 확인한다. 열 순서는 판매 가능 · 실재고 · 예약이다.
export async function expectStock(page: Page, product: Product, stock: Stock): Promise<Locator> {
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  const row = stockRow(page, product);
  await expect(row).toBeVisible();
  const cells = row.locator("td");
  await expect(cells.nth(1)).toHaveText(endsWithNumber(stock.available));
  await expect(cells.nth(2)).toHaveText(endsWithNumber(stock.onHand));
  await expect(cells.nth(3)).toHaveText(endsWithNumber(stock.reserved));
  if (stock.available === 0) await expect(cells.nth(1)).toContainText("판매 불가");
  return row;
}

// 이력 목록 한 줄의 글자를 공백 하나로 합쳐 비교하기 쉽게 만든다(스크린 리더용 숨김 글자 포함).
export function normalized(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}
