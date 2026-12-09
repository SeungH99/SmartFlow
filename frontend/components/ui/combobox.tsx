"use client";

import { conjunctiveParticle } from "@/lib/korean";
import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { CircleAlert, Search } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { formatCount } from "@/lib/format";
import { cn } from "@/lib/utils";

// SkuCombobox (DESIGN SkuCombobox, DS card SkuCombobox, SB ERP-S04). ERP-S04 uses it now and ERP-S06 uses it for order lines.
//
// The input itself is the combobox (role="combobox" + a listbox), and the focus never leaves it: arrows move an active option
// that aria-activedescendant names. Popover only places the list and puts it in a portal.
//   keys   Down and Up move (Down also opens a closed list), Enter picks the active option, Esc closes the list and keeps the
//          text, Tab closes it and goes on, Home and End jump to the first and the last option while the list is open.
//   text   the person's text is searched; a pick puts the SKU in the input. Typing again drops the pick (the parent owns that),
//          so a free text is never taken for a SKU.
//   list   what the parent knows: loading, an error with a retry, or the options. With no option the words say whether the
//          organization has no product at all (empty text) or nothing matches the text. The search itself (250ms after typing
//          stops, late answers dropped) belongs to the parent's reading hook, because the combobox does not read anything.
//   status a role="status" line says the number of results, the pick and the other states to a screen reader.
//   sizes  desktop: options 36px, the list up to 264px. Below 768px: options 44px, the list shows 5 options (220px) and the
//          input scrolls to just under the top bar on focus (DESIGN Decisions 46, SB ERP-S04 390).
export type SkuOption = {
  id: string;
  sku: string;
  name: string;
  // The sellable number the list read gave. It is a reference, not the server's answer for an order (DESIGN: 판매 가능 (참고)).
  available?: number;
};

export type SkuList =
  | { kind: "loading" }
  | { kind: "error"; onRetry: () => void }
  | { kind: "ready"; options: readonly SkuOption[] };

type SkuComboboxProps = {
  id: string;
  // The text of the input (the typed text, or the SKU after a pick).
  text: string;
  onTextChange: (text: string) => void;
  // A product is picked: the text is that product's SKU.
  picked: boolean;
  onPick: (option: SkuOption) => void;
  list: SkuList;
  // The list is shown or hidden: the parent reads the products only while it is shown.
  onOpenChange?: (open: boolean) => void;
  // The reference sellable number (S06). S04 leaves it off (DESIGN: only the order draft shows it).
  showAvailable?: boolean;
  // The input is locked (a write is in the air or waits for its check).
  readOnly?: boolean;
  // The input takes nothing: the order is at its limit (S06). No list opens.
  disabled?: boolean;
  // While its `current` is true a focus does not open the list: the parent moves the focus here to point at an error, and the list
  // must not cover the message under the input (S06).
  quietFocus?: { current: boolean };
  invalid?: boolean;
  describedBy?: string;
  placeholder?: string;
  // The options the parent marks as unusable (a SKU already on the order, S06): not picked, with the words next to them.
  disabledIds?: ReadonlySet<string>;
  disabledNote?: string;
};

const words = {
  loading: "상품을 찾는 중입니다",
  none: "이 조직에 등록된 상품이 없습니다. 상품이 준비되어야 입고할 수 있습니다.",
  error: "상품을 불러오지 못했습니다.",
  retry: "다시 시도",
  hint: "위아래 화살표로 이동하고 Enter로 선택합니다.",
} as const;

function noMatch(text: string): string {
  return `"${text}"${conjunctiveParticle(text)} 일치하는 SKU가 없습니다. 코드를 다시 확인하세요.`;
}

// The typed start of the SKU: the strong text with a thin underline (DS .sf-match).
function Match({ sku, prefix }: { sku: string; prefix: string }) {
  const length = prefix.length;
  if (length === 0 || !sku.toLowerCase().startsWith(prefix.toLowerCase())) return <>{sku}</>;
  return (
    <>
      <span className="text-strong underline decoration-subtle decoration-1 underline-offset-4">{sku.slice(0, length)}</span>
      {sku.slice(length)}
    </>
  );
}

function isNarrow(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches === true;
}

export function SkuCombobox({
  id,
  text,
  onTextChange,
  picked,
  onPick,
  list,
  onOpenChange,
  showAvailable = false,
  readOnly = false,
  disabled = false,
  quietFocus,
  invalid = false,
  describedBy,
  placeholder,
  disabledIds,
  disabledNote = "이미 추가됨",
}: SkuComboboxProps) {
  const listId = useId();
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState(0);
  // What the status line says after a pick or a close; the counts come from the list.
  const [announce, setAnnounce] = useState("");
  const input = useRef<HTMLInputElement>(null);

  function setOpen(next: boolean) {
    setOpenState(next);
    onOpenChange?.(next);
  }

  // A locked or disabled input has no list.
  useEffect(() => {
    if ((readOnly || disabled) && open) {
      setOpenState(false);
      onOpenChange?.(false);
    }
  }, [readOnly, disabled, open, onOpenChange]);

  const prefix = text.trim();
  const options = list.kind === "ready" ? list.options : [];
  // With an error the one row is the retry; the options are the rows an arrow can reach.
  const rows = list.kind === "ready" ? options.length : list.kind === "error" ? 1 : 0;
  const current = rows === 0 ? -1 : Math.min(active, rows - 1);
  const optionId = (index: number) => `${listId}-o${index}`;
  const showList = open && !readOnly && !disabled;

  function pick(index: number) {
    if (list.kind !== "ready") return;
    const option = options[index];
    if (!option || disabledIds?.has(option.id)) return;
    onPick(option);
    setAnnounce(`${option.sku} 선택됨.`);
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (readOnly || disabled || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        if (!open) {
          setActive(0);
          setOpen(true);
        } else if (rows > 0) {
          setActive(Math.min(current + 1, rows - 1));
        }
        break;
      case "ArrowUp":
        event.preventDefault();
        if (!open) {
          setActive(0);
          setOpen(true);
        } else if (rows > 0) {
          setActive(Math.max(current - 1, 0));
        }
        break;
      case "Home":
        // The caret keeps its own Home and End while no list is open.
        if (open && rows > 0) {
          event.preventDefault();
          setActive(0);
        }
        break;
      case "End":
        if (open && rows > 0) {
          event.preventDefault();
          setActive(rows - 1);
        }
        break;
      case "Enter":
        // An open list takes the Enter: it picks, or retries, or waits. It never submits a text that is not a SKU.
        if (!open) break;
        event.preventDefault();
        if (list.kind === "error") list.onRetry();
        else if (current >= 0) pick(current);
        break;
      case "Escape":
        if (open) {
          // Only the list closes: the text stays, and a dialog or sheet around the field stays open too.
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          setAnnounce("목록을 닫았습니다.");
        }
        break;
      default:
    }
  }

  function onChange(event: ChangeEvent<HTMLInputElement>) {
    onTextChange(event.target.value);
    setActive(0);
    setAnnounce("");
    if (!open) setOpen(true);
  }

  function onFocus() {
    if (readOnly || disabled) return;
    // Below 768px the input goes to just under the top bar, so the list has the room (DESIGN Decisions 46).
    if (isNarrow()) input.current?.scrollIntoView({ block: "start" });
    // A picked SKU opens nothing on focus: the person types or presses Down to change it.
    if (!picked && !quietFocus?.current) setOpen(true);
  }

  // The words the status line reads while the list is open: the count, then how to use it.
  const live = !showList
    ? announce
    : list.kind === "loading"
      ? words.loading
      : list.kind === "error"
        ? words.error
        : options.length === 0
          ? prefix
            ? noMatch(prefix)
            : words.none
          : `검색 결과 ${formatCount(options.length)}개. ${words.hint}`;

  return (
    <div data-slot="sku-combobox" data-shake className="relative scroll-mt-16">
      <Popover open={showList}>
        <PopoverAnchor asChild>
          <div className="relative flex items-center">
            <span aria-hidden="true" className="pointer-events-none absolute left-3 inline-flex text-subtle">
              <Icon icon={Search} />
            </span>
            <Input
              ref={input}
              id={id}
              type="text"
              role="combobox"
              aria-expanded={showList}
              aria-controls={showList ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={showList && current >= 0 ? optionId(current) : undefined}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              readOnly={readOnly}
              disabled={disabled}
              placeholder={placeholder}
              value={text}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onFocus={onFocus}
              // The list closes when the focus leaves (Tab, a click elsewhere). A click on an option does not move the
              // focus (its mousedown is cancelled), so this does not fire for a pick.
              onBlur={() => {
                if (open) setOpen(false);
              }}
              className="pl-8"
            />
          </div>
        </PopoverAnchor>
        <PopoverContent
          // The focus stays in the input: nothing here takes it, and the library's own dismissing is off because the input
          // owns Esc and the blur.
          role="presentation"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          className="w-(--radix-popover-trigger-width) p-1"
        >
          <ul
            id={listId}
            role="listbox"
            aria-label="SKU 검색 결과"
            onMouseDown={(event) => event.preventDefault()}
            className="m-0 max-h-66 list-none overflow-auto p-0 max-md:max-h-55"
          >
            {list.kind === "loading" && (
              <li role="presentation" className="flex items-center gap-2 px-2 py-3 text-caption text-subtle">
                <Spinner />
                {words.loading}
              </li>
            )}
            {list.kind === "error" && (
              <li
                role="option"
                id={optionId(0)}
                aria-selected={current === 0}
                aria-label={`${words.error} ${words.retry}`}
                onClick={list.onRetry}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-xs px-2 py-3 text-caption text-danger-text",
                  current === 0 && "bg-surface-3 focus-ring-inset",
                )}
              >
                <span className="flex items-center gap-2">
                  <Icon icon={CircleAlert} />
                  {words.error}
                </span>
                {/* Enter retries (the row is the active option) and so does a press on the row. The button is only the look of
                    the action, not a tab stop: the focus stays in the input. */}
                <Button size="sm" tabIndex={-1} aria-hidden="true">
                  {words.retry}
                </Button>
              </li>
            )}
            {list.kind === "ready" && options.length === 0 && (
              <li role="presentation" className="px-2 py-3 text-caption text-subtle">
                {prefix ? noMatch(prefix) : words.none}
              </li>
            )}
            {list.kind === "ready" &&
              options.map((option, index) => {
                const disabled = disabledIds?.has(option.id) === true;
                return (
                  <li
                    key={option.id}
                    id={optionId(index)}
                    role="option"
                    aria-selected={current === index}
                    aria-disabled={disabled || undefined}
                    onClick={() => pick(index)}
                    onMouseMove={() => {
                      // The pointer moves the active option but never picks: hover alone does not select (DESIGN).
                      if (current !== index) setActive(index);
                    }}
                    className={cn(
                      "flex min-h-9 cursor-pointer items-center gap-3 rounded-xs px-2 py-1 text-body text-default pointer-coarse:min-h-11 max-md:min-h-11",
                      disabled && "cursor-not-allowed text-disabled",
                      current === index && "bg-surface-3 focus-ring-inset",
                    )}
                  >
                    <span className={cn("w-28 shrink-0 font-mono text-mono", disabled ? "text-disabled" : "text-strong")}>
                      <Match sku={option.sku} prefix={prefix} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{option.name}</span>
                    {disabled && <span className="shrink-0 text-caption">{disabledNote}</span>}
                    {showAvailable && option.available !== undefined && !disabled && (
                      <span className="num shrink-0 text-caption text-subtle">
                        <span className="sr-only">참고 </span>판매 가능 {formatCount(option.available)}
                      </span>
                    )}
                  </li>
                );
              })}
          </ul>
        </PopoverContent>
      </Popover>
      <p role="status" aria-live="polite" className="sr-only">
        {live}
      </p>
    </div>
  );
}
