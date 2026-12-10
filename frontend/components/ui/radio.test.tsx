import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import { Radio, RadioGroup } from "./radio";

// DESIGN 라디오: 네이티브 input이고, 같은 name끼리 화살표 키로 옮기며, 이름은 라벨이 준다. 그룹은 radiogroup이다.

function Group({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState("");
  return (
    <>
      <span id="reason-label">사유</span>
      <RadioGroup aria-labelledby="reason-label">
        {["기초재고", "실사 차이", "기타"].map((label) => (
          <Radio key={label} name="reason" value={label} checked={value === label} disabled={disabled} onChange={() => setValue(label)}>
            {label}
          </Radio>
        ))}
      </RadioGroup>
    </>
  );
}

test("그룹은 radiogroup이고 항목은 네이티브 라디오이며 이름은 라벨이 준다", () => {
  render(<Group />);
  const group = screen.getByRole("radiogroup", { name: "사유" });
  const radios = screen.getAllByRole("radio") as HTMLInputElement[];
  expect(radios.map((radio) => radio.tagName)).toEqual(["INPUT", "INPUT", "INPUT"]);
  expect(radios.every((radio) => radio.type === "radio" && radio.className.includes("radio-box"))).toBe(true);
  expect(group.contains(radios[0])).toBe(true);
  expect(screen.getByRole("radio", { name: "실사 차이" })).toBe(radios[1]);
  expect(radios.some((radio) => radio.checked)).toBe(false);
});

test("누르거나 화살표 키로 하나만 골라진다", async () => {
  const user = userEvent.setup();
  render(<Group />);
  await user.click(screen.getByRole("radio", { name: "실사 차이" }));
  expect((screen.getByRole("radio", { name: "실사 차이" }) as HTMLInputElement).checked).toBe(true);
  await user.keyboard("{ArrowDown}");
  expect((screen.getByRole("radio", { name: "기타" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("radio", { name: "실사 차이" }) as HTMLInputElement).checked).toBe(false);
});

test("라벨을 눌러도 골라지고 누르는 칸은 36px(터치는 44px) 이상이다", async () => {
  const user = userEvent.setup();
  render(<Group />);
  const label = document.querySelector("[data-slot=radio]") as HTMLElement;
  expect(label.className).toContain("min-h-9");
  expect(label.className).toContain("pointer-coarse:min-h-11");
  await user.click(screen.getByText("기초재고"));
  expect((screen.getByRole("radio", { name: "기초재고" }) as HTMLInputElement).checked).toBe(true);
});

test("비활성이면 고를 수 없다", async () => {
  const user = userEvent.setup();
  render(<Group disabled />);
  await user.click(screen.getByRole("radio", { name: "기타" }));
  expect((screen.getByRole("radio", { name: "기타" }) as HTMLInputElement).checked).toBe(false);
});
