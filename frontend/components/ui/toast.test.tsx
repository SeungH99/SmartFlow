import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseDuration, ToastProvider, useToast } from "./toast";

// jsdom은 토큰 CSS가 없어 시간은 기본값이다: 진입 200ms, 유지 4000ms, 퇴장 200ms.
function Trigger({ message = "요청 ID를 복사했습니다" }: { message?: string }) {
  const toast = useToast();
  return <button type="button" onClick={() => toast(message)}>복사</button>;
}

function setup() {
  render(
    <ToastProvider>
      <Trigger />
      <Trigger message="이력 20건을 더 불러왔습니다" />
    </ToastProvider>,
  );
  const [copy, more] = screen.getAllByRole("button");
  return { copy, more };
}

const toast = () => document.querySelector<HTMLElement>("[data-slot='toast']");
const text = () => toast()?.textContent ?? "";
const press = (button: HTMLElement) => act(() => void fireEvent.click(button));
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("자리는 처음부터 role=status로 있고, 토스트 글이 거기에 들어온다", () => {
  const { copy } = setup();
  const region = screen.getByRole("status");
  expect(region.className).toContain("toast-viewport");
  expect(toast()).toBeNull();
  press(copy);
  expect(region.contains(toast())).toBe(true);
  expect(screen.getByRole("status").textContent).toBe("요청 ID를 복사했습니다");
});

test("면과 진입 모션: bg-surface-3, border-panel, rounded-md, shadow-popover, motion-toast", () => {
  const { copy } = setup();
  press(copy);
  expect(toast()!.className.split(/\s+/)).toEqual(expect.arrayContaining([
    "bg-surface-3", "border", "border-panel", "rounded-md", "shadow-popover", "text-strong", "motion-toast",
  ]));
  expect(toast()!.getAttribute("data-state")).toBe("open");
});

test("한 번에 하나다: 새 것이 이전 것을 바꾼다", () => {
  const { copy, more } = setup();
  press(copy);
  press(more);
  expect(document.querySelectorAll("[data-slot='toast']")).toHaveLength(1);
  expect(text()).toBe("이력 20건을 더 불러왔습니다");
});

test("바뀔 때 요소는 그대로이고 글만 다시 만들어진다(글만 투명도로 바뀐다)", () => {
  const { copy, more } = setup();
  press(copy);
  const box = toast();
  const first = box!.querySelector("span")!;
  press(more);
  expect(toast()).toBe(box);
  expect(box!.querySelector("span")).not.toBe(first);
  expect(box!.querySelector("span")!.className).toContain("page-enter");
});

test("진입이 끝난 때부터 4초 뒤에 나가기 시작하고 퇴장이 끝나면 사라진다", () => {
  const { copy } = setup();
  press(copy);
  wait(200 + 3999);
  expect(toast()!.getAttribute("data-state")).toBe("open");
  wait(1);
  expect(toast()!.getAttribute("data-state")).toBe("closed");
  wait(200);
  expect(toast()).toBeNull();
});

test("바뀐 토스트는 4초를 처음부터 새로 센다", () => {
  const { copy, more } = setup();
  press(copy);
  wait(200 + 3000);
  press(more);
  wait(3999);
  expect(toast()!.getAttribute("data-state")).toBe("open");
  wait(1);
  expect(toast()!.getAttribute("data-state")).toBe("closed");
});

test("마우스를 올리면 멈추고 떠나면 남은 시간부터 이어 센다", () => {
  const { copy } = setup();
  press(copy);
  wait(200 + 3000);
  act(() => void fireEvent.mouseEnter(toast()!));
  wait(60_000);
  expect(toast()!.getAttribute("data-state")).toBe("open");
  act(() => void fireEvent.mouseLeave(toast()!));
  wait(999);
  expect(toast()!.getAttribute("data-state")).toBe("open");
  wait(1);
  expect(toast()!.getAttribute("data-state")).toBe("closed");
});

test("포커스가 있는 동안에도 멈춘다", () => {
  const { copy } = setup();
  press(copy);
  wait(200 + 1000);
  act(() => void fireEvent.focus(toast()!));
  wait(60_000);
  expect(toast()).not.toBeNull();
  expect(toast()!.getAttribute("data-state")).toBe("open");
  act(() => void fireEvent.blur(toast()!));
  wait(3000);
  expect(toast()!.getAttribute("data-state")).toBe("closed");
});

test("나가는 도중에 마우스가 올라오면 되돌아오고, 마우스가 나가면 바로 나간다", () => {
  const { copy } = setup();
  press(copy);
  wait(200 + 4000);
  expect(toast()!.getAttribute("data-state")).toBe("closed");
  act(() => void fireEvent.mouseEnter(toast()!));
  expect(toast()!.getAttribute("data-state")).toBe("open");
  wait(10_000);
  expect(toast()).not.toBeNull();
  act(() => void fireEvent.mouseLeave(toast()!));
  expect(toast()!.getAttribute("data-state")).toBe("closed");
  wait(200);
  expect(toast()).toBeNull();
});

test("포커스를 옮기지 않는다", () => {
  const { copy } = setup();
  copy.focus();
  press(copy);
  expect(document.activeElement).toBe(copy);
});

test("Provider 밖에서는 쓰지 못한다", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => render(<Trigger />)).toThrow("useToast must be used inside <ToastProvider>");
  error.mockRestore();
});

test("토큰 시간은 빌드가 줄여 쓴 단위(4s, .2s)도 ms로 읽는다", () => {
  expect(parseDuration("4000ms", 1)).toBe(4000);
  expect(parseDuration("4s", 1)).toBe(4000);
  expect(parseDuration(" .2s", 1)).toBe(200);
  expect(parseDuration("0ms", 1)).toBe(0);
  expect(parseDuration("", 7)).toBe(7);
  expect(parseDuration("calc(1s)", 7)).toBe(7);
});

test("CSS에 4s로 적혀 있어도 4초 동안 머문다", () => {
  document.documentElement.style.setProperty("--hold-toast", "4s");
  document.documentElement.style.setProperty("--dur-control", ".2s");
  try {
    const { copy } = setup();
    press(copy);
    wait(200 + 3999);
    expect(toast()!.getAttribute("data-state")).toBe("open");
    wait(1);
    expect(toast()!.getAttribute("data-state")).toBe("closed");
  } finally {
    document.documentElement.style.removeProperty("--hold-toast");
    document.documentElement.style.removeProperty("--dur-control");
  }
});
