"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { Icon } from "@/components/icon";
import { searchDebounceMs } from "@/components/data/filter-bar";
import { useCustomerPickerPage } from "@/components/data/use-customer-picker-page";
import { usePickerRetry } from "@/components/data/use-picker-retry";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { SkeletonGroup, Skeleton } from "@/components/ui/skeleton";
import { useNarrow } from "@/components/use-narrow";
import { customerPickerPageSize } from "@/lib/customers";
import type { CustomerRef, CustomerRow } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { useDelayedFlag } from "@/lib/use-delayed-flag";
import { cn } from "@/lib/utils";

// 거래처 선택 모달 (ERP-S06·S07 주문 초안, 1.0 계획 4-C: SKU 선택 모달과 같은 모달 패턴. 이 모달을 따로 그린 장은 없다).
//
//   trigger  양식의 한 칸. 고른 거래처 이름이나 안내 문구를 보인다. 누르면 모달만 연다(칸 검사가 실패해도 열지 않는다). 거래처는 선택
//            항목이라 고르면 오른쪽에 [지우기]가 생긴다. 지우면 포커스는 trigger로 돌아온다.
//   modal    Dialog(min(720px, 100% - 32px)). 768px 미만은 전체 화면 Sheet다. 열면 포커스는 검색 입력이다(대화상자 제목이 포커스를 받는다는
//            규칙의 한 예외, SKU 선택과 같다). Esc와 고른 뒤에는 포커스가 trigger로 돌아온다. 모달의 상태(검색어, 쪽)는 열 때마다 비어 시작한다.
//   search   listbox 위의 combobox(aria-activedescendant). 위아래로 옮기고 Enter로 고르며, IME가 조합 중이면 아무것도 하지 않는다.
//            글자를 멈추고 250ms 뒤에 읽고 Enter는 바로 읽는다. 읽는 동안 이전 행이 남고(aria-busy) 300ms가 넘으면 스켈레톤이다.
//   list     8개씩, 행 60px(이름, 담당자). 사용 중인 거래처만 나온다(사용 안 함은 서버가 거른다).
//   footer   키 안내(터치 제외), 총 n곳, [이전] [다음]과 「1 / n」. 버튼은 aria-disabled라 포커스를 잃지 않는다.
//            마우스로 누르면 포커스가 검색으로 돌아가고 키보드로 누르면 그 버튼에 남으며 터치(pointer: coarse)에서는 옮기지 않는다.
//   retry    읽기가 실패하면 InlineAlert와 [다시 불러오기]. 다시 읽는 동안에도 알림과 버튼이 남는다(aria-busy, aria-disabled). 포커스 규칙은
//            SKU 선택과 같은 훅(`usePickerRetry`)이다: 키보드로 눌러 다시 실패하면 그 버튼에 남고, 성공하면 검색 입력으로 간다(이슈 #88).

export const customerPickerWords = {
  placeholder: "거래처를 검색해 선택하세요 (선택)",
  title: "거래처 선택",
  hint: "주문에 붙일 거래처를 고르세요. 고르지 않아도 됩니다.",
  search: "거래처 이름 검색",
  searchPlaceholder: "거래처 이름…",
  keys: "↑↓ 이동 · Enter 선택 · Esc 닫기",
  noneTitle: "선택할 수 있는 거래처가 없습니다",
  noneBody: "사용 중인 거래처가 없습니다. 거래처 화면에서 등록하세요.",
  noResultHelp: "이름의 일부만 입력해도 찾습니다. 사용 안 함 거래처는 나오지 않습니다.",
  clear: "검색어 지우기",
  clearValue: "거래처 지우기",
  errorTitle: "거래처 목록을 불러오지 못했습니다",
  errorBody: "입력한 값과 다른 칸은 그대로입니다. 다시 불러오세요.",
  retry: "다시 불러오기",
} as const;

function coarsePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

type CustomerPickerProps = {
  // The id of the trigger button.
  id: string;
  // The id of the visible label that names the field.
  labelId: string;
  value: CustomerRef | null;
  onPick: (customer: CustomerRef) => void;
  onClear: () => void;
  // A write is in the air or waits for its check: the trigger stays but opens nothing (aria-disabled, keeps the focus).
  locked?: boolean;
  // The red border of a field the server refused. The words come from the form through `describedBy`; no aria-invalid (as the SKU picker).
  invalid?: boolean;
  describedBy?: string;
};

export function CustomerPicker({ id, labelId, value, onPick, onClear, locked = false, invalid = false, describedBy }: CustomerPickerProps) {
  const valueId = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const narrow = useNarrow();

  // A lock that comes while the modal is open closes it: nothing may be picked into a form that is sending.
  useEffect(() => {
    if (locked && open) setOpen(false);
  }, [locked, open]);

  const modal = {
    searchRef: search,
    onChoose: (row: CustomerRow) => {
      onPick({ id: row.id, name: row.name, isActive: row.isActive });
      setOpen(false);
    },
  };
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
    <div data-slot="customer-picker" className="flex min-w-0 items-center gap-2">
      <button
        ref={trigger}
        id={id}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-describedby={describedBy}
        aria-disabled={locked || undefined}
        onClick={() => {
          if (!locked) setOpen(true);
        }}
        className={cn(
          "flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm border border-control bg-surface-1 px-3 text-left text-body text-default",
          "transition-colors hover:border-control-hover focus-visible:border-control-hover focus-visible:focus-ring",
          "aria-disabled:cursor-default aria-disabled:border-dashed",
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
              <span className="min-w-0 truncate">{value.name}</span>
              {!value.isActive && <span className="shrink-0 text-caption text-muted">사용 안 함</span>}
            </>
          ) : (
            <span className="truncate text-subtle">{customerPickerWords.placeholder}</span>
          )}
        </span>
        <span className="text-muted">
          <Icon icon={ChevronDown} />
        </span>
      </button>
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`${customerPickerWords.clearValue}(${value.name})`}
          aria-disabled={locked || undefined}
          onClick={() => {
            if (locked) return;
            onClear();
            trigger.current?.focus();
          }}
          className="shrink-0 max-md:min-h-11"
        >
          지우기
        </Button>
      )}
      {narrow ? (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent side="bottom" onOpenAutoFocus={focusSearch} onCloseAutoFocus={returnFocus} onEscapeKeyDown={onEscape} className="overflow-hidden">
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

type BodyProps = {
  searchRef: RefObject<HTMLInputElement | null>;
  onChoose: (row: CustomerRow) => void;
  narrow: boolean;
  composing: RefObject<boolean>;
};

type View = { q: string; cursor: string | null; page: number };
const firstPage: View = { q: "", cursor: null, page: 1 };

function PickerBody({ searchRef, onChoose, narrow, composing }: BodyProps) {
  const ids = { list: useId(), option: useId() };
  const optionId = (index: number) => `${ids.option}-o${index}`;
  const Title = narrow ? SheetTitle : DialogTitle;
  const Description = narrow ? SheetDescription : DialogDescription;
  const Close = narrow ? SheetClose : DialogClose;

  const [text, setText] = useState("");
  const [view, setView] = useState<View>(firstPage);
  const [active, setActive] = useState(0);
  // 키보드 재시도가 다시 실패하면 실패 문구를 상태 줄(화면에 보이지 않는 role="status")로 한 번 더 읽어 준다. SKU 선택과 같다.
  const [note, setNote] = useState({ text: "", seed: 0 });
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // A composition that never ended (the modal closed under it) must not swallow the next Esc.
  useEffect(() => {
    composing.current = false;
    return () => {
      composing.current = false;
    };
  }, [composing]);

  // The text is sent 250ms after the typing stops, also while an IME still composes the last syllable. A new text asks for the first page.
  const typed = text.trim();
  useEffect(() => {
    if (typed === view.q) return;
    const timer = setTimeout(() => {
      setView((previous) => ({ ...previous, q: typed, cursor: null, page: 1 }));
      setActive(0);
    }, searchDebounceMs);
    return () => clearTimeout(timer);
  }, [typed, view.q]);

  const query = useCustomerPickerPage({ q: view.q, cursor: view.cursor });
  const page = query.data;
  const placeholder = query.isPlaceholderData;
  const fetching = query.isFetching;
  // 데이터가 없는 쿼리는 다시 읽는 동안 "pending"이라 `isError`가 false가 된다. 실패 알림과 방금 누른 버튼이 그때 사라지면 포커스가
  // 대화상자로 떨어진다. 알림을 남기는 규칙(aria-busy, aria-disabled, 키보드 재시도의 포커스)은 SKU 선택과 같은 훅이다(use-picker-retry.ts).
  const viewKey = `${view.q}\u0000${view.cursor ?? ""}`;
  const failed = query.isError && !fetching;
  const { retrying, alertShown, retry } = usePickerRetry({
    query,
    viewKey,
    failed,
    searchRef,
    announce,
    errorTitle: customerPickerWords.errorTitle,
    afterPress,
  });
  const waiting = typed !== view.q;
  const busy = waiting || fetching;
  // 다시 읽는 동안 알림 아래에는 스켈레톤을 겹치지 않는다.
  const skeleton = useDelayedFlag(fetching && !alertShown && (placeholder || page === undefined));

  const shown = useRef(1);
  const shownPage = placeholder ? shown.current : view.page;
  useEffect(() => {
    shown.current = shownPage;
  }, [shownPage]);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [shownPage]);

  const rows = page?.results ?? [];
  const unfiltered = view.q === "";
  const settled = page !== undefined && !placeholder && !failed;
  const noCustomer = settled && unfiltered && page.count === 0;
  const noResult = settled && !noCustomer && rows.length === 0;
  const showRows = rows.length > 0 && !alertShown && !skeleton;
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
    // The rows of an earlier text (placeholder), or a text not sent yet, are not what the person asked for: no pick.
    if (placeholder || waiting) return;
    const row = rows[index];
    if (row) onChoose(row);
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!showRows) return;
      setActive(event.key === "ArrowDown" ? Math.min(current + 1, rows.length - 1) : Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (waiting) {
        // The text is not read yet: send it at once instead of picking a row of the earlier text.
        setView((previous) => ({ ...previous, q: typed, cursor: null, page: 1 }));
        setActive(0);
      } else if (showRows && !placeholder) {
        choose(current);
      }
    }
  }

  // A mouse press returns the focus to the search; a keyboard press stays on its button; on touch nothing moves, so the on-screen
  // keyboard does not come back. A keyboard "click" has detail 0.
  function afterPress(event: ReactMouseEvent) {
    if (event.detail > 0 && !coarsePointer()) searchRef.current?.focus({ preventScroll: true });
  }

  function go(direction: 1 | -1, event: ReactMouseEvent) {
    if (!page || placeholder) return;
    const cursor = direction === 1 ? page.nextCursor : page.previousCursor;
    if (cursor === null) return;
    afterPress(event);
    setView((previous) => ({ ...previous, cursor, page: previous.page + direction }));
    setActive(0);
  }

  function clearText(event: ReactMouseEvent) {
    afterPress(event);
    setText("");
    setView(firstPage);
    setActive(0);
    searchRef.current?.focus({ preventScroll: true });
  }

  const total = page?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / customerPickerPageSize));
  const from = (shownPage - 1) * customerPickerPageSize + 1;
  const countText = !page || rows.length === 0 ? "0곳" : `${formatCount(from)}–${formatCount(from + rows.length - 1)} / ${formatCount(total)}곳`;
  const noPrev = !page || placeholder || page.previousCursor === null;
  const noNext = !page || placeholder || page.nextCursor === null;
  const emptyTitle = view.q ? `「${view.q}」에 맞는 거래처가 없습니다` : "조건에 맞는 거래처가 없습니다";

  return (
    <>
      <div className="flex shrink-0 items-start gap-4 px-6 pt-6 pb-4 max-md:pt-[calc(var(--space-2)+env(safe-area-inset-top))] max-md:pr-2 max-md:pb-2 max-md:pl-4">
        <div className="flex min-h-9 min-w-0 flex-1 flex-col justify-center max-md:min-h-11">
          <Title className="text-panel-title text-strong">{customerPickerWords.title}</Title>
          <Description className="mt-1 text-caption text-muted">{customerPickerWords.hint}</Description>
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
            aria-label={customerPickerWords.search}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={customerPickerWords.searchPlaceholder}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActive(0);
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
      </div>

      <div className="flex shrink-0 justify-between gap-3 px-6 pb-2 text-caption text-subtle max-md:px-4">
        <span role="status" aria-live={noResult || noCustomer ? "off" : "polite"} className="tabular-nums">
          {countText}
        </span>
      </div>

      <div className="mx-6 flex min-h-0 shrink flex-col overflow-hidden rounded-md border border-panel max-md:mx-0 max-md:flex-1 max-md:rounded-none max-md:border-x-0 max-md:border-b-0 max-md:border-hairline">
        <div
          ref={scroller}
          className="relative h-129 min-h-0 shrink overflow-x-hidden overflow-y-auto overscroll-contain scroll-pt-9 max-md:h-auto max-md:flex-1"
        >
          <div className="sticky top-0 z-sticky flex h-9 items-center gap-4 bg-surface-2 px-3 text-label text-muted max-md:px-4">
            <span className="flex-1">거래처 · 담당자</span>
          </div>
          <ul
            key={shownPage}
            ref={list}
            id={ids.list}
            role="listbox"
            aria-label="거래처"
            aria-busy={busy || undefined}
            hidden={!showRows}
            onMouseDown={(event) => event.preventDefault()}
            className="m-0 list-none p-0"
          >
            {rows.map((row, index) => {
              const on = index === current;
              return (
                <li
                  key={row.id}
                  id={optionId(index)}
                  role="option"
                  title={row.name}
                  aria-selected={on}
                  onClick={() => choose(index)}
                  onMouseMove={() => {
                    // The pointer moves the active row but never picks: hover alone does not select (DESIGN).
                    if (current !== index) setActive(index);
                  }}
                  className={cn(
                    "flex h-15 cursor-pointer items-center gap-4 border-t border-hairline px-3 max-md:px-4",
                    "hover:bg-surface-2",
                    on && "rounded-xs bg-surface-3 hover:bg-surface-3 focus-ring-inset",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body text-strong">{row.name}</div>
                    <div className="truncate text-caption text-muted">{row.contactName || "담당자 없음"}</div>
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
                </div>
              ))}
            </SkeletonGroup>
          )}

          {alertShown && (
            <div className="p-4">
              <InlineAlert
                tone="danger"
                title={customerPickerWords.errorTitle}
                aria-busy={retrying || undefined}
                actions={
                  <Button aria-disabled={retrying || undefined} onClick={retry} className={pagerButton}>
                    {customerPickerWords.retry}
                  </Button>
                }
              >
                {customerPickerWords.errorBody}
              </InlineAlert>
            </div>
          )}

          <div role="status" aria-live="polite">
            {noResult && (
              <div className="flex flex-col items-start gap-2 px-6 py-8 max-md:px-4">
                <p className="max-w-full text-panel-title text-strong [overflow-wrap:anywhere]">{emptyTitle}</p>
                <p className="text-body text-muted">{customerPickerWords.noResultHelp}</p>
                <Button className="mt-2" onClick={clearText}>
                  {customerPickerWords.clear}
                </Button>
              </div>
            )}
            {noCustomer && (
              <div className="flex flex-col items-start gap-2 px-6 py-8 max-md:px-4">
                <p className="text-panel-title text-strong">{customerPickerWords.noneTitle}</p>
                <p className="text-body text-muted">{customerPickerWords.noneBody}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3 px-6 pt-4 pb-6 max-md:border-t max-md:border-hairline max-md:px-4 max-md:pt-2 max-md:pb-[calc(var(--space-2)+env(safe-area-inset-bottom))]">
        <span className="flex-1 text-caption text-subtle max-md:hidden pointer-coarse:hidden">{customerPickerWords.keys}</span>
        <span className="flex-1 text-right text-caption text-muted tabular-nums max-md:text-left pointer-coarse:text-left">총 {formatCount(total)}곳</span>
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
