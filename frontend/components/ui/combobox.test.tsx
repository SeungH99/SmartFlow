import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { SkuCombobox, type SkuList, type SkuOption } from "./combobox";

const options: SkuOption[] = [
  { id: "p-1", sku: "TWL-4080-GY", name: "극세사 수건 40×80 그레이", available: 1240 },
  { id: "p-2", sku: "TWL-4080-WH", name: "극세사 수건 40×80 화이트", available: 0 },
  { id: "p-3", sku: "TWL-3060-GY", name: "극세사 핸드타월 30×60 그레이", available: 80 },
];

type Props = {
  list?: SkuList;
  showAvailable?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  onPick?: (option: SkuOption) => void;
  onOpenChange?: (open: boolean) => void;
  initialText?: string;
  disabledIds?: ReadonlySet<string>;
};

// The parent of the combobox: it owns the text and the pick, the way the screen does.
function Harness({ list = { kind: "ready", options }, initialText = "", onPick, ...rest }: Props) {
  const [text, setText] = useState(initialText);
  const [picked, setPicked] = useState(false);
  return (
    <div>
      <label htmlFor="sku">SKU</label>
      <SkuCombobox
        id="sku"
        text={text}
        onTextChange={(next) => {
          setText(next);
          setPicked(false);
        }}
        picked={picked}
        onPick={(option) => {
          setText(option.sku);
          setPicked(true);
          onPick?.(option);
        }}
        list={list}
        {...rest}
      />
    </div>
  );
}

const box = () => screen.getByRole("combobox", { name: "SKU" }) as HTMLInputElement;
const active = () => {
  const id = box().getAttribute("aria-activedescendant");
  return id ? document.getElementById(id) : null;
};
const optionNames = () => screen.queryAllByRole("option").map((node) => node.textContent);

describe("ARIA and the list", () => {
  test("the input is the combobox; focus opens a listbox with the options and the first one active", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(box().getAttribute("aria-expanded")).toBe("false");
    expect(box().getAttribute("aria-autocomplete")).toBe("list");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.click(box());
    const listbox = screen.getByRole("listbox", { name: "SKU 검색 결과" });
    expect(box().getAttribute("aria-expanded")).toBe("true");
    expect(box().getAttribute("aria-controls")).toBe(listbox.id);
    expect(within(listbox).getAllByRole("option")).toHaveLength(3);
    expect(active()?.textContent).toContain("TWL-4080-GY");
    expect(active()?.getAttribute("aria-selected")).toBe("true");
    // The focus never leaves the input.
    expect(document.activeElement).toBe(box());
  });

  test("an option is the SKU, the name; the sellable number is only for a screen that asks (S06), and says it is a reference", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness />);
    await user.click(box());
    expect(optionNames()[0]).toBe("TWL-4080-GY극세사 수건 40×80 그레이");
    expect(screen.queryByText(/판매 가능/)).toBeNull();
    unmount();

    render(<Harness showAvailable />);
    await user.click(box());
    const first = screen.getAllByRole("option")[0];
    expect(first.textContent).toContain("판매 가능 1,240");
    expect(within(first).getByText("참고").className).toContain("sr-only");
    // A zero is a number too.
    expect(screen.getAllByRole("option")[1].textContent).toContain("판매 가능 0");
  });

  test("the typed start of the SKU is the strong text with an underline", async () => {
    const user = userEvent.setup();
    render(<Harness initialText="twl-40" />);
    await user.click(box());
    const mark = within(screen.getAllByRole("option")[0]).getByText("TWL-40");
    expect(mark.className).toContain("underline");
    expect(mark.className).toContain("text-strong");
  });

  test("the status line reads the count and how to use the list", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(box());
    expect(screen.getByRole("status").textContent).toBe("검색 결과 3개. 위아래 화살표로 이동하고 Enter로 선택합니다.");
  });
});

describe("keyboard", () => {
  test("Down and Up move the active option and stop at the ends; the focus stays in the input", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(box());
    await user.keyboard("{ArrowDown}");
    expect(active()?.textContent).toContain("TWL-4080-WH");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(active()?.textContent).toContain("TWL-3060-GY");
    await user.keyboard("{ArrowUp}");
    expect(active()?.textContent).toContain("TWL-4080-WH");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(active()?.textContent).toContain("TWL-4080-GY");
    expect(document.activeElement).toBe(box());
  });

  test("Home and End jump to the first and the last option while the list is open", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(box());
    await user.keyboard("{End}");
    expect(active()?.textContent).toContain("TWL-3060-GY");
    await user.keyboard("{Home}");
    expect(active()?.textContent).toContain("TWL-4080-GY");
  });

  test("Enter picks the active option: the SKU is in the input and the list is closed", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await user.click(box());
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onPick).toHaveBeenCalledWith(options[1]);
    expect(box().value).toBe("TWL-4080-WH");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("status").textContent).toBe("TWL-4080-WH 선택됨.");
  });

  test("Esc closes only the list, keeps the text, and is not passed on to what is around the field", async () => {
    const user = userEvent.setup();
    const escaped = vi.fn();
    render(
      <div onKeyDown={(event) => event.key === "Escape" && escaped()}>
        <Harness initialText="TWL" />
      </div>,
    );
    await user.click(box());
    expect(screen.getByRole("listbox")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().value).toBe("TWL");
    expect(escaped).not.toHaveBeenCalled();
    // With the list closed, Esc goes on to the parent (a dialog around the field would close).
    await user.keyboard("{Escape}");
    expect(escaped).toHaveBeenCalledTimes(1);
  });

  test("Down opens a closed list; Tab closes it and moves on without picking", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(
      <>
        <Harness onPick={onPick} />
        <button type="button">다음</button>
      </>,
    );
    await user.click(box());
    await user.keyboard("{Escape}{ArrowDown}");
    expect(screen.getByRole("listbox")).toBeTruthy();
    await user.tab();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "다음" }));
  });

  test("an open list takes the Enter even with nothing to pick, so a text that is not a SKU is never submitted", async () => {
    const user = userEvent.setup();
    const submitted = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={submitted}>
        <Harness list={{ kind: "loading" }} initialText="TW" />
      </form>,
    );
    await user.click(box());
    await user.keyboard("{Enter}");
    expect(submitted).not.toHaveBeenCalled();
    // The list closed with Esc: Enter is the form's again.
    await user.keyboard("{Escape}{Enter}");
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  test("hover moves the active option but does not pick; a press picks, and the input keeps the focus", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    await user.click(box());
    await user.hover(screen.getAllByRole("option")[2]);
    expect(active()?.textContent).toContain("TWL-3060-GY");
    expect(onPick).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole("option")[2]);
    expect(onPick).toHaveBeenCalledWith(options[2]);
    expect(document.activeElement).toBe(box());
  });

  test("an option the parent marks as taken is not picked and says why", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<Harness onPick={onPick} disabledIds={new Set(["p-1"])} />);
    await user.click(box());
    const first = screen.getAllByRole("option")[0];
    expect(first.getAttribute("aria-disabled")).toBe("true");
    expect(first.textContent).toContain("이미 추가됨");
    await user.keyboard("{Enter}");
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("states", () => {
  test("loading: one line with a spinner and no option", async () => {
    const user = userEvent.setup();
    render(<Harness list={{ kind: "loading" }} />);
    await user.click(box());
    expect(screen.getByRole("listbox").textContent).toBe("상품을 찾는 중입니다");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(box().getAttribute("aria-activedescendant")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("상품을 찾는 중입니다");
  });

  test("no product at all is told apart from no match", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness list={{ kind: "ready", options: [] }} />);
    await user.click(box());
    expect(screen.getByRole("listbox").textContent).toBe("이 조직에 등록된 상품이 없습니다. 상품이 준비되어야 입고할 수 있습니다.");
    unmount();

    render(<Harness list={{ kind: "ready", options: [] }} initialText="TWL-9" />);
    await user.click(box());
    expect(screen.getByRole("listbox").textContent).toBe('"TWL-9"와 일치하는 SKU가 없습니다. 코드를 다시 확인하세요.');
    expect(screen.getByRole("status").textContent).toBe('"TWL-9"와 일치하는 SKU가 없습니다. 코드를 다시 확인하세요.');
  });

  test("a failed read is one row with 다시 시도: Enter and a press both retry, and the text stays", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<Harness list={{ kind: "error", onRetry }} initialText="TWL" />);
    await user.click(box());
    const row = screen.getByRole("option");
    expect(row.textContent).toContain("상품을 불러오지 못했습니다.");
    expect(within(row).getByText("다시 시도")).toBeTruthy();
    expect(active()).toBe(row);
    await user.keyboard("{Enter}");
    expect(onRetry).toHaveBeenCalledTimes(1);
    await user.click(row);
    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(box().value).toBe("TWL");
    expect(document.activeElement).toBe(box());
  });

  test("a locked input opens no list", async () => {
    const user = userEvent.setup();
    render(<Harness readOnly />);
    await user.click(box());
    await user.keyboard("{ArrowDown}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box().readOnly).toBe(true);
  });

  test("a disabled input is not focusable, opens no list and takes no keys", async () => {
    const user = userEvent.setup();
    render(<Harness disabled />);
    expect(box().disabled).toBe(true);
    await user.click(box());
    await user.keyboard("{ArrowDown}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).not.toBe(box());
  });

  test("a list that is open when the input gets locked closes, and the parent hears it", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const { rerender } = render(<Harness onOpenChange={onOpenChange} />);
    await user.click(box());
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    rerender(<Harness onOpenChange={onOpenChange} readOnly />);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  test("the no-match sentence picks 과 or 와 by how the last syllable is read (8 팔 -> 과, 9 구 -> 와)", async () => {
    const user = userEvent.setup();
    const empty: SkuList = { kind: "ready", options: [] };
    const { unmount } = render(<Harness list={empty} initialText="TWL-9" />);
    await user.click(box());
    expect(screen.getByRole("listbox").textContent).toBe('"TWL-9"와 일치하는 SKU가 없습니다. 코드를 다시 확인하세요.');
    unmount();
    render(<Harness list={empty} initialText="TWL-8" />);
    await user.click(box());
    expect(screen.getByRole("listbox").textContent).toBe('"TWL-8"과 일치하는 SKU가 없습니다. 코드를 다시 확인하세요.');
  });

  test("the parent hears when the list opens and closes (it reads only while the list is open)", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness onOpenChange={onOpenChange} />);
    await user.click(box());
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  test("a picked SKU opens nothing on focus; typing starts the search again", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(box());
    await user.keyboard("{Enter}");
    await user.tab();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(box());
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.keyboard("x");
    expect(screen.getByRole("listbox")).toBeTruthy();
  });
});
