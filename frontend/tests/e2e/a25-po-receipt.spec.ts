import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { ApiClient } from "./helpers/api";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// 2.0 I-7 (이슈 #98): 발주 -> 확정 -> 부분 입고 -> 잔량 종료(1440, 390). 발주와 확정은 API로 만들고(I-6 화면은 a24가 맡는다) 입고, 대사, 잔량 종료는 화면으로 한다.
// 백엔드 쪽(잔량 초과 409, 키 재생, 동시 입고, 취소 대 입고, 입고 합 = 원장 합)은 test_purchasing_receipt.py가 맡는다.
// 테스트가 만든 공급처는 끝에 사용 안 함으로 바꾸고, 입고로 늘어난 재고는 idleProducts 픽스처가 비운다(종결한 발주는 지울 수 없어 남는다).

function uniqueName(): string {
  return `E2E 입고 공급처 ${Date.now().toString(36)}`;
}

async function setup(warehouse: ApiClient, products: { id: string; sku: string }[]) {
  const name = uniqueName();
  const supplier = (await warehouse.registerSupplier(name)) as { id: string };
  const po = await warehouse.createOrderedPurchaseOrder(supplier.id, [
    { productId: products[0].id, quantity: 10, unitCost: 3300 },
    { productId: products[1].id, quantity: 6, unitCost: 4700 },
  ]);
  return { name, supplier, po };
}

// 발주 상세에서 [입고 등록]을 눌러 S04(발주에서 입고)로 간다.
async function openReceiving(page: Page, poId: string, poNo: string) {
  await page.goto(`${orgBase}/purchase-orders/${poId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(poNo);
  await page.getByRole("button", { name: "입고 등록" }).click();
  await page.waitForURL(new RegExp(`/receipts/new\\?purchase_order=${poId}$`));
  await expect(page.getByRole("heading", { level: 1, name: "입고 등록" })).toBeVisible();
  await expect(page.locator('[data-slot="po-receipt-origin"]')).toContainText(`발주 ${poNo}에서 입고`);
}

test("발주 -> 확정 -> 부분 입고 -> 잔량 종료(1440): 대사 표와 연결된 입고가 서버 값으로 바뀐다", async ({ pageAs, apiAs, idleProducts }) => {
  const warehouse = await apiAs("warehouse");
  const products = await idleProducts(2);
  const { name, supplier, po } = await setup(warehouse, products);
  const page = await pageAs("warehouse");
  try {
    // ---- S04: 발주 품목 선택(잔량 있는 품목만), 수량 기본값 = 잔량, 단가 기본값 = 발주 단가 ----
    await openReceiving(page, po.id, po.po_no);
    const select = page.getByRole("combobox", { name: /^발주 품목/ });
    await expect(select.locator("option")).toHaveCount(2);
    await expect(select.locator("option").first()).toContainText("잔량 10");
    const quantity = page.getByRole("textbox", { name: /수량/ });
    await expect(quantity).toHaveValue("10");
    await expect(page.getByRole("textbox", { name: /매입 단가/ })).toHaveValue("3,300");
    await expect(page.getByText("이 품목의 발주 잔량은 10개입니다(발주 10 · 입고 누계 0).")).toBeVisible();
    await expect(page.getByText("이 발주의 단가 3,300원이 채워졌습니다. 값을 바꿀 수 있고, 비우면 발주 단가를 씁니다.")).toBeVisible();

    // 잔량을 넘는 수량은 보내지 않는다(칸 아래 문장).
    await quantity.fill("11");
    await page.getByRole("button", { name: "입고 저장" }).click();
    await expect(page.getByText("발주 잔량 10개를 넘을 수 없습니다")).toBeVisible();
    expect((await warehouse.purchaseOrder(po.id)).lines[0].received_quantity).toBe(0);
    await expectNoHorizontalScroll(page);

    // ---- 부분 입고: 4개만 받는다 -> 발주 상세로 돌아가 서버 값으로 쓴 성공 알림 ----
    await quantity.fill("4");
    await page.getByRole("button", { name: "입고 저장" }).click();
    await page.waitForURL(new RegExp(`/purchase-orders/${po.id}$`));
    const note = page.locator('[data-slot="po-receipt-saved"]');
    await expect(note).toContainText(`${products[0].sku} 4개를 입고했습니다`);
    await expect(note).toContainText("이 품목의 잔량은 6개입니다. 발주는 일부 입고 상태입니다.");
    await expect(note).toBeFocused();

    // ---- 대사 표, 연결된 입고, 이력, 머리의 동작 ----
    const received = await warehouse.purchaseOrder(po.id);
    expect(received.status).toBe("PARTIALLY_RECEIVED");
    expect(received.lines.map((line) => [line.received_quantity, line.remaining_quantity])).toEqual([[4, 6], [0, 6]]);
    expect((await warehouse.balanceOf(products[0].id)).on_hand).toBe(4);
    await expect(page.locator('[data-status="ORDERED"]').first()).toBeVisible();
    await expect(page.getByText(/마지막 입고/)).toBeVisible();
    const first = page.locator('[data-slot="po-lines"] tbody tr').first();
    await expect(first).toContainText("4");
    await expect(first).toContainText("6");
    const linked = page.locator('[data-slot="po-receipts"] tbody tr');
    await expect(linked).toHaveCount(1);
    await expect(linked.first()).toContainText(received.receipts[0].receipt_no);
    await expect(linked.first()).toContainText("3,300원");
    await expect(page.locator('[data-slot="po-history"] tbody tr').first()).toContainText("입고");
    await expect(page.getByRole("button", { name: "잔량 종료" })).toBeVisible();
    await expect(page.getByRole("button", { name: "입고 등록" })).toBeVisible();
    await expect(page.getByRole("button", { name: "발주 취소" })).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    // ---- 목록(S15): 입고 진행은 다 찬 품목 수다(첫 품목은 4/10이라 0/2) ----
    await page.goto(`${orgBase}/purchase-orders?q=${encodeURIComponent(name)}`);
    await expect(page.locator("tbody tr").first()).toContainText("0/2 품목 입고");

    // ---- 잔량 종료: 입고분은 그대로 남고 대사가 닫힌 채 보인다 ----
    await page.goto(`${orgBase}/purchase-orders/${po.id}`);
    await page.getByRole("button", { name: "잔량 종료" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "잔량 종료" }).click();
    await expect(page.locator('[data-slot="po-terminal-note"]')).toContainText("남은 수량 12개는 입고하지 않습니다");
    await expect(page.locator('[data-slot="po-receipts"] tbody tr')).toHaveCount(1);
    await expect(page.getByRole("button", { name: "입고 등록" })).toHaveCount(0);
    const closed = await warehouse.purchaseOrder(po.id);
    expect(closed.status).toBe("CLOSED");
    expect(closed.lines[0].received_quantity).toBe(4);
    await expectNoHorizontalScroll(page);

    // 종결된 발주의 S04는 입고할 품목이 없다고 말한다.
    await page.goto(`${orgBase}/receipts/new?purchase_order=${po.id}`);
    await expect(page.getByText("입고할 품목이 남지 않았습니다")).toBeVisible();
    await expect(page.getByRole("button", { name: "입고 저장" })).toHaveCount(0);
  } finally {
    await warehouse.deactivateSupplier(supplier.id);
  }
});

test("390px: 발주에서 입고 -> 부분 입고 -> 잔량 종료가 하단 고정 바와 카드로 이어지고 가로 스크롤이 없다", async ({ pageAs, apiAs, idleProducts }) => {
  const warehouse = await apiAs("warehouse");
  const products = await idleProducts(2);
  const { supplier, po } = await setup(warehouse, products);
  const page = await pageAs("warehouse");
  await page.setViewportSize(mobileViewport);
  try {
    await openReceiving(page, po.id, po.po_no);
    const select = page.getByRole("combobox", { name: /^발주 품목/ });
    // 390px의 선택지는 SKU와 잔량만 보인다(SB-ERP-S04-390-from-po).
    await expect(select.locator("option").first()).toHaveText(`${products[0].sku} · 잔량 10`);
    await expect(page.getByText("이 발주의 단가가 채워졌습니다.")).toBeVisible();
    const save = page.getByRole("button", { name: "입고 저장" });
    const box = (await save.boundingBox())!;
    expect(box.y + box.height).toBeGreaterThan(mobileViewport.height - 120);
    await expectNoHorizontalScroll(page);
    await page.getByRole("textbox", { name: /수량/ }).fill("4");
    await save.click();
    await page.waitForURL(new RegExp(`/purchase-orders/${po.id}$`));
    await expect(page.locator('[data-slot="po-receipt-saved"]')).toContainText("이 품목의 잔량은 6개입니다");
    // 390px에는 연결된 입고 표가 없고 이력의 입고 행이 같은 정보를 준다.
    await expect(page.locator('[data-slot="po-receipts"]')).toBeHidden();
    await expect(page.locator('[data-slot="po-history"]')).toContainText(`${products[0].sku} 4개`);
    await expect(page.getByRole("button", { name: "입고 등록" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "잔량 종료" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "잔량 종료" }).click();
    await expect(page.locator('[data-slot="po-terminal-note"]')).toBeVisible();
    expect((await warehouse.purchaseOrder(po.id)).status).toBe("CLOSED");
    await expectNoHorizontalScroll(page);
  } finally {
    await warehouse.deactivateSupplier(supplier.id);
  }
});

test("영업 담당은 부분 입고된 발주를 읽기만 한다: 연결된 입고는 보이고 [입고 등록]이 없다", async ({ pageAs, apiAs, idleProducts }) => {
  const warehouse = await apiAs("warehouse");
  const products = await idleProducts(2);
  const { supplier, po } = await setup(warehouse, products);
  const warehousePage = await pageAs("warehouse");
  try {
    await openReceiving(warehousePage, po.id, po.po_no);
    await warehousePage.getByRole("textbox", { name: /수량/ }).fill("3");
    await warehousePage.getByRole("button", { name: "입고 저장" }).click();
    await warehousePage.waitForURL(new RegExp(`/purchase-orders/${po.id}$`));

    const sales = await pageAs("sales");
    await sales.goto(`${orgBase}/purchase-orders/${po.id}`);
    await expect(sales.locator('[data-slot="po-receipts"] tbody tr')).toHaveCount(1);
    await expect(sales.getByRole("button", { name: "입고 등록" })).toHaveCount(0);
    await expect(sales.getByRole("button", { name: "잔량 종료" })).toHaveCount(0);
    // 주소로 직접 연 S04는 403 접근 상태다.
    await sales.goto(`${orgBase}/receipts/new?purchase_order=${po.id}`);
    await expect(sales.getByText("입고 등록은 관리자와 창고 담당만 할 수 있습니다.")).toBeVisible();
  } finally {
    await warehouse.deactivateSupplier(supplier.id);
  }
});
