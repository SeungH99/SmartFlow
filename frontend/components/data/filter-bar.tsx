"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
//   status   the right side line, role="status" aria-live="polite": "재고를 불러오는 중", "1,284개 SKU · 12-06 14:20 기준".
//            The loading sentence is announced at once, not after the 300ms rule.
// The "/" key moves the focus to the search field when no text field has the focus (Decisions 128).
// Widths: search 280px from 1280px, 240px from 768px, full width below. Below 768px the fields stack.
export type SegmentOption = { value: string; label: string };

type SearchProps = {
  label: string;
  placeholder?: string;
  help?: ReactNode;
  // The committed text (from the address). Typing is local until submit.
  value: string;
  onSubmit: (value: string) => void;
};

type SegmentProps = {
  label: string;
  options: readonly SegmentOption[];
  value: string;
  onChange: (value: string) => void;
};

type FilterBarProps = {
  search?: SearchProps;
  segment?: SegmentProps;
  status?: ReactNode;
};

function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function SearchField({ label, placeholder, help, value, onSubmit }: SearchProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // The text follows the address when the address changes (back button, reset) and is the person's own while typing.
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }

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
            className="pl-8"
          />
        </div>
      </div>
      {/* The submit button of the form. A secondary button: the page's one accent button is the page head's. */}
      <Button type="submit">검색</Button>
    </form>
  );
}

function Segment({ label, options, value, onChange }: SegmentProps) {
  const labelId = useId();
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

export function FilterBar({ search, segment, status }: FilterBarProps) {
  return (
    <div data-slot="filter-bar" className="flex flex-wrap items-end gap-3">
      {search && <SearchField {...search} />}
      {segment && <Segment {...segment} />}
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
