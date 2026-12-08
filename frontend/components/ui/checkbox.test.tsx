import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { Checkbox } from "./checkbox";

// DS 체크박스(.sf-check): 네이티브 input이고, 스페이스로 켜고 끄며, 일부 선택은 DOM의 indeterminate다.

function Controlled({ indeterminate = false }: { indeterminate?: boolean }) {
  const [checked, setChecked] = useState(false);
  return <Checkbox aria-label="주문 선택" checked={checked} indeterminate={indeterminate} onChange={() => setChecked(!checked)} />;
}

test("네이티브 체크박스이고 이름은 aria-label이 준다", () => {
  render(<Controlled />);
  const box = screen.getByRole("checkbox", { name: "주문 선택" }) as HTMLInputElement;
  expect(box.tagName).toBe("INPUT");
  expect(box.type).toBe("checkbox");
  expect(box.className).toContain("checkbox-box");
  expect(box.checked).toBe(false);
});

test("스페이스와 클릭으로 켜고 끈다", async () => {
  const user = userEvent.setup();
  render(<Controlled />);
  const box = screen.getByRole("checkbox") as HTMLInputElement;
  await user.tab();
  expect(document.activeElement).toBe(box);
  await user.keyboard(" ");
  expect(box.checked).toBe(true);
  await user.click(box);
  expect(box.checked).toBe(false);
});

test("누르는 칸은 상자를 감싼 36px 라벨이라 라벨을 눌러도 바뀐다", async () => {
  const user = userEvent.setup();
  render(<Controlled />);
  const label = document.querySelector("[data-slot=checkbox]") as HTMLElement;
  expect(label.className).toContain("size-9");
  await user.click(label);
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
});

test("indeterminate는 DOM 속성으로 켜진다(aria-checked는 달지 않는다: 네이티브 input이 mixed로 알린다)", () => {
  const { rerender } = render(<Controlled indeterminate />);
  const box = screen.getByRole("checkbox") as HTMLInputElement;
  expect(box.indeterminate).toBe(true);
  expect(box.hasAttribute("aria-checked")).toBe(false);
  rerender(<Controlled />);
  expect(box.indeterminate).toBe(false);
  expect(box.hasAttribute("aria-checked")).toBe(false);
});

test("비활성이면 누를 수 없다", async () => {
  const user = userEvent.setup();
  render(<Checkbox aria-label="주문 선택" disabled checked={false} onChange={() => {}} />);
  await user.click(screen.getByRole("checkbox"));
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
});
