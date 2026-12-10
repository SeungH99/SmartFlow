import { expect, test } from "./fixtures";
import { confirmedOrder, stockUp } from "./helpers/data";
import { expectNoHorizontalScroll, mobileViewport, orgBase } from "./helpers/ui";

// A18 (1.0 기능 6 대시보드, ERP-S09): 첫 화면, KPI, 추세 그래프(툴팁, 키보드, 표 보기), 90일, 창고 담당의 수량 화면, 390px.
// 화면의 숫자는 서버(GET dashboard/)가 센 값 그대로여야 하므로 API 응답과 맞대어 본다. 거래는 오늘 한 건을 직접 만든다
// (CI의 시드에는 거래 이력이 없다).

const won = (value: number) => `${value.toLocaleString("ko-KR")}원`;
const count = (value: number) => value.toLocaleString("ko-KR");

test("A18: 로그인하면 대시보드가 열리고 KPI, 그래프 툴팁, 표 보기, 90일이 서버 값과 같다", async ({ pageAs, apiAs, idleProducts }, testInfo) => {
  const [product] = await idleProducts(1);
  const [sales, warehouse, admin] = [await apiAs("sales"), await apiAs("warehouse"), await apiAs("admin")];
  await stockUp(warehouse, [product], 3);
  await warehouse.ship(await confirmedOrder(sales, [{ productId: product.id, quantity: 2 }]));
  const server30 = await admin.dashboard(30);
  const server90 = await admin.dashboard(90);

  const page = await pageAs("admin", { via: "ui" });
  await expect(page).toHaveURL(new RegExp(`${orgBase}/dashboard$`));
  await expect(page.getByRole("heading", { level: 1, name: "대시보드" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "업무 메뉴" }).first();
  await expect(nav.getByRole("link", { name: "대시보드" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 2, name: "일별 매출과 매입" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  // KPI 세 칸: 서버가 센 값 그대로.
  const kpis = page.locator("[data-slot=kpi]");
  await expect(kpis).toHaveCount(3);
  await expect(kpis.nth(0)).toContainText(won(server30.metrics.revenue.value));
  await expect(kpis.nth(1)).toContainText(won(server30.metrics.purchases.value));
  await expect(kpis.nth(2)).toContainText(`${count(server30.metrics.shipped_orders.value)}건`);
  expect(server30.metrics.revenue.value).toBeGreaterThanOrEqual(2000);

  // 그래프: 선 두 개가 그려지고 범례에 이름이 있다.
  const chart = page.locator("[data-slot=trend-chart]");
  await expect(chart.locator("path.recharts-line-curve")).toHaveCount(2);
  await expect(chart.getByRole("listitem")).toHaveText(["매출", "매입"]);
  await page.screenshot({ path: testInfo.outputPath("dashboard-1440.png"), fullPage: true });

  // 툴팁: 오늘 구간 위에 마우스를 올리면 그 구간의 날짜와 서버 값이 그대로 나온다.
  const last = server30.trend.buckets.at(-1)!;
  const box = (await chart.locator(".recharts-wrapper").boundingBox())!;
  await page.mouse.move(box.x + box.width - 72 - 2, box.y + box.height / 2);
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(won(last.revenue as number));
  await expect(tooltip).toContainText(won(last.purchases as number));
  await expect(tooltip).toContainText(String(last.start).slice(5));
  await page.screenshot({ path: testInfo.outputPath("dashboard-1440-tooltip.png") });

  // 키보드: 그래프에 포커스하고 방향키로 구간을 옮기면 같은 툴팁이 나온다.
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();
  await chart.locator("svg.recharts-surface").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(tooltip).toBeVisible();

  // 표 보기: 같은 데이터를 날짜가 최근인 쪽이 위인 표로 본다. 기간은 그대로다.
  await page.getByRole("radio", { name: "표" }).click();
  const table = page.getByRole("region", { name: "일별 매출과 매입 표" });
  const firstRow = table.getByRole("row").nth(1);
  await expect(firstRow).toContainText(won(last.revenue as number));
  await expect(firstRow).toContainText(won(last.purchases as number));
  await expect(table.getByRole("row")).toHaveCount(31);
  await page.screenshot({ path: testInfo.outputPath("dashboard-1440-table.png") });

  // 90일: 주소가 바뀌고 제목이 주별이며 구간이 13개다. KPI는 90일 합계다.
  await page.getByRole("radio", { name: "최근 90일" }).click();
  await expect(page).toHaveURL(/\?period=90$/);
  await expect(page.getByRole("heading", { level: 2, name: "주별 매출과 매입" })).toBeVisible();
  await expect(kpis.nth(0)).toContainText(won(server90.metrics.revenue.value));
  await expect(page.getByRole("region", { name: "주별 매출과 매입 표" }).getByRole("row")).toHaveCount(14);
  await page.getByRole("radio", { name: "그래프" }).click();
  await expect(chart.locator("path.recharts-line-curve")).toHaveCount(2);

  // 뒤로 가기는 30일로 되돌린다.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${orgBase}/dashboard$`));
  await expect(page.getByRole("heading", { level: 2, name: "일별 매출과 매입" })).toBeVisible();

  // 할 일 표: 영역 제목의 건수는 서버가 센 값이고 판매 불가 행은 재고 화면의 그 SKU로 간다.
  const areas = page.getByRole("heading", { level: 2 });
  await expect(areas.filter({ hasText: "출고 대기" })).toContainText(`${count(server30.areas.awaiting_ship.count)}건`);
  await expect(areas.filter({ hasText: "판매 불가" })).toContainText(`${count(server30.areas.out_of_stock.count)}개`);
  await expect(areas.filter({ hasText: "초안 주문" })).toContainText(`${count(server30.areas.drafts.count)}건`);
});

test("A18: 창고 담당은 같은 화면에서 수량을 보고 응답에 금액 키가 없다", async ({ pageAs, apiAs }) => {
  const warehouse = await apiAs("warehouse");
  const server = await warehouse.dashboard(30);
  const keys = JSON.stringify(server);
  for (const key of ["revenue", "purchases", "excluded", "unit_price", "amount"]) expect(keys).not.toContain(key);
  expect(Object.keys(server.metrics).sort()).toEqual(["received_quantity", "shipped_orders", "shipped_quantity"]);

  const page = await pageAs("warehouse", { via: "ui" });
  await expect(page).toHaveURL(new RegExp(`${orgBase}/dashboard$`));
  const kpis = page.locator("[data-slot=kpi]");
  await expect(kpis).toHaveCount(3);
  await expect(kpis.nth(0)).toContainText("출고 수량");
  await expect(kpis.nth(0)).toContainText(`${count(server.metrics.shipped_quantity.value)}개`);
  await expect(kpis.nth(1)).toContainText("입고 수량");
  await expect(page.getByRole("heading", { level: 2, name: "일별 출고 수량과 입고 수량" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "상품별 출고 수량 상위 5" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "초안 주문" })).toHaveCount(0);
  // 화면 어디에도 원 단위 금액이 없다.
  await expect(page.locator("main").getByText(/\d원/)).toHaveCount(0);
});

test("A18: 390px에서 KPI는 한 열이고 그래프 높이는 200px이며 가로 스크롤이 없다", async ({ pageAs }, testInfo) => {
  const page = await pageAs("sales", { via: "ui" });
  await page.setViewportSize(mobileViewport);
  await expect(page).toHaveURL(new RegExp(`${orgBase}/dashboard$`));
  await expect(page.getByRole("heading", { level: 1, name: "대시보드" })).toBeVisible();

  const kpis = page.locator("[data-slot=kpi]");
  await expect(kpis).toHaveCount(3);
  const boxes = await Promise.all([0, 1, 2].map((index) => kpis.nth(index).boundingBox()));
  expect(new Set(boxes.map((box) => Math.round(box!.x))).size, "세 칸이 한 열로 쌓인다").toBe(1);
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y);

  const chart = page.locator("[data-slot=trend-chart] .recharts-wrapper");
  await expect(chart).toBeVisible();
  expect(Math.round((await chart.boundingBox())!.height)).toBe(200);
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: testInfo.outputPath("dashboard-390.png"), fullPage: true });

  await page.getByRole("radio", { name: "최근 90일" }).click();
  await expect(page).toHaveURL(/\?period=90$/);
  await expectNoHorizontalScroll(page);
});
