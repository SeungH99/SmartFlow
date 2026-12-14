import { expect, test } from "./fixtures";
import { stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, mobileViewport, orgBase, stockRow } from "./helpers/ui";

// 2.0 I-2 (이슈 #93): 안전재고와 재고 부족 알림. S10 상품 대화상자의 「안전재고」 칸과 목록 열 -> S03 재고 표의 부족 캡션 「안전재고 n 미만」과 [부족] 토글(low_stock=1)
// -> S09 대시보드의 「재고 부족」 영역(판매 가능 1 이상만, 판매 불가와 겹치지 않음, 역할별 순서) -> 390px. 숫자는 서버가 센 값이라 API 응답과 맞대어 본다.
// 거래 이력이 없는 idleProducts 상품에 입고와 안전재고를 정하고 끝에 0으로 되돌린다. 경계와 조직 격리, 키 재생은 백엔드 테스트가 맡는다.

const count = (value: number) => value.toLocaleString("ko-KR");

test("A21: 안전재고 칸으로 정하고 재고 표 캡션과 [부족] 토글, 대시보드 영역에 서버 값 그대로 나온다(1440)", async ({ pageAs, apiAs, idleProducts }, testInfo) => {
  const [low, equal, none] = await idleProducts(3);
  const [admin, warehouse] = [await apiAs("admin"), await apiAs("warehouse")];
  const sku = `E2E-SAFE-${Date.now().toString(36).toUpperCase()}`;
  try {
    await stockUp(warehouse, [low], 1);
    await stockUp(warehouse, [equal], 4);
    // 부족(판매 가능 1 < 50), 같음(4 == 4: 부족 아님), 판매 가능 0이고 안전재고 5(부족, 판매 불가이기도 하다).
    await admin.updateProduct(low.id, { safety_stock: 50 });
    await admin.updateProduct(equal.id, { safety_stock: 4 });
    await admin.updateProduct(none.id, { safety_stock: 5 });

    // ---- S10: 등록 대화상자의 칸, 도움말, 목록 열 ----
    const page = await pageAs("admin");
    await page.goto(`${orgBase}/products`);
    await expect(page.getByRole("columnheader", { name: "안전재고" })).toBeVisible();
    await page.getByRole("button", { name: "상품 등록" }).click();
    const dialog = page.getByRole("dialog", { name: "상품 등록" });
    const field = dialog.getByRole("textbox", { name: /^안전재고/ });
    await expect(dialog.getByText("(선택) · 개")).toBeVisible();
    await expect(
      dialog.getByText("판매 가능이 이 수량보다 작아지면 재고 화면과 대시보드에 「안전재고 n 미만」으로 알립니다. 0이면 알리지 않습니다(사용 안 함)."),
    ).toBeVisible();
    await expect(field).toHaveValue("");
    await dialog.getByRole("textbox", { name: /^SKU/ }).fill(sku);
    await dialog.getByRole("textbox", { name: /^상품명/ }).fill("안전재고 시험 상품");
    // 틀린 값은 서버에 보내지 않고 칸 아래 문구가 알린다.
    await field.fill("12.5");
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "0 이상 2,147,483,647 이하의 정수로 입력하세요." })).toBeVisible();
    await expect(field).toBeFocused();
    expect(await admin.productBySku(sku)).toBeNull();
    await field.fill("1500");
    await field.blur();
    await expect(field).toHaveValue("1,500");
    await page.screenshot({ path: testInfo.outputPath("products-create-1440.png") });
    await dialog.getByRole("button", { name: "등록" }).click();
    await expect(dialog).toBeHidden();
    const row = page.locator("tbody tr").first();
    await expect(row).toContainText(sku);
    // 안전재고 열: 매입가 오른쪽, 숫자만이다.
    await expect(row.locator("td").nth(5)).toHaveText("1,500");
    expect((await admin.productBySku(sku))!.safety_stock).toBe(1500);

    // 수정: 저장된 값으로 열리고 0으로 바꾸면 「-」(사용 안 함)이다.
    await row.getByRole("link", { name: "안전재고 시험 상품" }).click();
    const edit = page.getByRole("dialog", { name: "상품 수정" });
    await expect(edit.getByRole("textbox", { name: /^안전재고/ })).toHaveValue("1,500");
    await edit.getByRole("textbox", { name: /^안전재고/ }).fill("");
    await edit.getByRole("button", { name: "저장" }).click();
    await expect(edit).toBeHidden();
    await expect(page.locator("tbody tr").first().locator("td").nth(5)).toHaveText("-");
    expect((await admin.productBySku(sku))!.safety_stock).toBe(0);
    // 이력 없는 시험 상품은 지운다(수정 대화상자의 삭제).
    await admin.deleteProduct((await admin.productBySku(sku))!.id);

    // ---- S03: 캡션과 [부족] 토글 ----
    await page.goto(`${orgBase}/inventory`);
    await expect(page.getByRole("heading", { level: 1, name: "재고" })).toBeVisible();
    const toggle = page.getByRole("button", { name: "부족" });
    await expect(page.getByText("안전재고", { exact: true })).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(page).toHaveURL(/\?low_stock=1$/);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const lowRow = stockRow(page, low);
    await expect(lowRow).toBeVisible();
    await expect(lowRow.locator("[data-slot=low-stock-caption]")).toHaveText("안전재고 50 미만");
    // 판매 가능 0이어도 부족이면 목록에 있고 판매 불가 배지, 0, 캡션이 함께 있다.
    const noneRow = stockRow(page, none);
    await expect(noneRow).toContainText("판매 불가");
    await expect(noneRow.locator("[data-slot=low-stock-caption]")).toHaveText("안전재고 5 미만");
    // 판매 가능 == 안전재고는 부족이 아니다.
    await expect(stockRow(page, equal)).toHaveCount(0);
    const serverLow = (await admin.balances()).filter((balance) => balance.is_low_stock);
    expect(serverLow.map((balance) => balance.product.id)).toEqual(expect.arrayContaining([low.id, none.id]));
    await expect(page.getByRole("status").filter({ hasText: "기준" })).toContainText(`부족 ${count(serverLow.length)}개`);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath("inventory-low-1440.png"), fullPage: true });

    // 재고 상태 필터와 AND: 판매 가능 1 이상만 남기면 판매 불가인 상품이 빠진다.
    await page.getByRole("radio", { name: "판매 가능" }).click();
    await expect(page).toHaveURL(/stock_state=AVAILABLE/);
    await expect(page).toHaveURL(/low_stock=1/);
    await expect(stockRow(page, none)).toHaveCount(0);
    await expect(stockRow(page, low)).toBeVisible();
    // 같은 토글을 다시 누르면 꺼진다.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(page).not.toHaveURL(/low_stock/);
    // 캡션은 토글과 상관없이 부족한 행마다 있다.
    await page.goto(`${orgBase}/inventory?sku=${encodeURIComponent(low.sku)}`);
    await expect(stockRow(page, low).locator("[data-slot=low-stock-caption]")).toBeVisible();

    // ---- S09: 재고 부족 영역(ADMIN: 승인 대기 -> 출고 대기 -> 재고 부족 -> 판매 불가 -> 초안 주문) ----
    const server = await admin.dashboard(30);
    await page.goto(`${orgBase}/dashboard`);
    const areaHeadings = page.locator("[data-area] h2");
    // 2.0 I-8: 관리자는 맨 앞에 「승인 대기」 영역이 더 있다(승인 기준이 없는 조직도 영역은 있고 비어 있다).
    await expect(areaHeadings.nth(0)).toContainText("승인 대기");
    await expect(areaHeadings.nth(1)).toContainText("출고 대기");
    await expect(areaHeadings.nth(2)).toContainText("재고 부족");
    await expect(areaHeadings.nth(3)).toContainText("판매 불가");
    await expect(areaHeadings.nth(4)).toContainText("초안 주문");
    await expect(areaHeadings.nth(2)).toContainText(`${count(server.areas.low_stock.count)}개`);
    const area = page.locator("[data-area=lowStock]");
    await expect(area.getByRole("columnheader")).toHaveText(["상품", "판매 가능", "안전재고"]);
    // 판매 가능이 적은 순이고 판매 가능 0은 이 영역이 아니라 「판매 불가」가 맡는다: 안전재고가 있는데 0인 상품은 이 영역에 없다.
    const lowAreaRows = server.areas.low_stock.rows as { product: { id: string; sku: string }; available: number; safety_stock: number }[];
    expect(lowAreaRows.every((item) => item.available >= 1 && item.available < item.safety_stock)).toBe(true);
    expect(lowAreaRows.map((item) => item.product.id)).not.toContain(none.id);
    expect(lowAreaRows.map((item) => item.product.id)).toContain(low.id);
    await expect(area.getByRole("link", { name: low.name })).toBeVisible();
    await expect(area.locator("tbody tr").first().locator("td").nth(1)).toHaveText(String(lowAreaRows[0].available));
    await page.screenshot({ path: testInfo.outputPath("dashboard-low-1440.png"), fullPage: true });
    // 「재고 부족 전체 보기」는 [부족] 토글이 켜지고 판매 가능 1 이상으로 좁힌 재고 목록으로 간다(영역 건수와 같은 행, 판매 가능 0은 판매 불가 영역).
    await area.getByRole("link", { name: "재고 부족 전체 보기" }).click();
    await expect(page).toHaveURL(/\/inventory\?stock_state=AVAILABLE&low_stock=1$/);
    await expect(page.getByRole("button", { name: "부족" })).toHaveAttribute("aria-pressed", "true");

    // ---- 창고 담당과 영업 담당은 같은 영역을 역할별 순서로 본다 ----
    const warehousePage = await pageAs("warehouse");
    await warehousePage.goto(`${orgBase}/dashboard`);
    const warehouseHeadings = warehousePage.locator("[data-area] h2");
    await expect(warehouseHeadings.nth(0)).toContainText("출고 대기");
    await expect(warehouseHeadings.nth(1)).toContainText("재고 부족");
    await expect(warehouseHeadings.nth(2)).toContainText("판매 불가");
    await expect(warehouseHeadings).toHaveCount(3);
    const salesPage = await pageAs("sales");
    await salesPage.goto(`${orgBase}/dashboard`);
    const salesHeadings = salesPage.locator("[data-area] h2");
    await expect(salesHeadings.nth(0)).toContainText("판매 불가");
    await expect(salesHeadings.nth(1)).toContainText("재고 부족");
    await expect(salesHeadings.nth(2)).toContainText("초안 주문");
  } finally {
    for (const product of [low, equal, none]) await admin.updateProduct(product.id, { safety_stock: 0 });
    const leftover = await admin.productBySku(sku);
    if (leftover) await admin.deleteProduct(leftover.id);
  }
});

test("A21: 390px에서 안전재고 칸(시트), 재고 행의 캡션, [부족] 토글, 대시보드 두 줄 행이 가로 스크롤 없이 보인다", async ({ pageAs, apiAs, idleProducts }, testInfo) => {
  const [low] = await idleProducts(1);
  const [admin, warehouse] = [await apiAs("admin"), await apiAs("warehouse")];
  try {
    await stockUp(warehouse, [low], 3);
    await admin.updateProduct(low.id, { safety_stock: 1500 });

    // ---- S10 시트: 안전재고 칸과 390px 도움말(대시보드를 말하지 않는다) ----
    const adminPage = await pageAs("admin");
    await adminPage.setViewportSize(mobileViewport);
    await adminPage.goto(`${orgBase}/products`);
    await adminPage.getByRole("button", { name: "상품 등록" }).click();
    const sheet = adminPage.getByRole("dialog", { name: "상품 등록" });
    await expect(sheet.getByRole("textbox", { name: /^안전재고/ })).toBeVisible();
    await expect(sheet.getByText("판매 가능이 이 수량보다 작아지면 재고 화면에 「안전재고 n 미만」으로 알립니다. 0이면 알리지 않습니다.")).toBeVisible();
    await sheet.getByRole("textbox", { name: /^안전재고/ }).scrollIntoViewIfNeeded();
    await adminPage.screenshot({ path: testInfo.outputPath("products-sheet-390.png") });
    await sheet.getByRole("button", { name: "취소" }).click();
    // 390px 목록은 안전재고 열을 숨긴다.
    await expect(adminPage.getByRole("columnheader", { name: "안전재고" })).toBeHidden();
    await expectNoHorizontalScroll(adminPage);

    // ---- S03: 영업 담당(읽기 전용 역할)도 캡션과 토글을 본다 ----
    const page = await pageAs("sales");
    await page.setViewportSize(mobileViewport);
    await page.goto(`${orgBase}/inventory?low_stock=1`);
    const toggle = page.getByRole("button", { name: "부족" });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const row = stockRow(page, low);
    await expect(row).toBeVisible();
    const caption = row.locator("[data-slot=low-stock-caption]");
    await expect(caption).toHaveText("안전재고 1,500 미만");
    // 캡션은 판매 가능 숫자 아래에 있고 숫자보다 작다(13px < 16px).
    const [numberBox, captionBox] = await Promise.all([row.locator("[data-slot=quantity]").first().boundingBox(), caption.boundingBox()]);
    expect(captionBox!.y).toBeGreaterThan(numberBox!.y);
    const sizes = await Promise.all([
      row.locator("[data-slot=quantity]").first().evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
      caption.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
    ]);
    expect(sizes[1]).toBeLessThan(sizes[0]);
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(38);
    await expectNoHorizontalScroll(page);
    const tableOverflow = await page.locator("[data-slot=stock-list] [role=region]").first().evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(tableOverflow).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath("inventory-low-390.png"), fullPage: true });

    // ---- S09: 두 줄 행(오른쪽에 판매 가능, 그 아래 「안전재고 n」) ----
    await page.goto(`${orgBase}/dashboard`);
    const headings = page.locator("[data-area] h2");
    await expect(headings.nth(0)).toContainText("판매 불가");
    await expect(headings.nth(1)).toContainText("재고 부족");
    const area = page.locator("[data-area=lowStock]");
    await expect(area.getByRole("link", { name: low.name })).toBeVisible();
    const lowCell = area.locator("tr", { has: page.getByRole("link", { name: low.name }) }).locator("td").last();
    await expect(lowCell).toContainText("3");
    await expect(lowCell).toContainText("안전재고 1,500");
    await expect(area.getByRole("link", { name: "재고 부족 전체 보기" })).toHaveAttribute("href", `${orgBase}/inventory?stock_state=AVAILABLE&low_stock=1`);
    await expectNoHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath("dashboard-low-390.png"), fullPage: true });
  } finally {
    await admin.updateProduct(low.id, { safety_stock: 0 });
  }
});
