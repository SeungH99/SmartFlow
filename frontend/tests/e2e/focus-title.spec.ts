import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// 이슈 #59: 키보드로 페이지를 옮기면 포커스는 제목(h1, tabindex=-1)으로 가지만 테두리는 그리지 않는다.
// 누를 수 있는 컨트롤의 포커스 링은 그대로다.
test("키보드로 화면을 옮기면 제목이 포커스를 받고, 제목에는 포커스 테두리가 없다", async ({ pageAs }) => {
  const page = await pageAs("admin");
  await page.goto(`${orgBase}/inventory`);
  await expect(page.getByRole("heading", { level: 1, name: "재고" })).toBeVisible();

  const link = page.getByRole("navigation").getByRole("link", { name: "주문" });
  await link.focus();
  await page.keyboard.press("Enter");

  const title = page.getByRole("heading", { level: 1, name: "주문" });
  await expect(title).toBeFocused();
  expect(await title.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  expect(await title.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");

  // 다음 Tab으로 가는 컨트롤에는 링이 그려진다.
  await page.keyboard.press("Tab");
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
  expect(outline).toBe("solid");
});
