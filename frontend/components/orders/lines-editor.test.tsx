import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), ...api }));

import type { ApiResult } from "@/lib/api";
import { visibleLineErrors, type DraftLine } from "@/lib/order-lines";
import { QueryProvider } from "@/lib/query";
import { watchShake } from "../../tests/shake-watch";
import { LinesEditor, type LinesEditorHandle } from "./lines-editor";

const orgId = "org-1";
const userId = "user-1";

// ---- fixtures ---------------------------------------------------------------------------------------------------
function balance(n: number, onHand = 1000, reserved = 0) {
  return {
    product: { id: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호` },
    on_hand: onHand,
    reserved,
    available: onHand - reserved,
    updated_at: "2026-12-08T05:00:00Z",
  };
}
// p-1 sells 1,240, p-2 nothing, p-3 36.
const all = [balance(1, 1280, 40), balance(2, 300, 300), balance(3, 46, 10), ...Array.from({ length: 22 }, (_, index) => balance(index + 4))];
const stockPage = (results: unknown[]) => ({ count: results.length, next_cursor: null, previous_cursor: null, results });
const ok = (data: unknown): ApiResult => ({ kind: "success", status: 200, data }) as ApiResult;

function line(n: number, quantityText = "", available?: number): DraftLine {
  return { key: `k${n}`, productId: `p-${n}`, sku: `TWL-${4000 + n}`, name: `수건 ${n}호`, available, quantityText };
}

// ---- harness ----------------------------------------------------------------------------------------------------
type HarnessProps = {
  initial?: DraftLine[];
  locked?: boolean;
  submitted?: boolean;
  onLines?: (lines: DraftLine[]) => void;
  tracking?: boolean;
  head?: "bar" | "own";
  tinted?: ReadonlySet<string>;
};
function Harness({ initial = [], locked = false, submitted = false, onLines, tracking = false, head, tinted }: HarnessProps) {
  const [lines, setLines] = useState<DraftLine[]>(initial);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const ref = useRef<LinesEditorHandle>(null);
  const errors = visibleLineErrors(lines, { submitted, touched, server: null });
  return (
    <QueryProvider userId={userId} orgId={orgId}>
      <LinesEditor
        ref={ref}
        lines={lines}
        onChange={(next) => {
          setLines(next);
          onLines?.(next);
        }}
        errors={errors}
        locked={locked}
        onLeave={(key) => setTouched((previous) => new Set(previous).add(key))}
        tracking={tracking}
        head={head}
        tinted={tinted}
      />
    </QueryProvider>
  );
}

beforeEach(() => {
  api.apiFetch.mockReset();
  api.apiFetch.mockImplementation(async (path: string) => {
    const query = new URL(path, "http://localhost").searchParams;
    const prefix = (query.get("sku") ?? "").toLowerCase();
    const size = Number(query.get("page_size") ?? 50);
    return ok(stockPage(all.filter((row) => row.product.sku.toLowerCase().startsWith(prefix)).slice(0, size)));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const skuBox = () => screen.getByRole("combobox", { name: /SKU 검색/ }) as HTMLInputElement;
const addButton = () => screen.getByRole("button", { name: /품목 추가/ }) as HTMLButtonElement;
const qtyOf = (n: number, row = n) => screen.getByRole("textbox", { name: `${row}행 TWL-${4000 + n} 수량` }) as HTMLInputElement;
const rowKeys = () => [...document.querySelectorAll("[data-line-key]")].map((node) => node.getAttribute("data-line-key"));

async function add(user: ReturnType<typeof userEvent.setup>, n: number) {
  const sku = `TWL-${4000 + n}`;
  await user.click(skuBox());
  await user.clear(skuBox());
  await user.type(skuBox(), sku);
  await screen.findByRole("option", { name: new RegExp(sku) });
  await user.keyboard("{Enter}");
  await user.click(addButton());
}

describe("the empty editor", () => {
  test("a head with the count and the limit, the search, [품목 추가], and the place where lines go; no error, nothing read", () => {
    render(<Harness />);
    expect(screen.getByRole("heading", { level: 2, name: "품목 0 / 20" })).toBeTruthy();
    expect(screen.getByText("최대 20개 · 서로 다른 SKU")).toBeTruthy();
    expect(skuBox()).toBeTruthy();
    expect(addButton().disabled).toBe(false);
    expect(screen.getByText("아직 품목이 없습니다")).toBeTruthy();
    expect(screen.getByText("위 「SKU 검색」에서 상품을 고르고 [품목 추가]를 누르세요.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.apiFetch).not.toHaveBeenCalled();
  });
});

describe("adding a line", () => {
  test("a pick and [품목 추가] put the line at the bottom, clear the search and send the focus to the new quantity", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await add(user, 3);
    await add(user, 1);
    // The order of entry, not the order of the products.
    expect(rowKeys()).toEqual(["l1", "l2"]);
    const table = screen.getByRole("table");
    expect(screen.getByRole("region", { name: "품목 목록" })).toBeTruthy();
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[1].textContent)).toEqual(["TWL-4003", "TWL-4001"]);
    expect(rows[0].textContent).toContain("수건 3호");
    expect(screen.getByRole("heading", { level: 2, name: "품목 2 / 20" })).toBeTruthy();
    expect(skuBox().value).toBe("");
    expect(document.activeElement).toBe(qtyOf(1, 2));
    expect(qtyOf(1, 2).value).toBe("");
    expect(screen.queryByText("아직 품목이 없습니다")).toBeNull();
  });

  test("the reference sellable number of the pick is on the line (and 0 is a plain number, not an alarm)", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await add(user, 1);
    await add(user, 2);
    const cells = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[3]);
    expect(cells.map((cell) => cell.textContent)).toEqual(["1,240", "0"]);
    expect(cells[1].querySelector(".text-warning-text")).toBeNull();
  });

  test("[품목 추가] with nothing picked says to pick from the list, moves no focus (it stays on the button) and adds nothing", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(addButton());
    expect(screen.getByText("SKU를 목록에서 선택하세요.")).toBeTruthy();
    expect(skuBox().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(addButton());
    // The list stays shut so it does not cover the message.
    expect(skuBox().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(rowKeys()).toEqual([]);
    // A typed text that was never picked is no SKU either.
    await user.type(skuBox(), "TWL-4001");
    expect(screen.queryByText("SKU를 목록에서 선택하세요.")).toBeNull();
    await user.click(addButton());
    expect(screen.getByText("SKU를 목록에서 선택하세요.")).toBeTruthy();
    expect(rowKeys()).toEqual([]);
  });

  test("the message of a failed [품목 추가] is read once by an assertive line and the search shakes again on every failed press", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    const shake = watchShake(skuBox().closest<HTMLElement>("[data-shake]")!);
    expect(region().textContent).toBe("");
    await user.click(addButton());
    expect(region().textContent).toBe("SKU 검색: SKU를 목록에서 선택하세요.");
    expect(shake.count()).toBe(1);
    const first = region().firstElementChild;
    await user.click(addButton());
    expect(region().firstElementChild).not.toBe(first);
    expect(shake.count()).toBe(2);
  });

  test("the handle shakes only EMPTY fields: the search of an empty list and an empty quantity; 0, a repeated product and a list with lines stay still; no focus moves", () => {
    let handle: LinesEditorHandle | null = null;
    function Probe({ initial }: { initial: DraftLine[] }) {
      const [lines, setLines] = useState<DraftLine[]>(initial);
      return (
        <QueryProvider userId={userId} orgId={orgId}>
          <LinesEditor ref={(node) => { handle = node; }} lines={lines} onChange={setLines} errors={{ list: null, rows: {} }} />
        </QueryProvider>
      );
    }
    const keyOf = (n: number) => document.querySelectorAll("[data-line-key]")[n - 1].getAttribute("data-line-key")!;
    const view = render(<Probe initial={[line(1, "0"), line(2, ""), line(3, "5")]} />);
    const watched = [1, 2, 3].map((n) => watchShake(qtyOf(n).closest("[data-shake]")!));
    const search = watchShake(skuBox().closest("[data-shake]")!);
    addButton().focus();
    act(() =>
      handle!.shake({
        list: "품목은 20개까지 추가할 수 있습니다.",
        rows: { [keyOf(1)]: "1개 이상으로 입력하세요.", [keyOf(2)]: "수량을 입력하세요.", [keyOf(3)]: "이미 추가된 품목입니다." },
      }),
    );
    expect([search.count(), ...watched.map((watch) => watch.count())]).toEqual([0, 0, 1, 0]);
    expect(document.activeElement).toBe(addButton());
    view.unmount();

    render(<Probe initial={[]} />);
    const empty = watchShake(skuBox().closest("[data-shake]")!);
    act(() => handle!.shake({ list: "품목을 1개 이상 추가해야 저장할 수 있습니다.", rows: {} }));
    expect(empty.count()).toBe(1);
  });

  test("a text typed but never picked keeps its message and the announcement but does not shake; only an empty search does", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1)]} />);
    const shake = watchShake(skuBox().closest<HTMLElement>("[data-shake]")!);
    // Empty search, nothing picked: shakes.
    await user.click(addButton());
    expect(shake.count()).toBe(1);
    // Text typed, never picked: the message and the line, no shake.
    await user.type(skuBox(), "TWL-4003");
    await user.click(addButton());
    expect(screen.getByText("SKU를 목록에서 선택하세요.", { selector: "p[id]" })).toBeTruthy();
    expect(shake.count()).toBe(1);
  });

  test("a successful [품목 추가] empties the assertive line of the failed press", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const region = () => document.querySelector<HTMLElement>("[aria-live=assertive]")!;
    await user.click(addButton());
    expect(region().textContent).toBe("SKU 검색: SKU를 목록에서 선택하세요.");
    await add(user, 1);
    expect(rowKeys()).toHaveLength(1);
    expect(region().textContent).toBe("");
  });

  test("a product that is on the order cannot be picked again: the option says so and is not taken", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1)]} />);
    await user.click(skuBox());
    await user.type(skuBox(), "TWL-4001");
    const option = await screen.findByRole("option", { name: /TWL-4001/ });
    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(option.textContent).toContain("이미 추가됨");
    await user.click(option);
    expect(skuBox().value).toBe("TWL-4001");
    await user.click(addButton());
    expect(rowKeys()).toEqual(["k1"]);
  });

  test("the options show the reference sellable number with the hidden word 참고", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(skuBox());
    const option = await screen.findByRole("option", { name: /TWL-4003/ });
    expect(option.textContent).toContain("판매 가능 36");
    expect(option.querySelector(".sr-only")!.textContent).toContain("참고");
  });
});

describe("the limit of 20 lines", () => {
  const twenty = () => Array.from({ length: 20 }, (_, index) => line(index + 1, "5", 100));

  test("at 20 the search and [품목 추가] are disabled and the sentence says what to do; at 19 they are back", async () => {
    const user = userEvent.setup();
    render(<Harness initial={twenty()} />);
    expect(screen.getByRole("heading", { level: 2, name: "품목 20 / 20" })).toBeTruthy();
    expect(skuBox().disabled).toBe(true);
    expect(addButton().disabled).toBe(true);
    const sentence = screen.getByText("품목은 최대 20개입니다. 추가하려면 기존 품목을 삭제하세요.");
    expect(skuBox().getAttribute("aria-describedby")).toContain(sentence.id);
    // No list opens and nothing is read for a disabled search.
    expect(api.apiFetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "20행 TWL-4020 삭제" }));
    expect(screen.getByRole("heading", { level: 2, name: "품목 19 / 20" })).toBeTruthy();
    expect(skuBox().disabled).toBe(false);
    expect(addButton().disabled).toBe(false);
    expect(screen.queryByText("품목은 최대 20개입니다. 추가하려면 기존 품목을 삭제하세요.")).toBeNull();
  });

  test("a 21st line is not added even if the button is reached", async () => {
    const seen: DraftLine[][] = [];
    render(<Harness initial={twenty()} onLines={(next) => seen.push(next)} />);
    addButton().click();
    expect(seen).toEqual([]);
  });
});

describe("the quantity of a line", () => {
  test("a field nobody has typed in shows nothing; zero, a decimal and too many are told when the field is left", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1), line(2), line(3)]} />);
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(0);

    await user.type(qtyOf(1), "0");
    await user.tab();
    expect(screen.getByText("1개 이상으로 입력하세요.")).toBeTruthy();
    expect(qtyOf(1).getAttribute("aria-invalid")).toBe("true");
    expect(qtyOf(1).getAttribute("aria-describedby")).toBe(screen.getByText("1개 이상으로 입력하세요.").id);

    await user.type(qtyOf(2), "1.5");
    await user.tab();
    expect(screen.getByText("소수는 입력할 수 없습니다. 낱개 정수로 입력하세요.")).toBeTruthy();

    await user.type(qtyOf(3), "1000001");
    await user.tab();
    expect(screen.getByText("1,000,000개 이하로 입력하세요.")).toBeTruthy();
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(3);

    // A fix clears the message on that line only.
    await user.clear(qtyOf(1));
    await user.type(qtyOf(1), "5");
    expect(qtyOf(1).hasAttribute("aria-invalid")).toBe(false);
    expect(screen.queryByText("1개 이상으로 입력하세요.")).toBeNull();
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(2);
  });

  test("after a try to save an empty quantity is told too", () => {
    render(<Harness initial={[line(1), line(2, "5")]} submitted />);
    expect(screen.getByText("수량을 입력하세요.")).toBeTruthy();
    expect(qtyOf(1).getAttribute("aria-invalid")).toBe("true");
    expect(qtyOf(2).hasAttribute("aria-invalid")).toBe(false);
  });

  test("the thousands commas show when the field is left, letters are not kept", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1)]} />);
    await user.type(qtyOf(1), "1a2b00");
    expect(qtyOf(1).value).toBe("1200");
    await user.tab();
    expect(qtyOf(1).value).toBe("1,200");
    expect(qtyOf(1).getAttribute("inputmode")).toBe("numeric");
  });

  test("over the reference sellable number: a warning caption with the difference, tied to the field; at the number or below, none", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(3, "", 36)]} />);
    await user.type(qtyOf(3, 1), "50");
    const caption = screen.getByText("참고 판매 가능보다 14개 많음 · 확정 때 다시 확인");
    expect(caption.className).toContain("text-warning-text");
    expect(qtyOf(3, 1).getAttribute("aria-describedby")).toBe(caption.id);
    expect(qtyOf(3, 1).hasAttribute("aria-invalid")).toBe(false);
    await user.clear(qtyOf(3, 1));
    await user.type(qtyOf(3, 1), "36");
    expect(screen.queryByText(/참고 판매 가능보다/)).toBeNull();
    // A quantity that is not valid has an error, not the caption.
    await user.clear(qtyOf(3, 1));
    await user.type(qtyOf(3, 1), "0");
    await user.tab();
    expect(screen.queryByText(/참고 판매 가능보다/)).toBeNull();
  });

  test("a line with no reference number has no caption and no number", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1)]} />);
    await user.type(qtyOf(1), "999999");
    expect(screen.queryByText(/참고 판매 가능보다/)).toBeNull();
  });
});

describe("deleting a line moves the focus", () => {
  const three = () => [line(1, "1"), line(2, "2"), line(3, "3")];

  test("the line that took its place gets the focus", async () => {
    const user = userEvent.setup();
    render(<Harness initial={three()} />);
    await user.click(screen.getByRole("button", { name: "2행 TWL-4002 삭제" }));
    expect(rowKeys()).toEqual(["k1", "k3"]);
    // The third line is now the second.
    expect(document.activeElement).toBe(qtyOf(3, 2));
  });

  test("deleting the last line sends the focus to the one before it", async () => {
    const user = userEvent.setup();
    render(<Harness initial={three()} />);
    await user.click(screen.getByRole("button", { name: "3행 TWL-4003 삭제" }));
    expect(document.activeElement).toBe(qtyOf(2));
  });

  test("deleting the only line sends the focus to [품목 추가], and the empty guide is back", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1, "1")]} />);
    await user.click(screen.getByRole("button", { name: "1행 TWL-4001 삭제" }));
    expect(document.activeElement).toBe(addButton());
    expect(screen.getByText("아직 품목이 없습니다")).toBeTruthy();
  });

  test("the row numbers and the names of the buttons follow the new order", async () => {
    const user = userEvent.setup();
    render(<Harness initial={three()} />);
    await user.click(screen.getByRole("button", { name: "1행 TWL-4001 삭제" }));
    expect(screen.getByRole("button", { name: "1행 TWL-4002 삭제" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "2행 TWL-4003 삭제" })).toBeTruthy();
    const numbers = within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(numbers).toEqual(["1", "2"]);
  });
});

describe("the search fails", () => {
  test("only the search says so and retries on its own; the lines and their quantities stay", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1, "120", 100), line(2, "30", 10)]} />);
    api.apiFetch.mockResolvedValue({ kind: "unavailable" });
    await user.click(skuBox());
    expect((await screen.findAllByText("상품을 불러오지 못했습니다.")).length).toBeGreaterThan(0);
    expect(qtyOf(1).value).toBe("120");
    expect(qtyOf(2).value).toBe("30");
    expect(rowKeys()).toEqual(["k1", "k2"]);

    api.apiFetch.mockImplementation(async () => ok(stockPage(all)));
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: /TWL-4003/ });
    expect(qtyOf(1).value).toBe("120");
  });
});

describe("locked while a write is in the air", () => {
  test("quantities are read-only, the search is locked, [품목 추가] and delete are disabled", () => {
    render(<Harness initial={[line(1, "5")]} locked />);
    expect(qtyOf(1).readOnly).toBe(true);
    expect(skuBox().readOnly).toBe(true);
    expect(addButton().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "1행 TWL-4001 삭제" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the table and its help", () => {
  test("the table has the sheet's columns, the reference column has its help, and the help opens and closes with Esc", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1, "5", 1240)]} />);
    const table = screen.getByRole("table");
    expect(screen.getByRole("region", { name: "품목 목록" })).toBeTruthy();
    expect(within(table).getAllByRole("columnheader").map((head) => head.textContent)).toEqual([
      "#",
      "SKU",
      "상품",
      "판매 가능 (참고)",
      "주문 수량",
      "삭제",
    ]);
    const help = screen.getByRole("button", { name: "판매 가능 (참고) 뜻" });
    expect(help.getAttribute("aria-expanded")).toBe("false");
    await user.click(help);
    expect(await screen.findByText("이 화면을 연 시각의 판매 가능입니다. 주문을 확정할 때 서버가 다시 확인합니다.")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("이 화면을 연 시각의 판매 가능입니다. 주문을 확정할 때 서버가 다시 확인합니다.")).toBeNull();
  });

  test("the SKU is mono, the quantity field ends with 개, and the name is cut with the whole name in title", () => {
    render(<Harness initial={[line(1, "5", 1240)]} />);
    const row = within(screen.getByRole("table")).getAllByRole("row")[1];
    expect(within(row).getByText("TWL-4001").className).toContain("font-mono");
    expect(within(row).getByText("수건 1호").getAttribute("title")).toBe("수건 1호");
    expect(row.textContent).toContain("개");
  });
});

describe("below 768px", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 767"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  test("the lines are two-line cards, not a table, with the same labels and the same focus moves", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(1, "5", 1240), line(2, "", 0)]} />);
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "품목 목록" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain("TWL-4001");
    expect(cards[0].textContent).toContain("판매 가능(참고)");
    expect(cards[0].textContent).toContain("1,240");
    expect(qtyOf(1).value).toBe("5");
    await user.click(screen.getByRole("button", { name: "1행 TWL-4001 삭제" }));
    expect(document.activeElement).toBe(qtyOf(2, 1));
  });

  test("the error and the over-the-reference caption are a line of their own under the card's controls", async () => {
    const user = userEvent.setup();
    render(<Harness initial={[line(3, "", 36), line(1, "")]} />);
    await user.type(qtyOf(3, 1), "50");
    const caption = screen.getByText("참고 판매 가능보다 14개 많음 · 확정 때 다시 확인");
    expect(caption.closest("li")).toBe(rowCard(0));
    await user.type(qtyOf(1, 2), "0");
    await user.tab();
    expect(screen.getByText("1개 이상으로 입력하세요.").closest("li")).toBe(rowCard(1));
  });

  function rowCard(index: number) {
    return within(screen.getByRole("list", { name: "품목 목록" })).getAllByRole("listitem")[index];
  }

  test("the count heading stays for screen readers only; the sheet shows the count in the bottom bar", () => {
    render(<Harness />);
    expect(screen.getByRole("heading", { level: 2, name: "품목 0 / 20" }).parentElement!.parentElement!.className).toContain("max-md:sr-only");
  });
});

// ---- ERP-S07: the editor on the lines of a saved order (tracking) -----------------------------------------------------
describe("tracking the saved version", () => {
  const saved = (n: number, quantity: number): DraftLine => ({
    key: `s-${n}`,
    productId: `p-${n}`,
    sku: `TWL-${4000 + n}`,
    name: `수건 ${n}호`,
    quantityText: String(quantity),
    savedQuantity: quantity,
    available: 100,
  });

  test("a changed quantity says 「수정됨 · 저장값 n」, an added line says 「추가됨」, an untouched one says nothing", async () => {
    const user = userEvent.setup();
    render(<Harness tracking head="own" initial={[saved(1, 360), saved(2, 12)]} />);
    expect(screen.queryByText(/수정됨|추가됨/)).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }), "0");
    expect(screen.getByText("수정됨 · 저장값 360")).toBeTruthy();
    await user.click(skuBox());
    await user.type(skuBox(), "TWL-4003");
    await screen.findByRole("option", { name: /TWL-4003/ });
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: /품목 추가/ }));
    expect(screen.getByText("추가됨")).toBeTruthy();
  });

  test("deleting a saved line keeps it struck through with [되살리기] (the focus goes there) and the head says 「삭제 n」 without counting it", async () => {
    const user = userEvent.setup();
    const seen: DraftLine[][] = [];
    render(<Harness tracking head="own" initial={[saved(1, 360), saved(2, 12)]} onLines={(next) => seen.push(next)} />);
    await user.click(screen.getByRole("button", { name: "2행 TWL-4002 삭제" }));
    expect(screen.getByRole("heading", { level: 2, name: "품목 1 / 20" })).toBeTruthy();
    expect(screen.getByText("· 삭제 1")).toBeTruthy();
    expect(screen.getByText("삭제됨 · 저장값 12")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "TWL-4002 되살리기" }));
    // The line keeps its place in the list and is marked, not dropped.
    expect(seen.at(-1)!.map((item) => [item.key, item.removed === true])).toEqual([["s-1", false], ["s-2", true]]);
    // The head stays in every width in "own" mode.
    expect(screen.getByRole("heading", { level: 2, name: "품목 1 / 20" }).parentElement!.parentElement!.className).not.toContain("sr-only");
  });

  test("[되살리기] puts the saved quantity back and the focus on the quantity; picking the deleted product again does the same", async () => {
    const user = userEvent.setup();
    render(<Harness tracking head="own" initial={[saved(1, 360), saved(2, 12)]} />);
    await user.type(screen.getByRole("textbox", { name: "2행 TWL-4002 수량" }), "9");
    await user.click(screen.getByRole("button", { name: "2행 TWL-4002 삭제" }));
    await user.click(screen.getByRole("button", { name: "TWL-4002 되살리기" }));
    const box = screen.getByRole("textbox", { name: "2행 TWL-4002 수량" }) as HTMLInputElement;
    expect(box.value).toBe("12");
    expect(document.activeElement).toBe(box);

    await user.click(screen.getByRole("button", { name: "2행 TWL-4002 삭제" }));
    await user.click(skuBox());
    await user.type(skuBox(), "TWL-4002");
    await screen.findByRole("option", { name: /TWL-4002/ });
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: /품목 추가/ }));
    expect(screen.queryByText(/삭제됨/)).toBeNull();
    expect(screen.getAllByRole("textbox", { name: /TWL-4002 수량/ })).toHaveLength(1);
  });

  test("at 20 active lines [되살리기] is disabled and restores nothing", async () => {
    const user = userEvent.setup();
    const seen: DraftLine[][] = [];
    const full = [...Array.from({ length: 19 }, (_, index) => saved(index + 1, 5)), { ...saved(20, 5), removed: true }, { ...saved(21, 5), savedQuantity: undefined }];
    render(<Harness tracking head="own" initial={full} onLines={(next) => seen.push(next)} />);
    expect(screen.getByRole("heading", { level: 2, name: "품목 20 / 20" })).toBeTruthy();
    const restore = screen.getByRole("button", { name: "TWL-4020 되살리기" }) as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    await user.click(restore);
    expect(seen).toHaveLength(0);
  });

  test("the lines the server named short are tinted and carry their sentence", () => {
    render(
      <Harness
        tracking
        head="own"
        initial={[saved(1, 360), saved(2, 12)]}
        tinted={new Set(["s-2"])}
      />,
    );
    expect(screen.getByRole("textbox", { name: "2행 TWL-4002 수량" }).closest("tr")!.className).toContain("bg-danger-bg");
    expect(screen.getByRole("textbox", { name: "1행 TWL-4001 수량" }).closest("tr")!.className).not.toContain("bg-danger-bg");
  });
});
