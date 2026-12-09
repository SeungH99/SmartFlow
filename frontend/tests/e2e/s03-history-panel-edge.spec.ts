import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// ERP-S03 이력 패널의 오른쪽 끝(이슈 #50, Decisions 144): 1280px 이상에서 도킹 패널(440px)은 창의 오른쪽 끝에 붙는다.
// 표는 내비(240) + content-max(1440) = 1680px 안에서 왼쪽 정렬 그대로이고, 1680px보다 넓은 창에서는 표와 패널 사이가 비어 벌어진다.

const navWidth = 240;
const contentMax = 1440;
const panelWidth = 440;

async function box(page: Page, selector: string) {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    if (!element) return null;
    const { x, right, width } = element.getBoundingClientRect();
    return { x, right, width };
  }, selector);
}

for (const width of [1280, 1440, 1680, 1920, 2560]) {
  test(`S03 ${width}px: 이력 패널은 창의 오른쪽 끝에 붙고 표는 content-max 안에 남는다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${orgBase}/inventory`);
    await page.getByRole("button", { name: /변경 이력$/ }).first().click();
    const panel = page.getByRole("complementary", { name: "재고 변경 이력" });
    await expect(panel).toBeVisible();

    const viewport = await page.evaluate(() => document.documentElement.clientWidth);
    const panelBox = (await box(page, "[data-slot='history-panel']"))!;
    const tableBox = (await box(page, "[data-slot='stock-list']"))!;
    expect(viewport).toBe(width);
    // 패널의 오른쪽 끝 = 창의 오른쪽 끝, 폭 440px.
    expect(panelBox.right).toBe(width);
    expect(panelBox.width).toBe(panelWidth);
    // 표는 왼쪽 정렬 그대로이고, 내비 + content-max 안에서 패널 앞에서 끝난다(1680px 이하는 지금과 같은 자리).
    expect(tableBox.x).toBe(navWidth + 24);
    expect(tableBox.right).toBeLessThanOrEqual(panelBox.x);
    expect(tableBox.right).toBeLessThanOrEqual(navWidth + contentMax);
    // 가로 스크롤은 없다.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    // 위아래로 꽉 찬다.
    const panelHeight = await page.evaluate(() => document.querySelector("[data-slot='history-panel']")!.getBoundingClientRect());
    expect(panelHeight.top).toBe(0);
    expect(panelHeight.height).toBe(900);

    if (width > navWidth + contentMax) {
      // 더 넓은 창: 표와 패널 사이는 바탕으로 벌어진다.
      expect(panelBox.x - tableBox.right).toBe(width - panelWidth - (navWidth + 24 + 952));
      expect(panelBox.x - tableBox.right).toBeGreaterThan(24);
    } else if (width === navWidth + contentMax) {
      // 1680px: 표와 패널 사이 간격은 24px 그대로다.
      expect(panelBox.x - tableBox.right).toBe(24);
    }

    // 패널을 닫으면 표는 content-max 안의 전체 폭으로 돌아온다.
    await panel.getByRole("button", { name: "이력 패널 닫기" }).click();
    await expect(panel).toHaveCount(0);
    const closed = (await box(page, "[data-slot='stock-list']"))!;
    expect(closed.right).toBe(Math.min(width, navWidth + contentMax) - 24);
  });
}
