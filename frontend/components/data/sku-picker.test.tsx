import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import type { ApiResult } from "@/lib/api";
import { QueryProvider } from "@/lib/query";
import { SkuPicker, type SkuPickerChoice, type SkuPickerContext } from "./sku-picker";

const orgId = "org-1";
const asOf = "2026-12-09T07:38:00Z";

// ---- a small fake of GET stock-balances/ ----------------------------------------------------------------------------------
// 20 products sorted by SKU: the first of each ten has no sellable stock (판매 불가). Cursors are plain offsets.
type Row = { product: { id: string; sku: string; name: string }; on_hand: number; reserved: number; available: number; updated_at: string };
function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    const available = n % 10 === 1 ? 0 : n * 3;
    return {
      product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: n === 2 ? "아주 아주 긴 이름의 프리미엄 워싱 린넨 침구 4종 세트 퀸 사이즈 아이보리 (이불 커버, 베개 커버 포함)" : `수건 ${n}호` },
      on_hand: available + 5,
      reserved: 5,
      available,
      updated_at: "2026-12-08T05:00:00Z",
    };
  });
}

let catalog: Row[] = [];
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;
const lost: ApiResult = { kind: "unavailable" };

function serve(path: string): ApiResult {
  const query = new URL(path, "http://localhost").searchParams;
  const q = (query.get("q") ?? "").toLowerCase();
  const state = query.get("stock_state");
  const size = Number(query.get("page_size") ?? 50);
  const offset = Number(query.get("cursor") ?? 0);
  const matching = catalog.filter(
    (row) =>
      (!q || row.product.sku.toLowerCase().startsWith(q) || row.product.name.toLowerCase().includes(q)) &&
      (!state || (state === "AVAILABLE" ? row.available > 0 : row.available === 0)),
  );
  const results = matching.slice(offset, offset + size);
  return ok({
    count: matching.length,
    next_cursor: offset + size < matching.length ? String(offset + size) : null,
    previous_cursor: offset > 0 ? String(Math.max(0, offset - size)) : null,
    as_of: asOf,
    results,
  });
}

const paths = () => api.apiFetch.mock.calls.map(([path]) => String(path)).filter((path) => path.includes("stock-balances/"));

// ---- harness --------------------------------------------------------------------------------------------------------------
let picks: SkuPickerChoice[] = [];

function Harness({ context, added, locked, disabled }: { context: SkuPickerContext; added?: string[]; locked?: boolean; disabled?: boolean }) {
  const [value, setValue] = useState<SkuPickerChoice["product"] | null>(null);
  return (
    <QueryProvider userId="user-1" orgId={orgId}>
      <span id="label">SKU</span>
      <SkuPicker
        id="trigger"
        labelId="label"
        context={context}
        value={value}
        onPick={(choice) => {
          picks.push(choice);
          setValue(choice.product);
        }}
        addedIds={added ? new Set(added) : undefined}
        locked={locked}
        disabled={disabled}
      />
    </QueryProvider>
  );
}

const trigger = () => document.getElementById("trigger") as HTMLButtonElement;
const dialog = () => screen.getByRole("dialog");
const search = () => within(dialog()).getByRole("combobox", { name: "SKU 또는 상품명 검색" }) as HTMLInputElement;
const options = () => within(dialog()).queryAllByRole("option");
const nextButton = () => within(dialog()).getByRole("button", { name: "다음" });
const prevButton = () => within(dialog()).getByRole("button", { name: "이전" });

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(trigger());
  await within(await screen.findByRole("dialog")).findAllByRole("option");
}

function stubMedia(matches: Record<string, boolean>) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: matches[query] ?? false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

beforeEach(() => {
  picks = [];
  catalog = makeRows(20);
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => serve(path));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the trigger", () => {
  test("a button that names the field, shows the hint, and carries no aria-invalid; it opens nothing by itself", () => {
    render(<Harness context="receipt" />);
    expect(trigger().tagName).toBe("BUTTON");
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "SKU SKU를 검색해 선택하세요" })).toBe(trigger());
    expect(trigger().hasAttribute("aria-invalid")).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(paths()).toEqual([]);
  });

  test("the invalid look is a border class only, not aria-invalid", () => {
    const { rerender } = render(
      <QueryProvider userId="user-1" orgId={orgId}>
        <SkuPicker id="trigger" labelId="x" context="receipt" value={null} onPick={() => {}} invalid describedBy="help" />
      </QueryProvider>,
    );
    expect(trigger().className).toContain("border-invalid");
    expect(trigger().hasAttribute("aria-invalid")).toBe(false);
    expect(trigger().getAttribute("aria-describedby")).toBe("help");
    rerender(
      <QueryProvider userId="user-1" orgId={orgId}>
        <SkuPicker id="trigger" labelId="x" context="receipt" value={null} onPick={() => {}} />
      </QueryProvider>,
    );
    expect(trigger().className).not.toContain("border-invalid");
  });

  test("a locked trigger keeps the focus and opens nothing; a disabled one is a real disabled button", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness context="receipt" locked />);
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(trigger().disabled).toBe(false);
    await user.click(trigger());
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();
    render(<Harness context="order" disabled />);
    expect(trigger().disabled).toBe(true);
  });
});

describe("opening", () => {
  test("a dialog titled SKU 선택 with the context line; the focus is in the search input; the first page of 8 is read", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    expect(dialog().getAttribute("data-slot")).toBe("dialog-content");
    expect(within(dialog()).getByRole("heading", { name: "SKU 선택" })).toBeTruthy();
    expect(dialog().getAttribute("aria-describedby")).toBeTruthy();
    expect(within(dialog()).getByText("입고할 상품을 고르세요.")).toBeTruthy();
    expect(document.activeElement).toBe(search());
    expect(search().getAttribute("autocomplete")).toBe("off");
    expect(search().getAttribute("spellcheck")).toBe("false");
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(paths()).toEqual([`/api/v1/organizations/${orgId}/stock-balances/?page_size=8`]);
    expect(options()).toHaveLength(8);
  });

  test("below 768px it is a full-screen sheet whose head clears the safe area; the focus is still in the search", async () => {
    stubMedia({ "(max-width: 767.98px)": true });
    const user = userEvent.setup();
    render(<Harness context="order" />);
    await open(user);
    expect(dialog().getAttribute("data-slot")).toBe("sheet-content");
    expect(dialog().className).toContain("inset-0");
    expect(document.activeElement).toBe(search());
    expect(dialog().innerHTML).toContain("safe-area-inset-top");
  });

  test("Esc closes it from the search, from the filter and from a page button, and the focus goes back to the trigger", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    for (const place of [() => search(), () => within(dialog()).getByRole("radio", { checked: true }), () => nextButton()]) {
      await open(user);
      place().focus();
      expect(document.activeElement).toBe(place());
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(trigger());
    }
    expect(picks).toEqual([]);
  });

  test("Esc while an IME composes does not close the modal", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    fireEvent.compositionStart(search());
    fireEvent.keyDown(search(), { key: "Escape", isComposing: true, keyCode: 229 });
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.compositionEnd(search());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("Tab stays inside the modal", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    for (let step = 0; step < 14; step += 1) {
      await user.tab();
      expect(dialog().contains(document.activeElement)).toBe(true);
    }
    for (let step = 0; step < 14; step += 1) {
      await user.tab({ shift: true });
      expect(dialog().contains(document.activeElement)).toBe(true);
    }
  });

  test("it starts empty on every opening", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.type(search(), "TWL-4005");
    await waitFor(() => expect(options()).toHaveLength(1));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await open(user);
    expect(search().value).toBe("");
    expect(options()).toHaveLength(8);
  });
});

describe("the search", () => {
  test("it is a combobox over the listbox with aria-activedescendant on the active row", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const listbox = within(dialog()).getByRole("listbox");
    expect(search().getAttribute("aria-controls")).toBe(listbox.id);
    expect(search().getAttribute("aria-expanded")).toBe("true");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
  });

  test("the read starts 250ms after the typing stops, not for every key; the text can be a SKU prefix or part of a name", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.type(search(), "TWL-400");
    expect(paths()).toHaveLength(1);
    await waitFor(() => expect(paths().at(-1)).toBe(`/api/v1/organizations/${orgId}/stock-balances/?page_size=8&q=TWL-400`));
    expect(paths()).toHaveLength(2);
    await user.clear(search());
    await user.type(search(), "수건 12");
    await waitFor(() => expect(options()).toHaveLength(1));
    expect(paths().at(-1)).toContain(new URLSearchParams({ q: "수건 12" }).toString());
  });

  test("the rows of the earlier text stay with aria-busy while the next is read; no skeleton before 300ms, no fade for a key", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const waiting: (() => void)[] = [];
    api.apiFetch.mockImplementation((path: string) => new Promise<ApiResult>((resolve) => waiting.push(() => resolve(serve(path)))));
    const listbox = within(dialog()).getByRole("listbox");
    await user.type(search(), "T");
    // The text waits for its 250ms: the rows are still there and the list says it is busy.
    expect(listbox.getAttribute("aria-busy")).toBe("true");
    expect(options()).toHaveLength(8);
    await waitFor(() => expect(paths()).toHaveLength(2));
    expect(options()).toHaveLength(8);
    expect(document.querySelector("[data-slot=skeleton-group]")).toBeNull();
    waiting.forEach((resolve) => resolve());
    await waitFor(() => expect(listbox.getAttribute("aria-busy")).toBeNull());
    // The list element is the same one: it is not remounted or faded by a key.
    expect(within(dialog()).getByRole("listbox")).toBe(listbox);
    expect(listbox.className).not.toContain("page-enter");
  });

  test("a read that runs past 300ms shows the skeleton in place of the rows", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    api.apiFetch.mockImplementation(() => new Promise<ApiResult>(() => {}));
    await user.type(search(), "Z");
    await waitFor(() => expect(document.querySelector("[data-slot=skeleton-group]")).not.toBeNull(), { timeout: 2000 });
    expect(within(dialog()).queryAllByRole("option")).toHaveLength(0);
  });

  test("Up and Down move the active row and stop at the ends; Enter picks it, closes, and the focus returns to the trigger", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[2].id);
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    for (let step = 0; step < 12; step += 1) await user.keyboard("{ArrowDown}");
    expect(search().getAttribute("aria-activedescendant")).toBe(options()[7].id);
    await user.keyboard("{ArrowUp}{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(picks).toHaveLength(1);
    expect(picks[0].product.sku).toBe("TWL-4007");
    expect(picks[0].asOf).toBe(asOf);
    expect(document.activeElement).toBe(trigger());
    expect(trigger().textContent).toContain("TWL-4007");
    expect(trigger().textContent).toContain("수건 7호");
  });

  test("a click on a row picks it too; hovering does not", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.hover(options()[3]);
    expect(picks).toEqual([]);
    expect(options()[3].getAttribute("aria-selected")).toBe("true");
    await user.click(options()[3]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(picks[0].product.sku).toBe("TWL-4004");
  });

  test("while an IME composes, Enter and the arrows do nothing (isComposing or keyCode 229)", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const first = options()[0].id;
    fireEvent.compositionStart(search());
    fireEvent.keyDown(search(), { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(search(), { key: "ArrowDown", keyCode: 229 });
    fireEvent.keyDown(search(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(search(), { key: "Enter", keyCode: 229 });
    expect(search().getAttribute("aria-activedescendant")).toBe(first);
    expect(picks).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.compositionEnd(search());
  });

  test("a Korean search starts 250ms after the typing stops although the last syllable is still composing (no compositionend)", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    fireEvent.compositionStart(search());
    fireEvent.change(search(), { target: { value: "수" } });
    fireEvent.change(search(), { target: { value: "수ㄱ" } });
    fireEvent.change(search(), { target: { value: "수건" } });
    // Still composing: the read waits only for the debounce, and only the last value is sent.
    expect(paths()).toHaveLength(1);
    await waitFor(() => expect(paths()).toHaveLength(2), { timeout: 2000 });
    expect(paths().at(-1)).toContain(new URLSearchParams({ q: "수건" }).toString());
    await waitFor(() => expect(options()).toHaveLength(8));
    // Enter and the arrows are still held back until the composition ends.
    fireEvent.keyDown(search(), { key: "Enter", isComposing: true });
    expect(picks).toEqual([]);
    fireEvent.compositionEnd(search());
  });

  test("a composition cut short by closing the modal does not swallow the Esc of the next opening", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    fireEvent.compositionStart(search());
    await user.click(within(dialog()).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await open(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a click on a row of an earlier text, or before the typed text is sent, does not pick", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const waiting: (() => void)[] = [];
    api.apiFetch.mockImplementation((path: string) => new Promise<ApiResult>((resolve) => waiting.push(() => resolve(serve(path)))));
    // Before the 250ms: the text is not sent, the rows are the first page's.
    await user.type(search(), "TWL-4005");
    await user.click(options()[0]);
    expect(picks).toEqual([]);
    // After the send, before the answer: the rows are placeholders of the earlier read.
    await waitFor(() => expect(paths()).toHaveLength(2));
    await user.click(options()[0]);
    expect(picks).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    waiting.forEach((resolve) => resolve());
    await waitFor(() => expect(options()).toHaveLength(1));
    await user.click(options()[0]);
    await waitFor(() => expect(picks).toHaveLength(1));
    expect(picks[0].product.sku).toBe("TWL-4005");
  });

  test("the skeleton shows only where no rows are kept: never over a cached page that is read again", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(within(dialog()).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Open again with a read that never answers: the cached first page stays on screen, with no skeleton, past 300ms.
    api.apiFetch.mockImplementation(() => new Promise<ApiResult>(() => {}));
    await user.click(trigger());
    await within(await screen.findByRole("dialog")).findAllByRole("option");
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(document.querySelector("[data-slot=skeleton-group]")).toBeNull();
    expect(options()).toHaveLength(8);
  });

  test("Enter before the text is read sends it at once instead of picking a row of the earlier text", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.type(search(), "TWL-4005{Enter}");
    expect(picks).toEqual([]);
    await waitFor(() => expect(options()).toHaveLength(1));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(picks).toHaveLength(1));
    expect(picks[0].product.sku).toBe("TWL-4005");
  });
});

describe("the status filter", () => {
  test("a Radix ToggleGroup radiogroup 「판매 상태」 with 전체, 판매 가능, 판매 불가; one tab stop (roving tabindex), the arrows move the focus and Enter or Space picks", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const group = within(dialog()).getByRole("radiogroup", { name: "판매 상태" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent?.slice(0, radio.textContent.length / 2))).toEqual(["전체", "판매 가능", "판매 불가"]);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");

    // One Tab stop: from the search, Tab lands on the pressed radio (the others are not tab stops), and the next Tab leaves the group.
    await user.tab();
    expect(document.activeElement).toBe(radios[0]);
    expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(radios[1]);
    expect(radios.map((radio) => radio.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{Enter}");
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    await waitFor(() => expect(paths().at(-1)).toContain("stock_state=AVAILABLE"));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(radios[2]);
    await user.keyboard(" ");
    await waitFor(() => expect(paths().at(-1)).toContain("stock_state=OUT_OF_STOCK"));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(radios[0]);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(radios[2]);
    // A keyboard move keeps the focus on the radio; pressing the pressed one changes nothing.
    await user.keyboard("{Enter}");
    expect(radios[2].getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(radios[2]);
    expect(document.activeElement).not.toBe(search());
  });

  test("each radio is 44px high at phone width", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    for (const radio of within(dialog()).getAllByRole("radio")) expect(radio.className).toContain("max-md:min-h-11");
  });

  test("the filter reads the first page again: no cursor, and 판매 불가 lists only products with no sellable stock", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(nextButton());
    await waitFor(() => expect(paths().at(-1)).toContain("cursor=8"));
    await user.click(within(dialog()).getByRole("radio", { name: "판매 불가" }));
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(paths().at(-1)).toBe(`/api/v1/organizations/${orgId}/stock-balances/?page_size=8&stock_state=OUT_OF_STOCK`);
    expect(within(dialog()).getByText("1 / 1")).toBeTruthy();
  });

  test("a new search text also drops the cursor", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    await user.type(search(), "TWL");
    await waitFor(() => expect(paths().at(-1)).toBe(`/api/v1/organizations/${orgId}/stock-balances/?page_size=8&q=TWL`));
    expect(within(dialog()).getByText("1 / 3")).toBeTruthy();
  });
});

describe("the list", () => {
  test("receipt: a name, a SKU in mono, and a 판매 상태 badge, with no number", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    expect(within(dialog()).getByText("판매 상태", { selector: "span" })).toBeTruthy();
    const first = options()[0];
    expect(first.textContent).toContain("수건 1호");
    expect(first.textContent).toContain("TWL-4001");
    expect(first.querySelector("[data-slot=status-badge]")?.getAttribute("data-status")).toBe("OUT_OF_STOCK");
    expect(first.querySelector("[data-slot=status-badge]")?.textContent).toBe("판매 불가");
    expect(first.querySelector("[data-slot=status-badge] svg")?.getAttribute("width")).toBe("12");
    expect(options()[1].querySelector("[data-slot=status-badge]")?.textContent).toBe("판매 가능");
    // No number of stock anywhere in the receipt list (Decisions 111): not the sellable count, not the real stock.
    for (const row of options()) expect(row.textContent).not.toMatch(/\d{2,}개|\d+ \d+/);
  });

  test("order: the head says 판매 가능 (참고) and each row has the number in tabular type, spoken as 판매 가능 n개, in text-default even at 0", async () => {
    const user = userEvent.setup();
    render(<Harness context="order" />);
    await open(user);
    expect(within(dialog()).getByText("판매 가능 (참고)")).toBeTruthy();
    const zero = options()[0];
    const number = zero.querySelector(".num")!;
    expect(number.textContent).toBe("판매 가능 0개");
    expect(number.className).toContain("text-default");
    expect(number.className).not.toContain("text-warning-text");
    expect(number.className).toContain("text-num-key");
    expect(number.querySelectorAll(".sr-only")).toHaveLength(2);
    expect(options()[1].querySelector(".num")!.textContent).toBe("판매 가능 6개");
    expect(zero.querySelector("[data-slot=status-badge]")).toBeNull();
  });

  test("rows are one fixed height and the name takes one line with its full text in title", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const long = options()[1];
    expect(long.className).toContain("h-15");
    expect(long.getAttribute("title")).toContain("프리미엄 워싱 린넨 침구 4종 세트 퀸 사이즈 아이보리");
    expect(long.querySelector(".truncate")?.textContent).toContain("프리미엄 워싱 린넨");
    // The list area has one height for any number of rows (516px: 36px head and 8 rows), and scrolls inside only when the screen is short.
    const scroller = dialog().querySelector(".overflow-y-auto")!;
    expect(scroller.className).toContain("h-129");
    expect(dialog().className).toContain("overflow-hidden");
  });

  test("the count line says the range and the total with the server's time, as a status", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const count = within(dialog()).getByText("1–8 / 20개");
    expect(count.getAttribute("role")).toBe("status");
    expect(within(dialog()).getByText("12-09 16:38")).toBeTruthy();
    expect(dialog().textContent).toContain("12-09 16:38 기준");
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("9–16 / 20개")).toBeTruthy());
  });
});

describe("the pager", () => {
  test("총 n개, 이전, 「1 / n」, 다음; the buttons are aria-disabled at the ends, never disabled", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    expect(within(dialog()).getByText("총 20개")).toBeTruthy();
    expect(within(dialog()).getByText("1 / 3")).toBeTruthy();
    expect(prevButton().getAttribute("aria-disabled")).toBe("true");
    expect(prevButton().hasAttribute("disabled")).toBe(false);
    expect(nextButton().getAttribute("aria-disabled")).toBe("false");
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("3 / 3")).toBeTruthy());
    expect(options()).toHaveLength(4);
    expect(nextButton().getAttribute("aria-disabled")).toBe("true");
    expect(nextButton().hasAttribute("disabled")).toBe(false);
    expect(prevButton().getAttribute("aria-disabled")).toBe("false");
    // The cursor of the next page is the one the server gave, as received.
    expect(paths().filter((path) => path.includes("cursor="))).toEqual([
      `/api/v1/organizations/${orgId}/stock-balances/?page_size=8&cursor=8`,
      `/api/v1/organizations/${orgId}/stock-balances/?page_size=8&cursor=16`,
    ]);
    await user.click(prevButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
  });

  test("a press on an end button does nothing and the focus stays on it", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    prevButton().focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(prevButton());
    expect(within(dialog()).getByText("1 / 3")).toBeTruthy();
    expect(paths()).toHaveLength(1);
  });

  test("a mouse press on a page button returns the focus to the search; a keyboard press keeps it on the button", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(document.activeElement).toBe(search());

    nextButton().focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(within(dialog()).getByText("3 / 3")).toBeTruthy());
    expect(document.activeElement).toBe(nextButton());
    // At the last page the button is aria-disabled and still holds the focus, so it is not lost.
    expect(nextButton().getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(nextButton());

    prevButton().focus();
    await user.keyboard(" ");
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(document.activeElement).toBe(prevButton());
  });

  test("on a touch screen (pointer: coarse) a press does not move the focus, so the keyboard does not come back", async () => {
    stubMedia({ "(pointer: coarse)": true });
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(document.activeElement).toBe(nextButton());
    await user.click(within(dialog()).getByRole("radio", { name: "판매 가능" }));
    await waitFor(() => expect(paths().at(-1)).toContain("stock_state=AVAILABLE"));
    expect(document.activeElement).toBe(within(dialog()).getByRole("radio", { name: "판매 가능" }));
  });

  test("a mouse press on a filter returns the focus to the search", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(within(dialog()).getByRole("radio", { name: "판매 가능" }));
    expect(document.activeElement).toBe(search());
  });

  test("the keys are hinted for a keyboard (hidden on touch)", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const hint = within(dialog()).getByText("↑↓ 이동 · Enter 선택 · Esc 닫기");
    expect(hint.className).toContain("pointer-coarse:hidden");
    expect(hint.className).toContain("max-md:hidden");
  });
});

describe("products already on the draft (order)", () => {
  test("shown as 이미 추가됨 in text-muted, aria-disabled, and not pickable by a click or by Enter, which says so", async () => {
    const user = userEvent.setup();
    render(<Harness context="order" added={["p-2"]} />);
    await open(user);
    const added = options()[1];
    expect(added.getAttribute("aria-disabled")).toBe("true");
    expect(options()[0].getAttribute("aria-disabled")).toBe("false");
    expect(added.textContent).toContain("이미 추가됨");
    expect(added.querySelector(".num")).toBeNull();
    expect(added.querySelector(".text-caption")?.className).toContain("text-muted");
    expect(added.querySelector(".truncate")?.className).toContain("text-muted");

    await user.click(added);
    expect(picks).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await waitFor(() => expect(within(dialog()).getAllByRole("status").some((node) => node.textContent === "이미 추가된 상품입니다")).toBe(true));

    // The same by the keyboard: the row is reachable (active) but picks nothing.
    await user.keyboard("{ArrowUp}{ArrowDown}");
    expect(search().getAttribute("aria-activedescendant")).toBe(added.id);
    await user.keyboard("{Enter}");
    expect(picks).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(within(dialog()).getAllByRole("status").filter((node) => node.textContent === "이미 추가된 상품입니다")).toHaveLength(1);
  });

  test("the receipt modal has no such state: nothing is added there", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    expect(dialog().textContent).not.toContain("이미 추가됨");
    expect(within(dialog()).getByText("입고할 상품을 고르세요.")).toBeTruthy();
  });

  test("the context line of the order modal says an added product cannot be picked", async () => {
    const user = userEvent.setup();
    render(<Harness context="order" />);
    await open(user);
    expect(within(dialog()).getByText("주문에 넣을 상품을 고르세요. 이미 넣은 상품은 고를 수 없습니다.")).toBeTruthy();
  });
});

describe("states outside the listbox", () => {
  test("no result: a status with the text, the 검색어와 필터 지우기 action; it clears the text and the filter and returns to the search", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(within(dialog()).getByRole("radio", { name: "판매 불가" }));
    await user.type(search(), "zzz");
    const message = await within(dialog()).findByText("「zzz」에 맞는 상품이 없습니다");
    expect(message.closest("[role=status]")).toBeTruthy();
    expect(within(dialog()).getByRole("listbox", { hidden: true }).hasAttribute("hidden")).toBe(true);
    expect(options()).toHaveLength(0);
    // The count says 0 and is not announced a second time.
    expect(within(dialog()).getByText("0개").getAttribute("aria-live")).toBe("off");
    const clear = within(dialog()).getByRole("button", { name: "검색어와 필터 지우기" });
    await user.click(clear);
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());
    expect(within(dialog()).getByRole("radio", { name: "전체" }).getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(options()).toHaveLength(8));
  });

  test("a filter with no match and no text says 조건에 맞는 상품이 없습니다", async () => {
    const user = userEvent.setup();
    catalog = makeRows(20).map((row) => ({ ...row, available: 4 }));
    render(<Harness context="receipt" />);
    await open(user);
    await user.click(within(dialog()).getByRole("radio", { name: "판매 불가" }));
    expect(await within(dialog()).findByText("조건에 맞는 상품이 없습니다")).toBeTruthy();
  });

  test("a long text wraps inside the modal", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    await user.type(search(), "a".repeat(60));
    const message = await within(dialog()).findByText(`「${"a".repeat(60)}」에 맞는 상품이 없습니다`);
    expect(message.className).toContain("overflow-wrap:anywhere");
  });

  test("no product at all: 선택할 수 있는 상품이 없습니다, no clear action, in both contexts", async () => {
    const user = userEvent.setup();
    catalog = [];
    const { unmount } = render(<Harness context="receipt" />);
    await user.click(trigger());
    expect(await within(await screen.findByRole("dialog")).findByText("선택할 수 있는 상품이 없습니다")).toBeTruthy();
    expect(within(dialog()).getByText("이 조직에 등록된 상품이 없습니다.").closest("[role=status]")).toBeTruthy();
    expect(within(dialog()).queryByRole("button", { name: "검색어와 필터 지우기" })).toBeNull();
    expect(within(dialog()).getByText("총 0개")).toBeTruthy();
    unmount();
    render(<Harness context="order" />);
    await user.click(trigger());
    expect(await within(await screen.findByRole("dialog")).findByText("선택할 수 있는 상품이 없습니다")).toBeTruthy();
  });

  test("every product is already on the draft: the same state, with its own sentence", async () => {
    const user = userEvent.setup();
    catalog = makeRows(2);
    render(<Harness context="order" added={["p-1", "p-2"]} />);
    await user.click(trigger());
    expect(await within(await screen.findByRole("dialog")).findByText("선택할 수 있는 상품이 없습니다")).toBeTruthy();
    expect(within(dialog()).getByText("이 조직의 모든 상품이 이미 이 주문에 들어 있습니다.")).toBeTruthy();
    expect(options()).toHaveLength(0);
    expect(within(dialog()).queryByRole("button", { name: "검색어와 필터 지우기" })).toBeNull();
  });

  test("with a search text a row that is already added still shows as such (it is not the empty state)", async () => {
    const user = userEvent.setup();
    catalog = makeRows(2);
    render(<Harness context="order" added={["p-1", "p-2"]} />);
    await user.click(trigger());
    await screen.findByRole("dialog");
    await user.type(search(), "TWL");
    await waitFor(() => expect(paths().at(-1)).toContain("q=TWL"));
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(options().every((row) => row.getAttribute("aria-disabled") === "true")).toBe(true);
  });

  test("a failed read is an alert with a retry; the retry reads again and the rows come back", async () => {
    const user = userEvent.setup();
    api.apiFetch.mockImplementation(async () => lost);
    render(<Harness context="receipt" />);
    await user.click(trigger());
    const alert = await within(await screen.findByRole("dialog")).findByRole("alert", {}, { timeout: 3000 });
    expect(alert.getAttribute("data-slot")).toBe("inline-alert");
    expect(alert.textContent).toContain("상품 목록을 불러오지 못했습니다");
    expect(options()).toHaveLength(0);
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    await user.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    // After the retry the focus is on the search, not lost with the alert.
    expect(document.activeElement).toBe(search());
  }, 10_000);

  // Issue #86: the alert and its button stay mounted while the retry reads, so a keyboard press never drops the focus to the dialog.
  async function failedAlert(user: ReturnType<typeof userEvent.setup>) {
    api.apiFetch.mockImplementation(async () => lost);
    render(<Harness context="receipt" />);
    await user.click(trigger());
    const alert = await within(await screen.findByRole("dialog")).findByRole("alert", {}, { timeout: 3000 });
    return { alert, button: within(alert).getByRole("button", { name: "다시 불러오기" }) as HTMLButtonElement };
  }

  test("a keyboard retry that fails again keeps the focus on the same button, also while it reads", async () => {
    const user = userEvent.setup();
    const { alert, button } = await failedAlert(user);
    button.focus();
    const reads = paths().length;
    await user.keyboard("{Enter}");
    await waitFor(() => expect(paths().length).toBeGreaterThan(reads));
    const afterFirstPress = paths().length;
    // Under way: the same alert and the same button are still there, busy, with the focus on them.
    expect(within(dialog()).getByRole("alert")).toBe(alert);
    expect(within(alert).getByRole("button", { name: "다시 불러오기" })).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(alert.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(button);
    // Pressing again while it reads sends nothing more (the library's own retry waits 500ms, so the count is read at once).
    await user.keyboard("{Enter}");
    expect(paths().length).toBe(afterFirstPress);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull(), { timeout: 5000 });
    expect(paths().length).toBeGreaterThan(reads);
    // Failed again: the alert is the same one and the focus is still on the button.
    expect(within(dialog()).getByRole("alert")).toBe(alert);
    expect(document.activeElement).toBe(button);
    expect(options()).toHaveLength(0);
    // The failure is said once more in the status line.
    expect(within(dialog()).getByText("상품 목록을 불러오지 못했습니다", { selector: "span" })).toBeTruthy();
  }, 15_000);

  test("a keyboard retry that works moves the focus to the search, like a mouse press does", async () => {
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    button.focus();
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(search());
  }, 10_000);

  test("a keyboard retry that works leaves the focus alone when the person has moved on meanwhile", async () => {
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    button.focus();
    api.apiFetch.mockImplementation(async (path: string) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return serve(path);
    });
    await user.keyboard("{Enter}");
    const filter = within(dialog()).getByRole("radio", { name: "판매 가능" });
    filter.focus();
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(document.activeElement).toBe(filter);
  }, 10_000);

  test("a keyboard retry that ends in another view does not leave a focus move behind for a later alert closed by touch", async () => {
    stubMedia({ "(pointer: coarse)": true });
    const user = userEvent.setup();
    const { button } = await failedAlert(user);
    // The first view's retry works late; the filtered view (판매 가능) fails.
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path.includes("stock_state")) return lost;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return serve(path);
    });
    button.focus();
    await user.keyboard("{Enter}");
    const filter = within(dialog()).getByRole("radio", { name: "판매 가능" });
    filter.focus();
    await user.keyboard("{Enter}");
    // The first retry has answered by now; the second view shows its own failure.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const alert = await within(dialog()).findByRole("alert", {}, { timeout: 5000 });
    api.apiFetch.mockImplementation(async (path: string) => serve(path));
    // A touch press (detail > 0, coarse pointer) moves no focus; the old keyboard retry must not move it either.
    await user.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(document.activeElement).not.toBe(search());
  }, 15_000);

  test("offline the retry does not leave the button busy for ever, the failure stays, and the read goes on when the network is back", async () => {
    const user = userEvent.setup();
    const { alert, button } = await failedAlert(user);
    button.focus();
    onlineManager.setOnline(false);
    try {
      api.apiFetch.mockImplementation(async (path: string) => serve(path));
      await user.keyboard("{Enter}");
      // Paused: nothing is read, but the person can press again, the failure is still said, and the focus stays.
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
      expect(within(alert).getByRole("button", { name: "다시 불러오기" })).toBe(button);
      expect(alert.textContent).toContain("상품 목록을 불러오지 못했습니다");
      expect(options()).toHaveLength(0);
      expect(document.activeElement).toBe(button);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() => expect(options()).toHaveLength(8));
    expect(within(dialog()).queryByRole("alert")).toBeNull();
  }, 15_000);

  // The first page is read, then the text changes: `keepPreviousData` keeps the earlier text's page as placeholder data while the new text is read again.
  test("a read of another text that failed, then a keyboard retry offline: the alert, the button and the focus stay, and the earlier text's rows are not shown as results", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    api.apiFetch.mockImplementation(async (path: string) => (path.includes("q=") ? lost : serve(path)));
    await user.type(search(), "TWL");
    const alert = await within(dialog()).findByRole("alert", {}, { timeout: 8000 });
    const button = within(alert).getByRole("button", { name: "다시 불러오기" }) as HTMLButtonElement;
    expect(options()).toHaveLength(0);
    button.focus();
    onlineManager.setOnline(false);
    try {
      await user.keyboard("{Enter}");
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
      expect(within(dialog()).getByRole("alert")).toBe(alert);
      expect(within(alert).getByRole("button", { name: "다시 불러오기" })).toBe(button);
      expect(document.activeElement).toBe(button);
      expect(options()).toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  }, 25_000);
});

describe("motion", () => {
  test("the modal uses the dialog and sheet entrances of the tokens, and a new page fades in with the page-enter class", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    expect(dialog().className).toContain("motion-dialog");
    expect(within(dialog()).getByRole("listbox").className).not.toContain("page-enter");
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(within(dialog()).getByRole("listbox").className).toContain("page-enter");
  });

  test("the page fade goes away when a text, a filter or the clear action asks for the first page again", async () => {
    const user = userEvent.setup();
    render(<Harness context="receipt" />);
    await open(user);
    const faded = () => within(dialog()).getByRole("listbox", { hidden: true }).className.includes("page-enter");
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(faded()).toBe(true);
    await user.type(search(), "T");
    expect(faded()).toBe(false);
    await waitFor(() => expect(within(dialog()).getByText("1 / 3")).toBeTruthy());
    expect(faded()).toBe(false);
    await user.click(nextButton());
    await waitFor(() => expect(within(dialog()).getByText("2 / 3")).toBeTruthy());
    expect(faded()).toBe(true);
    await user.click(within(dialog()).getByRole("radio", { name: "판매 가능" }));
    await waitFor(() => expect(within(dialog()).getByText(/1 \/ \d/)).toBeTruthy());
    expect(faded()).toBe(false);
  });
});
