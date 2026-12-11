"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { Icon } from "@/components/icon";
import { KoreaTime } from "@/components/data/time";
import { searchDebounceMs } from "@/components/data/filter-bar";
import { useSkuPickerPage } from "@/components/data/use-sku-picker-page";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { SkeletonGroup, Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useNarrow } from "@/components/use-narrow";
import { useDelayedFlag } from "@/lib/use-delayed-flag";
import type { Product, StockBalance } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { skuPickerPageSize, type SkuPickerStatus } from "@/lib/inventory";
import { cn } from "@/lib/utils";

// The SKU picker (DESIGN Decisions 147 to 150; it replaces the SkuCombobox). One component for ERP-S04 (context "receipt") and
// ERP-S06 and ERP-S07 (context "order").
//
//   trigger  a button in the form where the SKU field was. It shows the chosen SKU and name, or the hint. It opens the modal and
//            nothing else: a failed check of the form never opens it and never moves the focus to it (Decisions 145). The trigger
//            has no aria-invalid; the form says the error with text and an icon and joins it to `describedBy`.
//   modal    a Dialog (min(720px, 100% - 32px)); below 768px a full-screen Sheet. The focus goes to the search input (the one
//            exception to "the dialog's title takes the focus", Decisions 148). Esc closes from anywhere and the focus returns to
//            the trigger, as it does after a pick. The modal's own state (text, filter, page) starts empty on every opening.
//   search   a combobox over the listbox (aria-activedescendant). Up and Down move, Enter picks and closes. Nothing is done while
//            an IME composes. The read starts 250ms after the typing stops, and Enter sends the text at once. The rows of the
//            earlier read stay (aria-busy) while the next is read; a skeleton shows only after 300ms. No fade on a key.
//   filter   「판매 상태」 radiogroup with a roving tabindex. A new text or filter reads the first page again (no cursor).
//   list     8 rows a page, fixed height (Decisions 150: 60px rows under a 36px column head, 516px with 8 rows, whatever the number
//            of results). The name takes one line (ellipsis, title). receipt: a 판매 상태 badge, never a number (Decisions 111).
//            order: 판매 가능 (참고), text-default at 0 too (Decisions 129, 150), and a product already on the draft is
//            「이미 추가됨」: aria-disabled, not picked, Enter on it says 「이미 추가된 상품입니다」.
//   states   no result and nothing to pick are outside the listbox, with role="status". A failed read is an InlineAlert with retry (it stays mounted, busy, while the retry reads: see `retry`).
//   footer   the keys (not on touch), 총 n개, 이전 and 다음 with 「1 / n」. The buttons are aria-disabled, never disabled, so the
//            focus is never lost. After a mouse press on a filter or a page button the focus goes back to the search input; a
//            keyboard press keeps it on the button; on touch (pointer: coarse) it is not moved, so the keyboard stays down
//            (Decisions 149).
export type SkuPickerContext = "receipt" | "order";

// What a pick hands to the form: the product and the numbers of the page it was read in, with the server's time (as_of).
// `defaultPrice` (1.0 기능 7): the product's default selling price, which the order editor puts in a new line's unit price (null: none).
// `defaultCost`: the product's default purchase price, which the receipt form puts in the purchase price field (null: none).
export type SkuPickerChoice = {
  product: Product;
  onHand: number;
  available: number;
  asOf: string;
  defaultPrice: number | null;
  defaultCost: number | null;
};

export const skuPickerWords = {
  placeholder: "SKU를 검색해 선택하세요",
  help: "모달에서 SKU나 상품명으로 찾습니다.",
  title: "SKU 선택",
  hintReceipt: "입고할 상품을 고르세요.",
  hintOrder: "주문에 넣을 상품을 고르세요. 이미 넣은 상품은 고를 수 없습니다.",
  search: "SKU 또는 상품명 검색",
  searchPlaceholder: "SKU 앞부분 또는 상품명…",
  status: "판매 상태",
  keys: "↑↓ 이동 · Enter 선택 · Esc 닫기",
  alreadyAdded: "이미 추가됨",
  alreadyAddedNote: "이미 추가된 상품입니다",
  noneTitle: "선택할 수 있는 상품이 없습니다",
  noneEmpty: "이 조직에 등록된 상품이 없습니다.",
  noneAdded: "이 조직의 모든 상품이 이미 이 주문에 들어 있습니다.",
  noResultHelp: "SKU는 앞부분부터 입력하세요. 판매 상태 필터가 결과를 줄이고 있을 수도 있습니다.",
  clear: "검색어와 필터 지우기",
  errorTitle: "상품 목록을 불러오지 못했습니다",
  errorBody: "입력한 값과 다른 칸은 그대로입니다. 다시 불러오세요.",
  retry: "다시 불러오기",
} as const;

const filters: readonly { value: SkuPickerStatus; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "available", label: "판매 가능" },
  { value: "out", label: "판매 불가" },
];

function coarsePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

// ---- the trigger --------------------------------------------------------------------------------------------------------

type SkuPickerProps = {
  // The id of the trigger button.
  id: string;
  // The id of the visible label that names the field. The label is not a <label for>: pressing it would open the modal.
  labelId: string;
  context: SkuPickerContext;
  // The product the person chose; the trigger shows it.
  value: Product | null;
  onPick: (choice: SkuPickerChoice) => void;
  // order: the products already on the draft, shown as 「이미 추가됨」 and not pickable.
  addedIds?: ReadonlySet<string>;
  // A write is in the air or waits for its check: the trigger stays but opens nothing (aria-disabled, keeps the focus).
  locked?: boolean;
  // The field takes nothing (the order is at its 20 lines): a real disabled button.
  disabled?: boolean;
  // The red border of a field that failed its check. The words come from the form through `describedBy`; no aria-invalid.
  invalid?: boolean;
  describedBy?: string;
};

export function SkuPicker({ id, labelId, context, value, onPick, addedIds, locked = false, disabled = false, invalid = false, describedBy }: SkuPickerProps) {
  const valueId = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const narrow = useNarrow();

  // A lock that comes while the modal is open closes it: nothing may be picked into a form that is sending.
  useEffect(() => {
    if ((locked || disabled) && open) setOpen(false);
  }, [locked, disabled, open]);

  const modal = {
    context,
    addedIds,
    searchRef: search,
    onChoose: (choice: SkuPickerChoice) => {
      onPick(choice);
      setOpen(false);
    },
  };
  // Closing by Esc, the close button or a pick puts the focus back on the trigger, whatever opened it.
  const returnFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  const focusSearch = (event: Event) => {
    event.preventDefault();
    search.current?.focus({ preventScroll: true });
  };
  // Esc while an IME composes cancels the composition, not the modal.
  const composing = useRef(false);
  const onEscape = (event: globalThis.KeyboardEvent) => {
    if (composing.current) event.preventDefault();
  };

  return (
    <div data-slot="sku-picker" data-shake className="relative">
      <button
        ref={trigger}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-describedby={describedBy}
        aria-disabled={locked || undefined}
        disabled={disabled}
        onClick={() => {
          if (!locked && !disabled) setOpen(true);
        }}
        className={cn(
          "flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-sm border border-control bg-surface-1 px-3 text-left text-body text-default",
          "transition-colors hover:border-control-hover focus-visible:border-control-hover focus-visible:focus-ring",
          "aria-disabled:cursor-default aria-disabled:border-dashed",
          "disabled:cursor-not-allowed disabled:border-hairline disabled:bg-canvas disabled:text-disabled",
          "pointer-coarse:min-h-11 max-md:min-h-11 pointer-coarse:text-panel-title pointer-coarse:font-normal max-md:text-panel-title max-md:font-normal",
          invalid && "border-invalid hover:border-invalid",
        )}
      >
        <span className="text-muted">
          <Icon icon={Search} />
        </span>
        <span id={valueId} className="flex min-w-0 flex-1 items-baseline gap-2">
          {value ? (
            <>
              <span className="shrink-0 font-mono text-mono text-strong">{value.sku}</span>
              <span className="min-w-0 truncate">{value.name}</span>
            </>
          ) : (
            <span className="text-subtle">{skuPickerWords.placeholder}</span>
          )}
        </span>
        <span className="text-muted">
          <Icon icon={ChevronDown} />
        </span>
      </button>
      {narrow ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent
            side="bottom"
            onOpenAutoFocus={focusSearch}
            onCloseAutoFocus={returnFocus}
            onEscapeKeyDown={onEscape}
            className="overflow-hidden"
          >
            <PickerBody {...modal} narrow composing={composing} />
          </SheetContent>
        </Sheet>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            onOpenAutoFocus={focusSearch}
            onCloseAutoFocus={returnFocus}
            onEscapeKeyDown={onEscape}
            className="max-h-[calc(100dvh-4rem)] w-[min(720px,calc(100%-2rem))] max-w-none overflow-hidden"
          >
            <PickerBody {...modal} narrow={false} composing={composing} />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// ---- the modal ----------------------------------------------------------------------------------------------------------

type BodyProps = {
  context: SkuPickerContext;
  addedIds?: ReadonlySet<string>;
  searchRef: RefObject<HTMLInputElement | null>;
  onChoose: (choice: SkuPickerChoice) => void;
  narrow: boolean;
  // Shared with the Esc rule of the dialog: true while an IME composes in the search input.
  composing: RefObject<boolean>;
};

type View = { q: string; status: SkuPickerStatus; cursor: string | null; page: number };
const firstPage: View = { q: "", status: "all", cursor: null, page: 1 };

function PickerBody({ context, addedIds, searchRef, onChoose, narrow, composing }: BodyProps) {
  const ids = { list: useId(), option: useId() };
  const optionId = (index: number) => `${ids.option}-o${index}`;
  const order = context === "order";
  const Title = narrow ? SheetTitle : DialogTitle;
  const Description = narrow ? SheetDescription : DialogDescription;
  const Close = narrow ? SheetClose : DialogClose;

  // ---- what is asked ----
  const [text, setText] = useState("");
  const [view, setView] = useState<View>(firstPage);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState({ text: "", seed: 0 });
  const [fade, setFade] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // A composition that never ended (the modal closed under it) must not swallow the next Esc.
  useEffect(() => {
    composing.current = false;
    return () => {
      composing.current = false;
    };
  }, [composing]);

  // The text is sent 250ms after the typing stops, also while an IME still composes the last syllable: the input's value is the
  // text the person sees, and a Korean search must not wait for a keystroke that ends the composition. A new text asks for the
  // first page again.
  const typed = text.trim();
  useEffect(() => {
    if (typed === view.q) return;
    const timer = setTimeout(() => {
      setFade(false);
      setView((previous) => ({ ...previous, q: typed, cursor: null, page: 1 }));
      setActive(0);
    }, searchDebounceMs);
    return () => clearTimeout(timer);
  }, [typed, view.q]);

  const query = useSkuPickerPage({ q: view.q, status: view.status, cursor: view.cursor });
  const page = query.data;
  const placeholder = query.isPlaceholderData;
  const fetching = query.isFetching;
  // TanStack Query puts a query with no data back to "pending" while it is read again, so `isError` is false during a retry.
  // The failure alert must stay mounted then (see `retryView`), or the button the person pressed disappears under the focus.
  const viewKey = `${view.q}\u0000${view.status}\u0000${view.cursor ?? ""}`;
  const [retryView, setRetryView] = useState<string | null>(null);
  const retrying = retryView === viewKey;
  const failed = query.isError && !fetching;
  // The view that failed stays "failed" until a page arrives, also while its retry is paused (offline: fetchStatus "paused", the
  // query is "pending" again but nothing is read), so the alert and its button do not vanish then.
  const [failedView, setFailedView] = useState<string | null>(null);
  useEffect(() => {
    if (failed) setFailedView(viewKey);
    else if (page !== undefined && !placeholder) setFailedView(null);
  }, [failed, page, placeholder, viewKey]);
  // Offline, the read waits for the network and its promise does not settle: the button must not stay busy for ever.
  const paused = query.fetchStatus === "paused";
  useEffect(() => {
    if (retrying && paused) setRetryView(null);
  }, [retrying, paused]);
  const alertShown = failed || retrying || (failedView === viewKey && page === undefined);
  const waiting = typed !== view.q;
  const busy = waiting || fetching;
  // The skeleton replaces the rows only after a read has run for 300ms, and only when there is no page of this question to keep:
  // nothing yet, or the rows of an earlier question (placeholder). A background read of a page that is already there (the modal
  // opened again, 이전 to a cached page) never shows it. It never shows under the failure alert while that is read again.
  const skeleton = useDelayedFlag(fetching && !alertShown && (placeholder || page === undefined));

  // The page the rows on screen belong to. While the next read is under way the old rows stay, with their own page number.
  const shown = useRef(1);
  const shownPage = placeholder ? shown.current : view.page;
  useEffect(() => {
    shown.current = shownPage;
  }, [shownPage]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [shownPage]);

  const rows = page?.results ?? [];
  const isAdded = (row: StockBalance) => addedIds?.has(row.product.id) === true;
  const unfiltered = view.q === "" && view.status === "all";
  const settled = page !== undefined && !placeholder && !failed;
  // Nothing to pick at all: no product in the organization, or (order) every product is already on the draft.
  const noProduct = settled && unfiltered && page.count === 0;
  const allAdded =
    settled && order && unfiltered && page.count > 0 && page.nextCursor === null && page.previousCursor === null && rows.every(isAdded);
  const noResult = settled && !noProduct && !allAdded && rows.length === 0;
  const showRows = rows.length > 0 && !alertShown && !skeleton && !allAdded;
  const current = showRows ? Math.min(active, rows.length - 1) : -1;

  // Keep the active row in view, under the sticky column head (36px).
  useEffect(() => {
    const box = scroller.current;
    const row = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top - 36 < box.scrollTop) box.scrollTop = Math.max(0, top - 36);
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [current, shownPage]);

  function announce(message: string) {
    setNote((previous) => ({ text: message, seed: previous.seed + 1 }));
  }

  function choose(index: number) {
    // The rows of an earlier text or filter (placeholder), or a text not sent yet, are not what the person asked for: no pick.
    if (placeholder || waiting) return;
    const row = rows[index];
    if (!row) return;
    if (isAdded(row)) {
      announce(skuPickerWords.alreadyAddedNote);
      return;
    }
    onChoose({ product: row.product, onHand: row.onHand, available: row.available, asOf: page!.asOf, defaultPrice: row.defaultPrice, defaultCost: row.defaultCost });
  }

  // ---- the keys of the search ----
  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!showRows) return;
      setNote({ text: "", seed: note.seed });
      setActive(event.key === "ArrowDown" ? Math.min(current + 1, rows.length - 1) : Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (waiting) {
        // The text is not read yet: send it at once instead of picking a row of the earlier text.
        setFade(false);
        setView((previous) => ({ ...previous, q: typed, cursor: null, page: 1 }));
        setActive(0);
      } else if (showRows && !placeholder) {
        choose(current);
      }
    }
  }

  // ---- the filter, the pager, the focus after a press ----
  // A mouse press returns the focus to the search; a keyboard press stays on its button; on touch nothing moves, so the on-screen
  // keyboard does not come back (Decisions 149). A keyboard "click" has detail 0.
  function afterPress(event: ReactMouseEvent) {
    if (event.detail > 0 && !coarsePointer()) searchRef.current?.focus({ preventScroll: true });
  }

  // 「다시 불러오기」 (SB ERP-S04 picker-states): a mouse press moves the focus to the search (afterPress); a keyboard press keeps
  // it on the button. The alert and the button stay mounted, in a busy state (aria-disabled, so the focus stays), while the read
  // runs, so the focus is never dropped to the dialog.
  //   - the retry fails again: the alert stays and the button still has the focus (the failure is said once more in the status).
  //   - the retry works (keyboard): the alert goes away with the button that had the focus. The chapter only says "the alert goes
  //     away and the rows come"; the least surprising place is the one a mouse press already uses: the search input. It moves there
  //     only if the focus was lost with the button (not if the person went on to another control meanwhile).
  //   - on touch (pointer: coarse) nothing moves after a press, so the on-screen keyboard does not come back (Decisions 149).
  // `refocusSearch` is only valid for the view the retry was pressed in: it is dropped when the view changes, and a retry that
  // ends in another view does not set it (or a later alert of another view, closed by a touch, would take the focus).
  const refocusSearch = useRef(false);
  const currentViewKey = useRef(viewKey);
  useEffect(() => {
    currentViewKey.current = viewKey;
    refocusSearch.current = false;
  }, [viewKey]);
  function retry(event: ReactMouseEvent) {
    if (retrying) return;
    afterPress(event);
    const fromKeyboard = event.detail === 0;
    const key = viewKey;
    setRetryView(key);
    void query.refetch().then((result) => {
      // The person went on to another text, filter or page meanwhile: this answer is not about what is on screen.
      if (currentViewKey.current === key && fromKeyboard) {
        if (result.isError) announce(skuPickerWords.errorTitle);
        else refocusSearch.current = true;
      }
      setRetryView((current) => (current === key ? null : current));
    });
  }
  useEffect(() => {
    if (alertShown || !refocusSearch.current) return;
    refocusSearch.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute("role") === "dialog") searchRef.current?.focus({ preventScroll: true });
  }, [alertShown, searchRef]);

  function setStatus(status: SkuPickerStatus) {
    if (status === view.status) return;
    setFade(false);
    setView((previous) => ({ ...previous, status, cursor: null, page: 1 }));
    setActive(0);
  }

  function go(direction: 1 | -1, event: ReactMouseEvent) {
    // A page being read, or the end of the list: nothing happens, and the button keeps the focus.
    if (!page || placeholder) return;
    const cursor = direction === 1 ? page.nextCursor : page.previousCursor;
    if (cursor === null) return;
    afterPress(event);
    setFade(true);
    setView((previous) => ({ ...previous, cursor, page: previous.page + direction }));
    setActive(0);
  }

  function clearAll(event: ReactMouseEvent) {
    afterPress(event);
    setText("");
    setFade(false);
    setView(firstPage);
    setActive(0);
    searchRef.current?.focus({ preventScroll: true });
  }

  const total = page?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / skuPickerPageSize));
  const from = (shownPage - 1) * skuPickerPageSize + 1;
  const countText = !page || rows.length === 0 || allAdded ? "0개" : `${formatCount(from)}–${formatCount(from + rows.length - 1)} / ${formatCount(total)}개`;
  const noPrev = !page || placeholder || page.previousCursor === null;
  const noNext = !page || placeholder || page.nextCursor === null;
  const emptyTitle = view.q ? `「${view.q}」에 맞는 상품이 없습니다` : "조건에 맞는 상품이 없습니다";

  return (
    <>
      <div className="flex shrink-0 items-start gap-4 px-6 pt-6 pb-4 max-md:pt-[calc(var(--space-2)+env(safe-area-inset-top))] max-md:pr-2 max-md:pb-2 max-md:pl-4">
        <div className="flex min-h-9 min-w-0 flex-1 flex-col justify-center max-md:min-h-11">
          <Title className="text-panel-title text-strong">{skuPickerWords.title}</Title>
          <Description className="mt-1 text-caption text-muted">{order ? skuPickerWords.hintOrder : skuPickerWords.hintReceipt}</Description>
        </div>
        <Close asChild>
          <Button variant="ghost" size="icon" aria-label="닫기">
            <Icon icon={X} />
          </Button>
        </Close>
      </div>

      <div className="flex shrink-0 items-center gap-3 px-6 pb-4 max-md:flex-col max-md:items-stretch max-md:px-4 max-md:pt-2 max-md:pb-3">
        <div className="relative min-w-0 flex-1">
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted">
            <Icon icon={Search} />
          </span>
          <Input
            ref={searchRef}
            type="text"
            role="combobox"
            aria-expanded={showRows}
            aria-controls={ids.list}
            aria-autocomplete="list"
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            aria-label={skuPickerWords.search}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={skuPickerWords.searchPlaceholder}
            value={text}
            onChange={(event) => {
              // Fires on every key, composing or not. A new text takes the page fade away (a key typed does not fade).
              setFade(false);
              setText(event.target.value);
              setActive(0);
              setNote({ text: "", seed: note.seed });
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={onSearchKeyDown}
            className="pl-8"
          />
        </div>
        <ToggleGroup
          type="single"
          aria-label={skuPickerWords.status}
          value={view.status}
          onValueChange={(next) => {
            // Pressing the pressed one gives "": there is always one value.
            if (next) setStatus(next as SkuPickerStatus);
          }}
          className="max-md:grid max-md:grid-cols-3"
        >
          {filters.map((filter) => (
            <ToggleGroupItem
              key={filter.value}
              value={filter.value}
              onClick={(event) => {
                if (view.status !== filter.value) afterPress(event);
              }}
              className="max-md:min-h-11"
            >
              {filter.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="flex shrink-0 justify-between gap-3 px-6 pb-2 text-caption text-subtle max-md:px-4">
        <span role="status" aria-live={noResult || noProduct || allAdded ? "off" : "polite"} className="tabular-nums">
          {countText}
        </span>
        <span>{page && <KoreaTime value={page.asOf} style="list" />}{page && " 기준"}</span>
      </div>

      <div className="mx-6 flex min-h-0 shrink flex-col overflow-hidden rounded-md border border-panel max-md:mx-0 max-md:flex-1 max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:border-hairline">
        <div
          ref={scroller}
          className="relative h-129 min-h-0 shrink overflow-x-hidden overflow-y-auto overscroll-contain scroll-pt-9 max-md:h-auto max-md:flex-1"
        >
          <div className="sticky top-0 z-sticky flex h-9 items-center gap-4 bg-surface-2 px-3 text-label text-muted max-md:px-4">
            <span className="flex-1">상품 · SKU</span>
            <span className="w-40 shrink-0 text-right whitespace-nowrap max-md:w-30">{order ? "판매 가능 (참고)" : "판매 상태"}</span>
          </div>
          <ul
            // The page the rows belong to is the key: a new page fades in once (200ms); a key typed does not remount the list.
            key={shownPage}
            ref={list}
            id={ids.list}
            role="listbox"
            aria-label="상품"
            aria-busy={busy || undefined}
            hidden={!showRows}
            onMouseDown={(event) => event.preventDefault()}
            className={cn("m-0 list-none p-0", fade && "page-enter")}
          >
            {rows.map((row, index) => {
              const added = isAdded(row);
              const on = index === current;
              return (
                <li
                  key={row.product.id}
                  id={optionId(index)}
                  role="option"
                  title={row.product.name}
                  aria-selected={on}
                  aria-disabled={added}
                  onClick={() => choose(index)}
                  onMouseMove={() => {
                    // The pointer moves the active row but never picks: hover alone does not select (DESIGN).
                    if (current !== index) setActive(index);
                  }}
                  className={cn(
                    "flex h-15 cursor-pointer items-center gap-4 border-t border-hairline px-3 max-md:px-4",
                    "aria-disabled:cursor-not-allowed",
                    "aria-[disabled=false]:hover:bg-surface-2",
                    on && "rounded-xs bg-surface-3 hover:bg-surface-3 focus-ring-inset",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className={cn("truncate text-body", added ? "text-muted" : "text-strong")}>{row.product.name}</div>
                    <div className="truncate font-mono text-mono text-muted">{row.product.sku}</div>
                  </div>
                  <div className="flex w-40 shrink-0 items-center justify-end max-md:w-30">
                    {added ? (
                      <span className="text-caption whitespace-nowrap text-muted">{skuPickerWords.alreadyAdded}</span>
                    ) : order ? (
                      <span className="num text-num-key text-default">
                        <span className="sr-only">판매 가능 </span>
                        {formatCount(row.available)}
                        <span className="sr-only">개</span>
                      </span>
                    ) : (
                      <StatusBadge status={row.available > 0 ? "AVAILABLE" : "OUT_OF_STOCK"} />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {skeleton && !alertShown && (
            <SkeletonGroup label="목록을 불러오는 중입니다">
              {[160, 200, 140, 180, 170].map((width, index) => (
                <div key={index} aria-hidden="true" className="flex h-15 items-center gap-4 border-t border-hairline px-3 max-md:px-4">
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="max-w-full" style={{ width }} />
                    <Skeleton className="w-22" />
                  </div>
                  <Skeleton className="h-6 w-20" />
                </div>
              ))}
            </SkeletonGroup>
          )}

          {alertShown && (
            <div className="p-4">
              <InlineAlert
                tone="danger"
                title={skuPickerWords.errorTitle}
                aria-busy={retrying || undefined}
                actions={
                  <Button aria-disabled={retrying || undefined} onClick={retry} className={pagerButton}>
                    {skuPickerWords.retry}
                  </Button>
                }
              >
                {skuPickerWords.errorBody}
              </InlineAlert>
            </div>
          )}

          <div role="status" aria-live="polite">
            {noResult && (
              <div className="flex flex-col items-start gap-2 px-6 py-8 max-md:px-4">
                <p className="max-w-full text-panel-title text-strong [overflow-wrap:anywhere]">{emptyTitle}</p>
                <p className="text-body text-muted">{skuPickerWords.noResultHelp}</p>
                <Button className="mt-2" onClick={clearAll}>
                  {skuPickerWords.clear}
                </Button>
              </div>
            )}
            {(noProduct || allAdded) && (
              <div className="flex flex-col items-start gap-2 px-6 py-8 max-md:px-4">
                <p className="text-panel-title text-strong">{skuPickerWords.noneTitle}</p>
                <p className="text-body text-muted">{noProduct ? skuPickerWords.noneEmpty : skuPickerWords.noneAdded}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3 px-6 pt-4 pb-6 max-md:border-t max-md:border-hairline max-md:px-4 max-md:pt-2 max-md:pb-[calc(var(--space-2)+env(safe-area-inset-bottom))]">
        <span className="flex-1 text-caption text-subtle max-md:hidden pointer-coarse:hidden">{skuPickerWords.keys}</span>
        <span className="flex-1 text-right text-caption text-muted tabular-nums max-md:text-left pointer-coarse:text-left">
          총 {formatCount(total)}개
        </span>
        <nav aria-label="페이지 이동" className="flex items-center gap-2">
          <Button aria-disabled={noPrev} onClick={(event) => go(-1, event)} className={pagerButton}>
            이전
          </Button>
          <span className="min-w-12 text-center text-caption text-muted tabular-nums">
            {shownPage} / {pages}
          </span>
          <Button aria-disabled={noNext} onClick={(event) => go(1, event)} className={pagerButton}>
            다음
          </Button>
        </nav>
      </div>
      <p role="status" className="sr-only">
        <span key={note.seed}>{note.text}</span>
      </p>
    </>
  );
}

// aria-disabled, not disabled: the focus is never lost when a page button reaches its end (DESIGN, the pager).
const pagerButton =
  "aria-disabled:cursor-default aria-disabled:bg-surface-2 aria-disabled:text-disabled aria-disabled:hover:bg-surface-2 aria-disabled:hover:text-disabled aria-disabled:active:bg-surface-2";
