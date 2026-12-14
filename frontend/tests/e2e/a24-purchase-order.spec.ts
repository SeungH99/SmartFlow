import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-6 (이슈 #97): 공급처 등록 -> 발주 작성 -> 발주 확정(1440), 같은 흐름의 390px 카드와 하단 고정 바, 영업 담당의 읽기 전용.
// 공급처를 지우는 기능은 없고 발주 번호는 해마다 이어지므로 테스트가 만든 공급처는 끝에 사용 안 함으로, 발주는 취소해서 선택 칸과 대기 목록에 남지 않게 한다.
// API 쪽(전이 표, 채번, 키 재생, 격리, 동시성)은 백엔드 테스트가 맡는다.

function uniqueName(): string {
  return `E2E 공급처 ${Date.now().toString(36)}`;
}

// 품목 하나를 고른다(SKU 선택 모달, 390px는 전체 화면 시트). 모달은 처음 한 쪽만 읽으므로 SKU로 좁힌다.
async function addLine(page: Page, sku: string, quantity: string, cost: string) {
  await page.getByRole("button", { name: /^SKU 검색/ }).click();
  const picker = page.getByRole("dialog", { name: "SKU 선택" });
  await picker.getByRole("combobox", { name: "SKU 또는 상품명 검색" }).fill(sku);
  await expect(picker.getByRole("option")).toHaveCount(1);
  await expect(picker.getByRole("listbox")).not.toHaveAttribute("aria-busy", "true");
  await picker.getByRole("option").first().click();
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "품목 추가" }).click();
  const quantityBox = page.getByRole("textbox", { name: new RegExp(`^${sku} 수량|^수량`) }).first();
  await expect(quantityBox).toBeFocused();
  await quantityBox.fill(quantity);
  await page.getByRole("textbox", { name: new RegExp(`^${sku} 단가|^단가`) }).first().fill(cost);
}

test("공급처를 등록하고 발주를 작성해 확정하면 발주됨이 되고 이력에 남는다(1440)", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const name = uniqueName();
  const [first] = await warehouse.balances();
  const page = await pageAs("warehouse");
  let poId: string | null = null;
  try {
    // ---- 공급처(ERP-S14): 창고 담당의 업무 묶음에 발주, 기준 정보 묶음에 공급처가 있다 ----
    await page.goto(`${orgBase}/suppliers`);
    await expect(page.getByRole("heading", { level: 1, name: "공급처" })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "업무 메뉴" }).first();
    await expect(nav.getByRole("link", { name: "공급처" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "발주" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "상품" })).toHaveCount(0);

    const create = page.getByRole("button", { name: "공급처 등록" }).first();
    await create.click();
    const dialog = page.getByRole("dialog", { name: "공급처 등록" });
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "공급처 이름을 입력하세요" })).toBeVisible();
    await dialog.getByRole("textbox", { name: /^이름/ }).fill(name);
    await dialog.getByRole("textbox", { name: /^담당자/ }).fill("김담당");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("공급처를 등록했습니다")).toBeVisible();
    await expect(page.locator("tbody tr").first()).toContainText(name);
    expect(await warehouse.supplierByName(name)).not.toBeNull();

    // 같은 이름은 409: 알림과 칸 오류, 입력은 그대로다.
    await page.getByRole("button", { name: "공급처 등록" }).first().click();
    await dialog.getByRole("textbox", { name: /^이름/ }).fill(name);
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByText("이미 사용 중인 공급처 이름입니다")).toBeVisible();
    await expect(dialog.getByText("이미 있는 공급처 이름입니다")).toBeVisible();
    await dialog.getByRole("button", { name: "취소" }).click();
    await page.getByRole("alertdialog", { name: "저장하지 않은 입력을 버릴까요?" }).getByRole("button", { name: "입력 버리고 닫기" }).click();
    await expect(dialog).toBeHidden();

    // ---- 발주 작성(ERP-S16): 공급처 선택, 품목 추가, 단가, 예상 합계, 초안 저장 ----
    await page.goto(`${orgBase}/purchase-orders/new`);
    await expect(page.getByRole("heading", { level: 1, name: "발주 작성" })).toBeVisible();
    await page.getByRole("button", { name: "초안 저장" }).click();
    await expect(page.locator("p").filter({ hasText: /^공급처를 고르세요$/ })).toBeVisible();
    await expect(page.locator("p").filter({ hasText: /^품목을 하나 이상 추가하세요\.$/ })).toBeVisible();
    await page.getByRole("combobox", { name: /^공급처/ }).selectOption({ label: name });
    await addLine(page, first.product.sku, "12", "3300");
    await expect(page.locator('[data-slot="po-estimate"]')).toContainText("39,600원");
    await page.getByRole("button", { name: "초안 저장" }).click();
    await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
    poId = page.url().split("/").pop()!;
    await expect(page.getByRole("heading", { level: 1 })).toContainText("PO-");
    await expect(page.locator('[data-status="DRAFT"]').first()).toBeVisible();
    await expect(page.getByText(/저장됨 · 버전 1/)).toBeVisible();

    // ---- 확정: 승인 없이 바로 발주됨. 주 동작은 [발주 취소] 하나만 남고 이력에 작성과 발주 확정이 최근 순으로 있다 ----
    await page.getByRole("button", { name: "발주 확정" }).click();
    await expect(page.locator('[data-status="ORDERED"]').first()).toBeVisible();
    await expect(page.getByText("발주를 확정했습니다")).toBeVisible();
    await expect(page.getByRole("button", { name: "발주 취소" })).toBeVisible();
    await expect(page.getByRole("button", { name: "발주 확정" })).toHaveCount(0);
    await expect(page.locator('[data-slot="po-supplier"]')).toContainText(name);
    await expect(page.getByRole("columnheader", { name: "입고 누계" })).toBeVisible();
    await expect(page.getByText("아직 연결된 입고가 없습니다.")).toBeVisible();
    const history = page.locator('[data-slot="po-history"] tbody tr');
    await expect(history.nth(0)).toContainText("발주 확정");
    await expect(history.nth(1)).toContainText("작성");
    const saved = await warehouse.purchaseOrder(poId);
    expect(saved).toMatchObject({ status: "ORDERED", total_amount: 39600, supplier: { name } });
    await expectNoHorizontalScroll(page);

    // ---- 목록(ERP-S15): 발주됨 필터가 이 발주를 찾고 번호 링크가 상세로 간다 ----
    await page.goto(`${orgBase}/purchase-orders?q=${encodeURIComponent(name)}`);
    const row = page.locator("tbody tr").first();
    await expect(row).toContainText(saved.po_no);
    await expect(row).toContainText("0/1 품목 입고");
    await page.getByRole("radio", { name: "발주됨" }).click();
    await expect(page.locator("tbody tr").first()).toContainText(saved.po_no);
    await page.getByRole("radio", { name: "초안" }).click();
    await expect(page.getByText("조건에 맞는 발주가 없습니다")).toBeVisible();
  } finally {
    if (poId) {
      const po = await warehouse.purchaseOrder(poId).catch(() => null);
      if (po?.status === "ORDERED") await warehouse.cancelPurchaseOrder(po);
      else if (po?.status === "DRAFT") await warehouse.deletePurchaseOrderDraft(po);
    }
    const supplier = await warehouse.supplierByName(name);
    if (supplier) await warehouse.deactivateSupplier(supplier.id);
  }
});

test("390px: 발주 작성은 품목 카드와 하단 고정 바이고 확정까지 가로 스크롤이 없다", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const name = uniqueName();
  const [first] = await warehouse.balances();
  const supplier = (await warehouse.registerSupplier(name)) as { id: string };
  const page = await pageAs("warehouse");
  await page.setViewportSize(mobileViewport);
  let poId: string | null = null;
  try {
    await page.goto(`${orgBase}/purchase-orders`);
    await expect(page.getByRole("link", { name: "발주 만들기" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.goto(`${orgBase}/purchase-orders/new`);
    await page.getByRole("combobox", { name: /^공급처/ }).selectOption({ label: name });
    await addLine(page, first.product.sku, "5", "4,000");
    await expect(page.locator('[data-slot="po-lines-cards"] li')).toHaveCount(1);
    await expect(page.locator('[data-slot="po-estimate"]')).toContainText("20,000원");
    const save = page.getByRole("button", { name: "초안 저장" });
    // 주 동작은 하단 고정 바에 있다(화면 아래쪽, 본문을 가리지 않는다).
    const box = (await save.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(mobileViewport.height - 120);
    await expectNoHorizontalScroll(page);
    await save.click();
    await page.waitForURL(/\/purchase-orders\/[0-9a-f-]{36}$/);
    poId = page.url().split("/").pop()!;
    await page.getByRole("button", { name: "발주 확정" }).click();
    await expect(page.locator('[data-status="ORDERED"]').first()).toBeVisible();
    await expect(page.getByRole("button", { name: "발주 취소" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    expect((await warehouse.purchaseOrder(poId)).status).toBe("ORDERED");

    // 목록은 두 줄 행이고 번호 뒤 6자리가 링크다.
    await page.goto(`${orgBase}/purchase-orders?q=${encodeURIComponent(name)}`);
    await expect(page.locator("tbody tr").first()).toContainText("입고 0/1");
    await expectNoHorizontalScroll(page);
  } finally {
    if (poId) {
      const po = await warehouse.purchaseOrder(poId).catch(() => null);
      if (po?.status === "ORDERED") await warehouse.cancelPurchaseOrder(po);
    }
    await warehouse.deactivateSupplier(supplier.id);
  }
});

test("영업 담당은 공급처와 발주를 읽기만 한다: 항목은 보이고 쓰기 버튼이 없다", async ({ pageAs }) => {
  const page = await pageAs("sales");
  await page.goto(`${orgBase}/purchase-orders`);
  await expect(page.getByRole("heading", { level: 1, name: "발주" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "업무 메뉴" }).first();
  await expect(nav.getByRole("link", { name: "발주" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "공급처" })).toBeVisible();
  await expect(page.getByRole("link", { name: "발주 만들기" })).toHaveCount(0);
  await page.goto(`${orgBase}/suppliers`);
  await expect(page.getByRole("heading", { level: 1, name: "공급처" })).toBeVisible();
  await expect(page.getByRole("button", { name: "공급처 등록" })).toHaveCount(0);
  // 주소로 직접 연 발주 작성은 403 접근 상태다.
  await page.goto(`${orgBase}/purchase-orders/new`);
  await expect(page.getByText("발주 작성은 관리자와 창고 담당만 할 수 있습니다.")).toBeVisible();
});
