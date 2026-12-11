import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoHorizontalScroll, orgBase } from "./helpers/ui";

// 이슈 #86: 320×600(640 창 200% 확대, WCAG 1.4.10 리플로 기준 폭)의 재고 표에서 「변경 이력」 열이 고정 열(상품·SKU,
// 판매 가능) 아래에 가려져 마우스와 터치로 누를 수 없던 문제의 회귀 방지. 키보드 포커스는 스크롤을 일으켜 열렸기 때문에
// 포커스로는 드러나지 않고, 중심 좌표에서 맨 위 요소가 그 버튼인지(elementFromPoint)로 확인한다.
// 폭마다 기준이 다르다: 표 래퍼의 가로 스크롤은 허용하지만(WCAG 1.4.10은 데이터 표에 2차원 스크롤을 허용한다) 버튼은 끝까지
// 밀었을 때 눌려야 하고, 판매 가능 숫자는 스크롤하기 전 첫 화면에서 보여야 한다(기준 문장). 페이지의 가로 스크롤은 없다.

const widths = [320, 360, 390] as const;

type Reach = { sku: string; hitAtStart: boolean; hitAtEnd: boolean; quantityVisible: boolean; wrapperOverflow: number };

// 행마다 이력 버튼의 중심이 (a) 스크롤 전, (b) 가로로 끝까지 민 뒤에 맨 위 요소인지와, 판매 가능 숫자가 스크롤 전에 보이는지 잰다.
async function measureRows(page: Page): Promise<Reach[]> {
  return page.evaluate(() => {
    const region = document.querySelector<HTMLElement>('[data-slot="table-scroll"][aria-label="재고 목록"]')!;
    const hit = (target: Element, point: "center" | "right") => {
      const rect = target.getBoundingClientRect();
      const x = point === "center" ? rect.left + rect.width / 2 : rect.right - 2;
      const y = rect.top + rect.height / 2;
      const top = document.elementFromPoint(x, y);
      return top !== null && target.contains(top);
    };
    return [...region.querySelectorAll<HTMLElement>("tbody tr")].map((row) => {
      const button = row.querySelector<HTMLElement>("[data-history-button]")!;
      const quantity = row.querySelectorAll("td")[1]!;
      // 세로로만 화면 안으로 가져온다(스크롤 영역의 가로 위치는 건드리지 않는다).
      const scrollY = () => {
        const rect = row.getBoundingClientRect();
        window.scrollBy(0, rect.top + rect.height / 2 - window.innerHeight / 2);
      };
      region.scrollLeft = 0;
      scrollY();
      const hitAtStart = hit(button, "center");
      // 판매 가능 칸의 숫자(칸 안 마지막 글자 뭉치)가 맨 위에 보이는지: 칸의 오른쪽 끝 안쪽 한 점을 본다.
      const quantityBox = quantity.getBoundingClientRect();
      const quantityTop = document.elementFromPoint(quantityBox.right - 14, quantityBox.top + quantityBox.height / 2);
      const quantityVisible = quantityTop !== null && quantity.contains(quantityTop) && quantityBox.right <= region.getBoundingClientRect().right + 0.5;
      region.scrollLeft = region.scrollWidth;
      const hitAtEnd = hit(button, "center");
      region.scrollLeft = 0;
      return {
        sku: button.getAttribute("aria-label") ?? "",
        hitAtStart,
        hitAtEnd,
        quantityVisible,
        wrapperOverflow: region.scrollWidth - region.clientWidth,
      };
    });
  });
}

for (const width of widths) {
  test(`S03 재고 표 ${width}px: 모든 행의 변경 이력 버튼을 누를 수 있고 페이지 가로 스크롤이 없다`, async ({ pageAs }) => {
    const page = await pageAs("admin");
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`${orgBase}/inventory`);
    await expect(page.getByRole("region", { name: "재고 목록" })).toBeVisible();
    const buttons = page.locator("[data-history-button]");
    await expect(buttons.first()).toBeVisible();

    const rows = await measureRows(page);
    expect(rows.length, "행이 있어야 한다").toBeGreaterThan(0);
    for (const row of rows) {
      // 스크롤 전이든 끝까지 민 뒤든 누를 수 있어야 한다(래퍼 스크롤이 없는 폭에서는 둘이 같다).
      expect(row.hitAtStart || row.hitAtEnd, `${row.sku}: 이력 버튼 중심이 다른 요소에 가려졌다`).toBe(true);
      expect(row.quantityVisible, `${row.sku}: 판매 가능 숫자가 스크롤 전 첫 화면에 보여야 한다`).toBe(true);
    }
    // 가로 스크롤이 생기는 폭이면(320) 눌리는 자리는 스크롤해서 도달한다. 생기지 않는 폭(360 이상)에서는 처음부터 눌린다.
    if (width >= 360) {
      for (const row of rows) expect(row.hitAtStart, `${row.sku}: ${width}px는 스크롤 없이 눌려야 한다`).toBe(true);
    }
    await expectNoHorizontalScroll(page);

    // 실제로 눌러 패널이 열리는지까지: 마지막 행 버튼을 끝까지 민 뒤 마우스로 누른다.
    await page.locator('[data-slot="table-scroll"][aria-label="재고 목록"]').evaluate((region) => {
      (region as HTMLElement).scrollLeft = (region as HTMLElement).scrollWidth;
    });
    await buttons.last().click({ trial: true });
    await buttons.last().click();
    await expect(buttons.last()).toHaveAttribute("aria-expanded", "true");
  });
}
