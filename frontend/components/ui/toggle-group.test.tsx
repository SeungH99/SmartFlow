import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

test("트랙은 알약이고 선택된 칸은 ink 알약, 안 선택된 칸은 hover 때 면이 바뀐다", () => {
  render(<StatusFilter />);
  const track = screen.getByRole("radiogroup", { name: "주문 상태" });
  expect(track.className.split(/\s+/)).toEqual(expect.arrayContaining(["segment-track", "rounded-btn", "border", "border-hairline", "bg-surface-2"]));
  // 포커스 링이 트랙 밖으로 나오므로 잘라 내지 않는다. 알약은 rounded-btn이고 rounded-full이 아니다.
  expect(track.className.split(/\s+/)).not.toContain("overflow-hidden");
  expect(track.className.split(/\s+/)).not.toContain("rounded-full");
  const classes = item("초안").className.split(/\s+/);
  expect(classes).toEqual(expect.arrayContaining([
    "rounded-btn", "text-label", "text-muted", "enabled:data-[state=off]:hover:bg-surface-3", "enabled:data-[state=off]:hover:text-strong",
    "focus-visible:focus-ring",
  ]));
  // 포커스 링은 다른 요소와 같이 offset 2px다(Decisions 97). 안쪽으로 당기는 offset과 아래 막대, 선택 면 색은 없다.
  expect(classes.filter((name) => /outline-offset|shadow-\[|^data-\[state=on\]:bg/.test(name))).toEqual([]);
  expect(classes).not.toContain("rounded-full");
});

test("선택된 모습은 칸마다 한 층 더 그린 ink 층이다. 보조 기술은 읽지 않고 이름은 한 번만 나온다", () => {
  render(<StatusFilter />);
  const inks = document.querySelectorAll("[data-slot='toggle-group-item-ink']");
  expect(inks).toHaveLength(3);
  for (const ink of inks) {
    expect(ink.getAttribute("aria-hidden")).toBe("true");
    expect(ink.className.split(/\s+/)).toEqual(expect.arrayContaining(["segment-ink", "bg-inverse", "text-on-inverse", "pointer-events-none"]));
  }
  expect(inks[1].textContent).toBe("초안");
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(item("초안").textContent).toBe("초안초안");
});

test("서버 HTML에서는 선택된 칸이 ink 면으로 보이고 자리를 잰 뒤에는 ink 층이 맡는다", () => {
  render(<StatusFilter />);
  // 자리를 재기 전(JS가 data-ready를 달기 전)의 대비책. 클래스가 CSS를 만드는지는 tests/vitest.setup.ts가 확인한다.
  expect(item("전체").className.split(/\s+/)).toEqual(expect.arrayContaining([
    "group-not-data-ready/segment:data-[state=on]:bg-inverse", "group-not-data-ready/segment:data-[state=on]:text-on-inverse",
  ]));
  expect(screen.getByRole("radiogroup").hasAttribute("data-ready")).toBe(true);
});

describe("알약의 자리", () => {
  // jsdom은 배치를 하지 않는다. 칸이 100px씩 이어진다고 가정해 offsetLeft와 offsetWidth를 돌려준다.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("data-slot") === "toggle-group-item" ? [...this.parentElement!.querySelectorAll("[data-slot='toggle-group-item']")].indexOf(this) * 100 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("data-slot") === "toggle-group-item" ? 100 : 300;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const root = () => screen.getByRole("radiogroup");

  test("처음 그릴 때 선택된 칸의 자리를 transition 없이 놓는다", () => {
    render(<StatusFilter />);
    expect(root().style.getPropertyValue("--seg-x")).toBe("0px");
    expect(root().style.getPropertyValue("--seg-w")).toBe("100px");
    expect(item("확정").style.getPropertyValue("--item-x")).toBe("200px");
    // 처음 자리는 즉시 놓고 transition을 되살린다(data-instant은 놓는 동안만 있다).
    expect(root().hasAttribute("data-instant")).toBe(false);
  });

  test("다른 칸을 고르면 알약이 그 칸의 자리로 옮겨 가고 선택은 즉시 바뀐다", async () => {
    const user = userEvent.setup();
    render(<StatusFilter />);
    await user.click(item("확정"));
    expect(item("확정").getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(root().style.getPropertyValue("--seg-x")).toBe("200px"));
    expect(root().style.getPropertyValue("--seg-w")).toBe("100px");
    // 옮겨 가는 transition은 data-instant 없이 걸린다. 칸의 자리는 그대로다.
    expect(root().hasAttribute("data-instant")).toBe(false);
    expect(item("전체").style.getPropertyValue("--item-x")).toBe("0px");
  });

  test("선택이 비면 폭만 접고 자리는 남긴다", async () => {
    const user = userEvent.setup();
    render(
      <ToggleGroup type="single" aria-label="주문 상태" defaultValue="DRAFT">
        <ToggleGroupItem value="ALL">전체</ToggleGroupItem>
        <ToggleGroupItem value="DRAFT">초안</ToggleGroupItem>
      </ToggleGroup>,
    );
    expect(root().style.getPropertyValue("--seg-x")).toBe("100px");
    await user.click(item("초안"));
    await waitFor(() => expect(root().style.getPropertyValue("--seg-w")).toBe("0px"));
    expect(root().style.getPropertyValue("--seg-x")).toBe("100px");
  });
});

test("768px 미만에서는 묶음이 전체 폭이고 칸이 폭을 똑같이 나누며 터치 높이가 된다", () => {
  render(<StatusFilter />);
  expect(screen.getByRole("radiogroup").className.split(/\s+/)).toEqual(expect.arrayContaining(["max-md:flex", "max-md:w-full"]));
  expect(item("전체").className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-7.5", "max-md:flex-1", "max-md:min-h-9.5", "pointer-coarse:min-h-9.5"]));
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
  expect(selected.className.split(" ")).toContain("disabled:text-disabled");
  // 선택된 비활성 칸의 ink 층은 ink 면이 아니라 눌린 면과 disabled 글자색이다.
  const ink = document.querySelector("[data-slot='toggle-group-item-ink']")!;
  expect(ink.className.split(" ")).toEqual(expect.arrayContaining(["group-disabled/item:bg-surface-3", "group-disabled/item:text-disabled"]));
});
