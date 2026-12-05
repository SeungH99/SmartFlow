import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

function StatusFilter() {
  const [value, setValue] = useState("ALL");
  return (
    <>
      <button type="button">앞</button>
      <ToggleGroup type="single" aria-label="주문 상태" value={value} onValueChange={(next) => next && setValue(next)}>
        <ToggleGroupItem value="ALL">전체</ToggleGroupItem>
        <ToggleGroupItem value="DRAFT">초안</ToggleGroupItem>
        <ToggleGroupItem value="CONFIRMED">확정</ToggleGroupItem>
      </ToggleGroup>
      <button type="button">뒤</button>
    </>
  );
}

const item = (name: string) => screen.getByRole("radio", { name });

test("선택 상태의 role과 aria 값은 Radix가 붙인다", () => {
  render(<StatusFilter />);
  expect(screen.getByRole("radiogroup", { name: "주문 상태" })).not.toBeNull();
  expect(item("전체").getAttribute("aria-checked")).toBe("true");
  expect(item("초안").getAttribute("aria-checked")).toBe("false");
  expect(item("전체").getAttribute("data-state")).toBe("on");
});

test("묶음 전체가 Tab 한 번이고 화살표로 이동한다", async () => {
  const user = userEvent.setup();
  render(<StatusFilter />);
  screen.getByRole("button", { name: "앞" }).focus();

  await user.tab();
  expect(document.activeElement).toBe(item("전체"));
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(item("초안"));
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(item("확정"));
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(item("초안"));

  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "뒤" }));
});

test("누르면 선택이 바뀌고, 선택된 항목을 다시 눌러도 비지 않는다", async () => {
  const user = userEvent.setup();
  render(<StatusFilter />);
  await user.click(item("확정"));
  expect(item("확정").getAttribute("aria-checked")).toBe("true");
  expect(item("전체").getAttribute("aria-checked")).toBe("false");
  await user.click(item("확정"));
  expect(item("확정").getAttribute("aria-checked")).toBe("true");
});

test("선택된 항목은 면 색과 글자 색, 아래 막대로 보인다", () => {
  render(<StatusFilter />);
  expect(item("전체").className.split(/\s+/)).toEqual(expect.arrayContaining([
    "data-[state=on]:bg-surface-3", "data-[state=on]:text-strong", "data-[state=on]:shadow-[inset_0_-2px_0_currentColor]",
    "focus-visible:focus-ring",
  ]));
});

test("비활성 묶음에서는 선택된 항목도 disabled 글자색이다", () => {
  render(
    <ToggleGroup type="single" aria-label="주문 상태" value="ALL" disabled>
      <ToggleGroupItem value="ALL">전체</ToggleGroupItem>
      <ToggleGroupItem value="DRAFT">초안</ToggleGroupItem>
    </ToggleGroup>,
  );
  const selected = item("전체");
  expect(selected.hasAttribute("disabled")).toBe(true);
  // data-* 변형은 disabled: 뒤에 나와서 이긴다. 두 조건을 겹친 변형으로 다시 덮는다.
  expect(selected.className.split(" ")).toEqual(expect.arrayContaining(["disabled:text-disabled", "disabled:data-[state=on]:text-disabled"]));
});
