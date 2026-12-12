"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useNarrow } from "@/components/use-narrow";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

// DESIGN FilterBar (SB S03 and S05): a search field, a status segment, and on the right a status line.
//   search   body font input with a magnifier, labelled above. The text is sent when the person submits, by Enter or by the
//            [검색] button beside the input, never on every key (Rulings G15, DESIGN Decisions 138), so the screen's
//            onSubmit writes the address and the list is read again.
//            `help` is the one-line hint ("SKU 앞부분", G15). It sits inside the label as small text, the way DESIGN Field
//            writes a unit or a requirement, so the row of fields keeps one height and the hint is read with the label.
//   segment  Radix ToggleGroup type="single": one Tab stop, arrows move, the pressed one is an ink pill. Pressing the
//            pressed one again does nothing (there is always one value). `value` is one of the option values; a list
//            whose "전체" is "no filter" maps that option to its own value (for example "ALL") in the screen.
//           `mode="debounce"` is the other way (ERP-S05, sheet: 「250ms 지연」, user decision 2026-12-08): the text is sent `delayMs`
//            (250) after typing stops, Enter sends it at once, and there is no [검색] button. The input stays mounted and keeps the
//            focus while the list reads again, and the text the person typed is never replaced by the committed value.
//            `narrowAsSelect` (ERP-S05 with its eight statuses, SB-ERP-S05-390-external 3번): below 768px the eight values do not fit one line, so the segment
//            is a native select (44px) that changes the list as soon as a value is picked. A list with few values keeps the segment at every width.
//   toggle   one on/off button under its own label (ERP-S03 안전재고 [부족], 2.0 기능 3). Radix ToggleGroup type="multiple" with one item,
//            so the item is a button with aria-pressed (the single group makes radios). Pressing the pressed one turns it off.
//   status   the right side line, role="status" aria-live="polite": "재고를 불러오는 중", "1,284개 SKU · 12-06 14:20 기준".
//            The loading sentence is announced at once, not after the 300ms rule.
// The "/" key moves the focus to the search field when no text field has the focus (Decisions 128).
// Widths: search 280px from 1280px, 240px from 768px, full width below. Below 768px the fields stack.
export type SegmentOption = { value: string; label: string };

export const searchDebounceMs = 250;

type SearchProps = {
  label: string;
  placeholder?: string;
  help?: ReactNode;
  // The committed text (from the address). Typing is local until it is sent.
  value: string;
  onSubmit: (value: string) => void;
  // "submit" (default): Enter or the [검색] button. "debounce": sent when typing stops, Enter sends at once, no button.
  mode?: "submit" | "debounce";
  delayMs?: number;
};

type SegmentProps = {
  label: string;
  options: readonly SegmentOption[];
  value: string;
  onChange: (value: string) => void;
  narrowAsSelect?: boolean;
};

type ToggleProps = {
  label: string;
  // The one button's text, e.g. 부족.
  text: string;
  pressed: boolean;
  onChange: (pressed: boolean) => void;
};

type FilterBarProps = {
  search?: SearchProps;
  segment?: SegmentProps;
  toggle?: ToggleProps;
  status?: ReactNode;
};

function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function SearchField({ label, placeholder, help, value, onSubmit, mode = "submit", delayMs = searchDebounceMs }: SearchProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // The text follows the address when the address changes (back button, reset) and is the person's own while typing.
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  // The text last sent (or committed by the address), so a pause already answered by Enter does not send again.
  const sent = useRef(value);
  // An IME is composing (Korean, Japanese, Chinese): the letters are not final, so no pause is counted until compositionend.
  const [composing, setComposing] = useState(false);
  const composingNow = useRef(false);
  if (seen !== value) {
    setSeen(value);
    sent.current = value;
    // In debounce mode the committed text is the typed text trimmed: keep what the person typed (a space at the end, more letters).
    if (mode === "submit" || value !== draft.trim()) setDraft(value);
  }

  // The latest handler, so a timer that fires later commits against the list as it is then (a filter pressed meanwhile stays).
  const latest = useRef(onSubmit);
  latest.current = onSubmit;
  useEffect(() => {
    if (mode !== "debounce" || composing || draft.trim() === value || draft.trim() === sent.current) return;
    const timer = setTimeout(() => {
      // Enter may have sent this text while the pause was running.
      if (draft.trim() === sent.current) return;
      sent.current = draft.trim();
      latest.current(draft.trim());
    }, delayMs);
    return () => clearTimeout(timer);
  }, [mode, composing, draft, value, delayMs]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.defaultPrevented || typingIn(event.target)) return;
      event.preventDefault();
      input.current?.focus();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mode === "debounce" && composingNow.current) return;
    if (mode === "debounce" && (draft.trim() === value || draft.trim() === sent.current)) return;
    sent.current = draft.trim();
    onSubmit(draft.trim());
  }

  return (
    <form role="search" onSubmit={submit} className="flex min-w-0 items-end gap-2 max-md:w-full">
      <div className="flex min-w-0 flex-col gap-2 max-md:flex-1 md:w-60 xl:w-70">
        <label htmlFor={id} className="text-label text-muted">
          {label}
          {help && <span className="ml-1 font-normal text-subtle">{help}</span>}
        </label>
        <div className="relative flex items-center">
          <span aria-hidden="true" className="pointer-events-none absolute left-3 inline-flex text-subtle">
            <Icon icon={Search} />
          </span>
          <Input
            ref={input}
            id={id}
            type="text"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-keyshortcuts="/"
            placeholder={placeholder}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composingNow.current = true;
              setComposing(true);
            }}
            onCompositionEnd={() => {
              composingNow.current = false;
              setComposing(false);
            }}
            className="pl-8"
          />
        </div>
      </div>
      {/* The submit button of the form. A secondary button: the page's one accent button is the page head's. */}
      {mode === "submit" && <Button type="submit">검색</Button>}
    </form>
  );
}

function Segment({ label, options, value, onChange, narrowAsSelect = false }: SegmentProps) {
  const labelId = useId();
  const narrow = useNarrow();
  if (narrowAsSelect && narrow) {
    return (
      <div className="flex flex-col gap-2 max-md:w-full">
        <span id={labelId} className="text-label text-muted">{label}</span>
        <div className="relative">
          <select
            aria-labelledby={labelId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="min-h-11 w-full appearance-none rounded-sm border border-control bg-surface-1 pr-8 pl-3 text-panel-title font-normal text-default transition-colors hover:border-control-hover focus-visible:border-control-hover focus-visible:focus-ring"
          >
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <Icon icon={ChevronDown} className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 max-md:w-full">
      <span id={labelId} className="text-label text-muted">{label}</span>
      <ToggleGroup
        type="single"
        aria-labelledby={labelId}
        value={value}
        onValueChange={(next) => {
          // Pressing the pressed one gives "". There is always one value, so it is ignored.
          if (next) onChange(next);
        }}
      >
        {options.map((option) => (
          <ToggleGroupItem key={option.value} value={option.value}>
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

function SingleToggle({ label, text, pressed, onChange }: ToggleProps) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-2 max-md:w-full">
      <span id={labelId} className="text-label text-muted">{label}</span>
      <ToggleGroup type="multiple" aria-labelledby={labelId} value={pressed ? [text] : []} onValueChange={(next) => onChange(next.includes(text))}>
        <ToggleGroupItem value={text}>{text}</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}

export function FilterBar({ search, segment, toggle, status }: FilterBarProps) {
  return (
    <div data-slot="filter-bar" className="flex flex-wrap items-end gap-3">
      {search && <SearchField {...search} />}
      {segment && <Segment {...segment} />}
      {toggle && <SingleToggle {...toggle} />}
      <p
        role="status"
        aria-live="polite"
        className="ml-auto flex min-h-5 items-center text-caption text-muted max-md:ml-0 max-md:w-full"
      >
        {status}
      </p>
    </div>
  );
}
