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

// 판매 가능 칸: 숫자 뒤에 2.0 기능 3의 부족 캡션 「안전재고 n 미만」이 붙을 수 있다(시드 상품은 안전재고가 있다).
function availableText(value: number): RegExp {
  return new RegExp(`(^|\\D)${value}(안전재고 [\\d,]+ 미만)?$`);
}

export type Stock = { onHand: number; reserved: number; available: number };

// 재고 화면을 새로 열어 이 상품의 판매 가능, 실재고, 예약을 확인한다. 열 순서는 판매 가능 · 실재고 · 예약이다.
export async function expectStock(page: Page, product: Product, stock: Stock): Promise<Locator> {
  await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(product.sku)}`);
  const row = stockRow(page, product);
  await expect(row).toBeVisible();
  const cells = row.locator("td");
  await expect(cells.nth(1)).toHaveText(availableText(stock.available));
  await expect(cells.nth(2)).toHaveText(endsWithNumber(stock.onHand));
  await expect(cells.nth(3)).toHaveText(endsWithNumber(stock.reserved));
  if (stock.available === 0) await expect(cells.nth(1)).toContainText("판매 불가");
  return row;
}

// 이력 목록 한 줄의 글자를 공백 하나로 합쳐 비교하기 쉽게 만든다(스크린 리더용 숨김 글자 포함).
export function normalized(text: string | null): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

// ---- 키보드 ----

export const mobileViewport = { width: 390, height: 844 } as const;
export const desktopViewport = { width: 1440, height: 900 } as const;

// 지금 포커스가 있는 요소의 이름: aria-label이 있으면 그것, 없으면 보이는 글자.
export async function focusedName(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "";
    return (element.getAttribute("aria-label") ?? element.textContent ?? "").replace(/\s+/g, " ").trim();
  });
}

// Tab(또는 Shift+Tab)만 눌러 이름이 맞는 요소에 포커스를 옮긴다. 마우스도 focus()도 쓰지 않는다.
// 맞는 요소를 못 찾으면 어디까지 갔는지 보이도록 실패한다.
export async function tabTo(page: Page, name: string | RegExp, options: { back?: boolean; max?: number } = {}): Promise<void> {
  const max = options.max ?? 80;
  const key = options.back ? "Shift+Tab" : "Tab";
  const seen: string[] = [];
  for (let step = 0; step < max; step += 1) {
    const current = await focusedName(page);
    if (typeof name === "string" ? current === name : name.test(current)) return;
    seen.push(current);
    await page.keyboard.press(key);
  }
  throw new Error(`${key}를 ${max}번 눌러도 ${String(name)}에 닿지 못했습니다. 지나친 곳: ${seen.slice(0, 14).join(" > ")}`);
}

// Tab(또는 Shift+Tab)으로 로케이터가 가리키는 요소에 포커스를 옮긴다. 이름이 글자가 아닌 입력(콤보박스 등)에 쓴다.
export async function tabToLocator(page: Page, target: Locator, options: { back?: boolean; max?: number } = {}): Promise<void> {
  const max = options.max ?? 80;
  const key = options.back ? "Shift+Tab" : "Tab";
  for (let step = 0; step < max; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key}를 ${max}번 눌러도 ${target}에 닿지 못했습니다.`);
}

// 가로 스크롤이 생기지 않았는지(390px에서 화면이 잘리거나 넘치지 않는지) 확인한다.
// 좁은 화면의 배치는 하이드레이션 뒤에 그려진다(components/use-narrow.ts: 서버 렌더와 하이드레이션 동안은 "넓음").
// page.goto는 load 이벤트에서 돌아오고 하이드레이션은 그 뒤에 끝날 수 있다. 그 전의 넓은 배치를 재지 않게 넘침이 없어질 때까지 기다린다.
export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), {
      message: "가로 스크롤이 생기면 안 된다",
    })
    .toBeLessThanOrEqual(0);
}
