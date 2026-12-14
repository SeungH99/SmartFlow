import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { FileInput } from "./file-input";

// DS 파일 선택(Decisions 184): 네이티브 input[type=file]을 Button(secondary)처럼 꾸민다.

test("네이티브 파일 입력이고 이름은 aria-label이 주며 버튼 글자는 장식이다", () => {
  render(<FileInput aria-label="파일" label="파일 선택" accept=".xlsx,.csv" />);
  const input = screen.getByLabelText("파일") as HTMLInputElement;
  expect(input.tagName).toBe("INPUT");
  expect(input.type).toBe("file");
  expect(input.accept).toBe(".xlsx,.csv");
  const face = document.querySelector("[data-slot=file-input-face]") as HTMLElement;
  expect(face.textContent).toBe("파일 선택");
  // Button(secondary)과 같은 면과 높이: 36px(터치와 390px 이하는 44px).
  expect(face.className).toContain("bg-surface-3");
  expect(face.className).toContain("min-h-9");
  expect(face.className).toContain("max-md:min-h-11");
  expect(face.className).toContain("pointer-coarse:min-h-11");
});

test("키보드로 닿고 파일을 고르면 onChange가 파일을 받는다", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<FileInput aria-label="파일" label="파일 선택" onChange={onChange} />);
  await user.tab();
  const input = screen.getByLabelText("파일") as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  const file = new File(["a"], "상품.xlsx");
  await user.upload(input, file);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(input.files?.[0]).toBe(file);
});

test("읽는 중이면 스피너가 돌고 aria-busy이며 포커스 순서에서 빠지고 누름을 막는다", () => {
  const { rerender } = render(<FileInput aria-label="파일" label="파일 읽는 중" busy />);
  const input = screen.getByLabelText("파일") as HTMLInputElement;
  expect(input.getAttribute("aria-busy")).toBe("true");
  expect(input.tabIndex).toBe(-1);
  expect(document.querySelector("[data-slot=file-input-face] [data-slot=spinner]")).not.toBeNull();
  expect(fireEvent.click(input)).toBe(false);
  rerender(<FileInput aria-label="파일" label="파일 선택" />);
  expect(screen.getByLabelText("파일").hasAttribute("aria-busy")).toBe(false);
  expect(document.querySelector("[data-slot=spinner]")).toBeNull();
});

test("비활성이면 입력도 비활성이다", () => {
  render(<FileInput aria-label="파일" label="파일 선택" disabled />);
  expect((screen.getByLabelText("파일") as HTMLInputElement).disabled).toBe(true);
});
