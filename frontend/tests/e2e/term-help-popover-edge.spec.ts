import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoHorizontalScroll, orgBase } from "./helpers/ui";

// 이슈 #88: 용어 도움말 팝오버(「판매 가능 뜻」, 「판매 가능 (참고) 뜻」)가 좁은 화면에서 왼쪽 가장자리(x=0)에 붙던 문제의 회귀 방지.
// 320px 이상에서 팝오버의 왼쪽과 오른쪽이 화면 가장자리에서 16px 이상 떨어져야 하고 폭은 280px(DESIGN.md) 이하여야 한다.
// 팝오버를 열 때 포커스가 팝오버 안으로 가는 지금 동작은 그대로다(여기서도 확인한다).

const edge = 16;
const maxWidth = 280;
const sizes = [
  { width: 320, height: 600 },
  { width: 390, height: 844 },
] as const;

type Edges = { left: number; right: number; gapRight: number; width: number; viewport: number };

async function openAndMeasure(page: Page, trigger: Locator): Promise<Edges> {
  await expect(trigger).toBeVisible();
  await trigger.click();
  const popover = page.locator('[data-slot="popover-content"]');
  await expect(popover).toBeVisible();
  // 열린 뒤 위치가 자리를 잡을 때까지(진입 모션은 reducedMotion이라 0ms다) 한 프레임 기다려 잰다.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  // 포커스는 팝오버 안으로 간다.
  await expect(popover).toBeFocused();
  return popover.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const viewport = document.documentElement.clientWidth;
    return { left: rect.left, right: rect.right, gapRight: viewport - rect.right, width: rect.width, viewport };
  });
}

function expectInside(edges: Edges, label: string) {
  const note = `${label}: left=${edges.left.toFixed(1)} 오른쪽 여백=${edges.gapRight.toFixed(1)} 폭=${edges.width.toFixed(1)} 화면=${edges.viewport}`;
  test.info().annotations.push({ type: "popover-edge", description: note });
  expect(edges.left, `${note} (왼쪽 여백 ${edge}px 이상)`).toBeGreaterThanOrEqual(edge - 0.5);
  expect(edges.gapRight, `${note} (오른쪽 여백 ${edge}px 이상)`).toBeGreaterThanOrEqual(edge - 0.5);
  expect(edges.width, `${note} (폭 ${maxWidth}px 이하)`).toBeLessThanOrEqual(maxWidth + 0.5);
}

for (const size of sizes) {
  test(`재고 표 「판매 가능 뜻」 팝오버가 ${size.width}px에서 화면 가장자리에서 ${edge}px 이상 떨어진다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize(size);
    await page.goto(`${orgBase}/inventory`);
    await expect(page.getByRole("region", { name: "재고 목록" })).toBeVisible();
    const edges = await openAndMeasure(page, page.getByRole("button", { name: "판매 가능 뜻" }));
    expectInside(edges, `재고 ${size.width}px`);
    await expectNoHorizontalScroll(page);
    // Esc로 닫힌다(지금 동작 그대로).
    await page.keyboard.press("Escape");
    await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
  });

  test(`주문 초안 하단 바 「판매 가능 (참고) 뜻」 팝오버가 ${size.width}px에서 화면 가장자리에서 ${edge}px 이상 떨어진다`, async ({ pageAs }) => {
    const page = await pageAs("sales");
    await page.setViewportSize(size);
    await page.goto(`${orgBase}/orders/new`);
    const trigger = page.locator("[data-bottom-bar]").getByRole("button", { name: "판매 가능 (참고) 뜻" });
    const edges = await openAndMeasure(page, trigger);
    expectInside(edges, `주문 초안 하단 바 ${size.width}px`);
    await expectNoHorizontalScroll(page);
  });
}
