import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// ERP-S03 이력 패널의 오른쪽 끝(이슈 #50, Decisions 144): 1280px 이상에서 도킹 패널(440px)은 창의 오른쪽 끝에 붙는다.
// 표는 내비(240) + content-max(1440) = 1680px 안에서 왼쪽 정렬 그대로이고, 1680px보다 넓은 창에서는 표와 패널 사이가 비어 벌어진다.

const navWidth = 240;
// 표 열 폭의 기대값은 CSS 토큰에서 읽는다(content-max, panel-width, space-6). 본문의 p-6은 space-6이다.
async function tokenPx(page: Page, name: string) {
  return page.evaluate((token) => {
    const probe = document.createElement("div");
    probe.style.width = `var(${token})`;
    document.body.append(probe);
    const px = probe.getBoundingClientRect().width;
    probe.remove();
    return px;
  }, name);
}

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

    const contentMax = await tokenPx(page, "--content-max");
    const panelWidth = await tokenPx(page, "--panel-width");
    const gutter = await tokenPx(page, "--space-6");
    const columnWidth = contentMax - panelWidth - gutter * 2;
    // 스크롤바가 있으면 창의 안쪽 폭(clientWidth)이 기준이다.
    const viewport = await page.evaluate(() => document.documentElement.clientWidth);
    const panelBox = (await box(page, "[data-slot='history-panel']"))!;
    const tableBox = (await box(page, "[data-slot='stock-list']"))!;
    const columnBox = (await box(page, "[data-slot='stock-column']"))!;
    const bandRight = navWidth + contentMax;
    // 패널의 오른쪽 끝 = 창(스크롤바를 뺀 안쪽 폭)의 오른쪽 끝, 폭 panel-width.
    expect(panelBox.right).toBe(viewport);
    expect(panelBox.width).toBe(panelWidth);
    // 표는 왼쪽 정렬 그대로이고, 내비 + content-max 안에서 패널 앞에서 끝난다(1680px 이하는 지금과 같은 자리).
    expect(tableBox.x).toBe(navWidth + gutter);
    expect(tableBox.right).toBeLessThanOrEqual(panelBox.x);
    expect(tableBox.right).toBeLessThanOrEqual(bandRight);
    // 가로 스크롤은 없다.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport);
    // 위아래로 꽉 찬다.
    const rect = await page.evaluate(() => document.querySelector("[data-slot='history-panel']")!.getBoundingClientRect());
    expect(rect.top).toBe(0);
    expect(rect.height).toBe(900);

    if (viewport >= bandRight) {
      // 1680px 이상: 표 열은 content-max - panel-width - 2 * space-6 이고, 남는 폭은 표와 패널 사이로 간다.
      expect(columnBox.width).toBe(columnWidth);
      expect(panelBox.x - columnBox.right).toBe(viewport - bandRight + gutter);
    }
    if (viewport > bandRight) {
      // 더 넓은 창: 표와 패널 사이는 바탕으로 벌어진다.
      expect(panelBox.x - tableBox.right).toBeGreaterThan(gutter);
    } else {
      // 1680px 이하: 표 열이 패널 앞까지 차고 간격은 space-6 그대로다.
      expect(panelBox.x - columnBox.right).toBe(gutter);
    }

    // 패널을 닫으면 표는 content-max 안의 전체 폭으로 돌아온다.
    await panel.getByRole("button", { name: "이력 패널 닫기" }).click();
    await expect(panel).toHaveCount(0);
    const closed = (await box(page, "[data-slot='stock-list']"))!;
    expect(closed.right).toBe(Math.min(viewport, bandRight) - gutter);
  });
}

// 이슈 #54: 패널은 오른쪽 밖에서 미끄러져 들어온다. 그동안 문서가 넓어지거나 제목 포커스가 가로 스크롤을 부르면
// 화면 전체가 왼쪽으로 패널 폭만큼 밀렸다가 돌아온다. 모션을 켜고, 패널이 DOM에 붙는 순간부터 매 프레임 scrollX와
// 문서 넘침, 패널의 x를 기록한다. 패널이 실제로 움직이는 프레임을 봤는지도 확인해 빈 통과를 막는다.
test.describe("모션이 켜진 브라우저", () => {
  test.use({ reducedMotion: "no-preference" });
  for (const width of [1440, 1920]) {
    test(`S03 ${width}px: 이력 패널이 들어오는 동안 화면은 옆으로 움직이지 않는다`, async ({ pageAs }) => {
      const page = await pageAs("admin");
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${orgBase}/inventory`);
      const button = page.getByRole("button", { name: /변경 이력$/ }).first();
      await expect(button).toBeVisible();
      await page.evaluate(() => {
        type Frame = { scrollX: number; overflow: number; panelX: number };
        const w = window as unknown as { __frames: Frame[]; __done: boolean };
        w.__frames = [];
        w.__done = false;
        const observer = new MutationObserver(() => {
          const panel = document.querySelector("[data-slot='history-panel']");
          if (!panel) return;
          observer.disconnect();
          const t0 = performance.now();
          const tick = () => {
            const root = document.documentElement;
            w.__frames.push({
              scrollX: window.scrollX,
              overflow: root.scrollWidth - root.clientWidth,
              panelX: panel.getBoundingClientRect().x,
            });
            if (performance.now() - t0 < 600) requestAnimationFrame(tick);
            else w.__done = true;
          };
          tick();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await button.click();
      const panel = page.getByRole("complementary", { name: "재고 변경 이력" });
      await expect(panel).toBeVisible();
      await expect(page.getByRole("heading", { name: "재고 변경 이력" })).toBeFocused();
      await page.waitForFunction(() => (window as unknown as { __done: boolean }).__done);
      const frames = await page.evaluate(
        () => (window as unknown as { __frames: { scrollX: number; overflow: number; panelX: number }[] }).__frames,
      );
      const finalX = frames[frames.length - 1].panelX;
      expect(Math.max(...frames.map((frame) => frame.scrollX))).toBe(0);
      expect(Math.max(...frames.map((frame) => frame.overflow))).toBe(0);
      // 빈 통과가 아니다: 패널이 움직이는 프레임을 봤다(첫 프레임은 최종 위치보다 오른쪽). 수정 전에는 페이지가 함께
      // 스크롤돼 패널의 화면 위치가 그대로였다.
      expect(frames[0].panelX).toBeGreaterThan(finalX);
    });
  }
});
