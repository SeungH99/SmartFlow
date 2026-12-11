import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { desktopViewport, mobileViewport, orgBase } from "./helpers/ui";

// 이슈 #57(Decisions 147~150): SKU 선택 모달. 입고 등록(S04)과 주문 초안(S06)에서 콤보박스 대신 모달로 고른다.
// 재고를 바꾸지 않는다(입고와 주문 저장 없이 모달만 연다). 저장까지 가는 흐름은 a1-order-flow.spec.ts가 모달로 거친다.
// 모션은 기본 설정대로 줄여 둔다(0ms). 높이와 포커스는 모션과 관계없이 확인한다.

const triggerName = { receipt: /^SKU/, order: /^SKU 검색/ } as const;

function pickerOf(page: Page) {
  const dialog = page.getByRole("dialog", { name: "SKU 선택" });
  return {
    dialog,
    search: dialog.getByRole("combobox", { name: "SKU 또는 상품명 검색" }),
    listbox: dialog.getByRole("listbox", { includeHidden: true }),
    rows: dialog.getByRole("option"),
    filter: (name: string) => dialog.getByRole("radio", { name }),
    next: dialog.getByRole("button", { name: "다음" }),
    prev: dialog.getByRole("button", { name: "이전" }),
  };
}

// 이 검색이 끝나(250ms 뒤에 보내고 응답이 와서 aria-busy가 풀려) 목록이 새 글자의 결과가 될 때까지 기다린다.
async function settled(listbox: Locator) {
  await expect(listbox).not.toHaveAttribute("aria-busy", "true");
}

async function height(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, "요소가 화면에 있어야 한다").not.toBeNull();
  return Math.round(box!.height);
}

test("입고 등록: 칸이 모달을 열고, 포커스는 검색 칸에 가며, 목록은 숫자 없이 판매 상태 배지를 보이고, Esc가 포커스를 칸으로 돌린다", async ({ pageAs }) => {
  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(`${orgBase}/receipts/new`);
  const trigger = page.getByRole("button", { name: triggerName.receipt });
  const picker = pickerOf(page);

  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await trigger.click();
  await expect(picker.dialog).toBeVisible();
  await expect(picker.dialog.getByRole("heading", { name: "SKU 선택" })).toBeVisible();
  await expect(picker.dialog.getByText("입고할 상품을 고르세요.")).toBeVisible();
  // 열면 포커스는 제목이 아니라 검색 칸이다(Decisions 148).
  await expect(picker.search).toBeFocused();

  // 열 머리와 필터 라벨은 「판매 상태」다. 행에는 판매 가능이나 판매 불가 배지만 있고 수량 숫자는 없다(Decisions 111, 148).
  await expect(picker.dialog.getByRole("radiogroup", { name: "판매 상태" })).toBeVisible();
  await expect(picker.dialog.getByText("판매 상태", { exact: true }).first()).toBeVisible();
  await expect(picker.dialog.getByText("판매 가능 (참고)")).toHaveCount(0);
  const count = await picker.rows.count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(8);
  for (let index = 0; index < count; index += 1) {
    const row = picker.rows.nth(index);
    await expect(row.locator("[data-slot=status-badge]")).toHaveCount(1);
    await expect(row.locator(".num")).toHaveCount(0);
  }
  // 위쪽에 쪽 범위와 서버 시각, 아래에 총 개수와 이전 · 다음이 있다. 한 쪽뿐이면 둘 다 aria-disabled다.
  await expect(picker.dialog.getByText(/^1–\d+ \/ \d+개$/)).toBeVisible();
  await expect(picker.dialog.getByText(/\d\d-\d\d \d\d:\d\d 기준/)).toBeVisible();
  await expect(picker.dialog.getByText(/^총 \d+개$/)).toBeVisible();
  await expect(picker.prev).toHaveAttribute("aria-disabled", "true");
  // Playwright reads aria-disabled as disabled, so the DOM attribute says whether the button is really `disabled`.
  expect(await picker.prev.evaluate((button) => (button as HTMLButtonElement).disabled)).toBe(false);

  // Esc는 어디서든 닫고 포커스를 칸으로 돌린다. 고르지 않았으니 칸은 그대로다.
  await picker.filter("판매 가능").focus();
  await page.keyboard.press("Escape");
  await expect(picker.dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText("SKU를 검색해 선택하세요");
});

test("입고 등록: 키보드로 SKU 앞부분을 쳐서 고르고, 필터는 화살표로 바꾸며, 고르면 칸과 도움말에 이름과 현재 실재고가 보인다", async ({ pageAs, apiAs }) => {
  const balances = await (await apiAs("warehouse")).balances();
  const product = balances[balances.length - 1].product;
  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(`${orgBase}/receipts/new`);
  const trigger = page.getByRole("button", { name: triggerName.receipt });
  const picker = pickerOf(page);

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(picker.search).toBeFocused();

  // 판매 상태 필터(ToggleGroup): 한 번의 Tab 자리이고 ←→는 포커스만 옮기며 Enter나 Space가 고른다. 키보드로 바꾸면 포커스는 라디오에 남는다.
  const all = picker.filter("전체");
  await picker.search.focus();
  await page.keyboard.press("Tab");
  await expect(all).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(picker.filter("판매 가능")).toBeFocused();
  await expect(all).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(picker.filter("판매 가능")).toBeChecked();
  await expect(picker.filter("판매 가능")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(all).toBeFocused();
  await page.keyboard.press("Space");
  await expect(all).toBeChecked();

  // 상품명 일부로도 찾는다. 고른 SKU 앞부분으로 좁히고 Enter로 고른다.
  await picker.search.focus();
  await page.keyboard.type(product.sku);
  await settled(picker.listbox);
  await expect(picker.rows.filter({ hasText: product.sku }).first()).toBeVisible();
  for (let step = 0; step < 12; step += 1) {
    const active = await picker.search.getAttribute("aria-activedescendant");
    if (active && ((await page.locator(`[id="${active}"]`).textContent()) ?? "").includes(product.sku)) break;
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
  await expect(picker.dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText(product.sku);
  await expect(trigger).toContainText(product.name);
  await expect(page.getByText(/현재 실재고 [\d,]+개 · \d\d-\d\d \d\d:\d\d 기준/)).toBeVisible();
});

test("모달의 높이는 결과가 많든 없든 같고, 검색 0건과 필터 지우기가 목록 밖에서 말한다", async ({ pageAs }) => {
  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(`${orgBase}/receipts/new`);
  const picker = pickerOf(page);
  await page.getByRole("button", { name: triggerName.receipt }).click();
  await expect(picker.rows.first()).toBeVisible();
  const withRows = await height(picker.dialog);
  // 목록 영역은 머리 36px + 행 8개(60px) = 516px이다(Decisions 150).
  expect(await height(picker.dialog.locator(".overflow-y-auto"))).toBe(516);

  await picker.search.fill("ZZZ-없는-상품");
  const message = picker.dialog.getByText("「ZZZ-없는-상품」에 맞는 상품이 없습니다");
  await expect(message).toBeVisible();
  await expect(picker.dialog.getByRole("status").filter({ hasText: "「ZZZ-없는-상품」에 맞는 상품이 없습니다" })).toBeVisible();
  await expect(picker.rows).toHaveCount(0);
  expect(await height(picker.dialog)).toBe(withRows);
  expect(await height(picker.dialog.locator(".overflow-y-auto"))).toBe(516);

  // 필터까지 걸려 있어도 [검색어와 필터 지우기] 하나로 돌아오고, 포커스는 검색 칸이다.
  await picker.filter("판매 불가").click();
  await picker.dialog.getByRole("button", { name: "검색어와 필터 지우기" }).click();
  await expect(picker.search).toHaveValue("");
  await expect(picker.search).toBeFocused();
  await expect(picker.filter("전체")).toBeChecked();
  await expect(picker.rows.first()).toBeVisible();
  expect(await height(picker.dialog)).toBe(withRows);
});

test("마우스로 필터와 쪽 버튼을 누르면 포커스가 검색 칸으로 돌아오고, 끝의 이전 버튼은 aria-disabled로 포커스를 잃지 않는다", async ({ pageAs }) => {
  const page = await pageAs("warehouse");
  await page.setViewportSize(desktopViewport);
  await page.goto(`${orgBase}/receipts/new`);
  const picker = pickerOf(page);
  await page.getByRole("button", { name: triggerName.receipt }).click();
  await expect(picker.rows.first()).toBeVisible();

  await picker.filter("판매 가능").click();
  await expect(picker.filter("판매 가능")).toBeChecked();
  await expect(picker.search).toBeFocused();
  await settled(picker.listbox);
  for (const badge of await picker.dialog.locator("[data-slot=status-badge]").all()) await expect(badge).toHaveText("판매 가능");

  // 키보드로 끝 버튼에 가서 눌러도 포커스는 그 버튼에 남는다(disabled였다면 body로 사라진다).
  await picker.prev.focus();
  await page.keyboard.press("Enter");
  await expect(picker.prev).toBeFocused();
  await expect(picker.prev).toHaveAttribute("aria-disabled", "true");
  await expect(picker.dialog.getByText("1 / 1")).toBeVisible();
});

test("주문 초안: 모달 행에 판매 가능 (참고) 숫자가 있고, 이미 담은 상품은 이미 추가됨으로 고를 수 없다", async ({ pageAs, apiAs }) => {
  const balances = await (await apiAs("sales")).balances();
  const product = balances[0].product;
  const page = await pageAs("sales");
  await page.setViewportSize(desktopViewport);
  await page.goto(`${orgBase}/orders/new`);
  const trigger = page.getByRole("button", { name: triggerName.order });
  const picker = pickerOf(page);

  await trigger.click();
  await expect(picker.dialog.getByText("주문에 넣을 상품을 고르세요. 이미 넣은 상품은 고를 수 없습니다.")).toBeVisible();
  await expect(picker.dialog.getByText("판매 가능 (참고)")).toBeVisible();
  const first = picker.rows.first();
  await expect(first.locator(".num")).toHaveText(/^판매 가능 [\d,]+개$/);
  await expect(first.locator("[data-slot=status-badge]")).toHaveCount(0);
  // 0이어도 경고색이 아니다(Decisions 129, 150).
  await expect(picker.dialog.locator(".num.text-warning-text")).toHaveCount(0);

  await picker.search.fill(product.sku);
  await settled(picker.listbox);
  await picker.rows.filter({ hasText: product.sku }).first().click();
  await expect(picker.dialog).toBeHidden();
  await expect(trigger).toContainText(product.sku);
  // 고른 상품의 이름이 칸 아래에 있고, [품목 추가]로 줄이 된다.
  await page.getByRole("button", { name: "품목 추가" }).click();
  await expect(page.getByRole("textbox", { name: `1행 ${product.sku} 수량` })).toBeFocused();
  await expect(trigger).toContainText("SKU를 검색해 선택하세요");

  // 다시 열면 그 상품은 이미 추가됨이다. Enter로 골라도 닫히지 않고 이유를 말한다.
  await trigger.click();
  await picker.search.fill(product.sku);
  await settled(picker.listbox);
  const added = picker.rows.filter({ hasText: product.sku }).first();
  await expect(added).toHaveAttribute("aria-disabled", "true");
  await expect(added).toContainText("이미 추가됨");
  await expect(added.locator(".num")).toHaveCount(0);
  await expect(picker.search).toHaveAttribute("aria-activedescendant", (await added.getAttribute("id")) ?? "");
  await page.keyboard.press("Enter");
  await expect(picker.dialog).toBeVisible();
  await expect(picker.dialog.getByRole("status").filter({ hasText: "이미 추가된 상품입니다" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("390px: 전체 화면 시트가 열리고 안전 영역을 비우며, 필터는 44px, 키 안내는 없고, 가로로 넘치지 않는다", async ({ pageAs }) => {
  const page = await pageAs("sales");
  await page.setViewportSize(mobileViewport);
  await page.goto(`${orgBase}/orders/new`);
  const picker = pickerOf(page);
  await page.getByRole("button", { name: triggerName.order }).click();
  await expect(picker.dialog).toBeVisible();
  await expect(picker.search).toBeFocused();

  const box = await picker.dialog.boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: mobileViewport.width, height: mobileViewport.height });
  expect(await height(picker.filter("전체"))).toBeGreaterThanOrEqual(44);
  await expect(picker.dialog.getByText("↑↓ 이동 · Enter 선택 · Esc 닫기")).toBeHidden();
  await expect(picker.dialog.getByRole("button", { name: "닫기" })).toBeVisible();
  const overflow = await picker.dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await picker.dialog.getByRole("button", { name: "닫기" }).click();
  await expect(picker.dialog).toBeHidden();
  await expect(page.getByRole("button", { name: triggerName.order })).toBeFocused();
});
