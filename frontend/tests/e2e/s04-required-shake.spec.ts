import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { orgBase } from "./helpers/ui";

// 이슈 #56: 빈 입고 폼에서 [입고 저장]을 누르면 포커스는 버튼에 남고, SKU 선택 모달은 열리지 않으며, 빈 칸(SKU, 수량, 1.0 기능 7의 매입 단가)이 한 번씩 흔들린다.
// 이 파일만 모션을 켠다(설정의 기본은 reduce다). 흔들림은 CSS 애니메이션이라 Web Animations API로 이름, 시간, 이동을 읽는다.
test.use({ reducedMotion: "no-preference" });

type Shake = { name: string; duration: number; x: number | null };

// 이 칸의 motion-shake 애니메이션. 20% 지점(60ms)에 멈춰 세우고 그때의 가로 이동을 읽는다(0, -4, 4, -3, 3, 0의 두 번째 값은 -4px).
async function shakeOf(wrapper: Locator): Promise<Shake | null> {
  return wrapper.evaluate((element) => {
    const found = element.getAnimations().find((animation) => (animation as CSSAnimation).animationName === "motion-shake");
    if (!found) return null;
    const duration = Number(found.effect?.getComputedTiming().duration);
    found.pause();
    found.currentTime = duration * 0.2;
    const transform = getComputedStyle(element).transform;
    const x = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
    found.cancel();
    return { name: "motion-shake", duration, x };
  });
}

test("빈 입고 폼에서 [입고 저장]: 포커스는 버튼에 남고 SKU 모달은 열리지 않으며 빈 칸 셋이 흔들린다", async ({ pageAs }) => {
  const page = await pageAs("warehouse");
  await page.goto(`${orgBase}/receipts/new`);
  const save = page.getByRole("button", { name: "입고 저장" });
  const sku = page.getByRole("button", { name: /^SKU/ });
  const quantity = page.getByRole("textbox", { name: /수량/ });
  const skuField = page.locator("[data-slot=sku-picker]");
  const quantityField = page.locator("[data-shake]").filter({ has: quantity });
  const cost = page.getByRole("textbox", { name: /매입 단가/ });
  const costField = page.locator("[data-shake]").filter({ has: cost });

  await save.click();

  // 포커스는 누른 버튼에 그대로이고 SKU 선택 모달은 열리지 않는다.
  await expect(save).toBeFocused();
  await expect(sku).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 테두리와 문구는 그대로 있고, assertive 영역이 한 번 읽는다. SKU 칸은 버튼이라 aria-invalid 없이 문구를 aria-describedby로 잇는다.
  await expect(sku).not.toHaveAttribute("aria-invalid", /.*/);
  const skuMessage = page.getByText("SKU를 선택하세요.", { exact: true });
  await expect(sku).toHaveAttribute("aria-describedby", new RegExp(`(^| )${await skuMessage.getAttribute("id")}( |$)`));
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(skuMessage).toBeVisible();
  await expect(page.getByText("수량을 입력하세요.", { exact: true })).toBeVisible();
  await expect(cost).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("매입 단가를 입력하세요.", { exact: true })).toBeVisible();
  await expect(page.locator("[data-slot=validation-live]")).toHaveText(
    "SKU: SKU를 선택하세요. 수량: 수량을 입력하세요. 매입 단가: 매입 단가를 입력하세요.",
  );

  // 세 칸이 300ms 동안 -4px까지 움직이는 motion-shake를 가진다. 안쪽 값(-3, 3)은 CSS 시험이 본다.
  // 첫 클릭의 애니메이션은 읽는 사이에 끝났을 수 있어서 한 번 더 눌러 새로 시작한 것을 읽는다.
  await save.click();
  const [first, second, third] = await Promise.all([shakeOf(skuField), shakeOf(quantityField), shakeOf(costField)]);
  for (const shake of [first, second, third]) {
    expect(shake).toMatchObject({ name: "motion-shake", duration: 300 });
    expect(shake!.x).toBeCloseTo(-4, 1);
  }
  await expect(save).toBeFocused();

  // 실패한 제출마다 다시 시작한다: 위에서 애니메이션을 끝내 두었어도(shakeOf가 취소한다) 누르면 또 흔들린다.
  await save.click();
  expect(await shakeOf(skuField)).toMatchObject({ name: "motion-shake", duration: 300 });

  // 끝까지 재생되게 두면 클래스가 떨어진다(남아 있으면 모션 설정을 바꿀 때 다시 재생된다).
  await save.click();
  await expect(skuField).not.toHaveClass(/motion-shake/);
  await expect(quantityField).not.toHaveClass(/motion-shake/);
  await expect(costField).not.toHaveClass(/motion-shake/);
});
