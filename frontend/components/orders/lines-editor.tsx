"use client";

import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { CircleAlert, Info, Plus, Trash2 } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { ListEmpty } from "@/components/data/list-states";
import { useSkuSearch } from "@/components/inventory/use-sku-search";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { SkuCombobox, type SkuOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useNarrow } from "@/components/use-narrow";
import { ValidationLive, shakeFields, useValidationFeedback, type ValidationFeedback } from "@/components/validation-feedback";
import { formatCount } from "@/lib/format";
import {
  activeLines,
  excessRowCount,
  lineChange,
  lineMessages,
  maxOrderLines,
  referenceExcess,
  type DraftLine,
  type LineErrors,
} from "@/lib/order-lines";
import { cleanQuantityInput, formatQuantityInput } from "@/lib/quantity";
import { cn } from "@/lib/utils";

// The line item editor (DESIGN LineItemEditor, SB-ERP-S06-1440-empty, -1440-limit and -390). ERP-S06 uses it for the new draft and
// ERP-S07 uses the same component for the draft it edits (`tracking`). The lines are the parent's state (`lines`, `onChange`), in
// the order the person entered them; this component owns the SKU search, the focus moves and which messages show.
//
//   tracking  (ERP-S07, Decisions 127) the lines know what the last saved version had (`savedQuantity`). A changed quantity says
//             「수정됨 · 저장값 n」, a new line 「추가됨」. Deleting a saved line keeps it at the bottom (struck through,
//             「삭제됨 · 저장값 n」, [되살리기]) until the draft is saved; the head says 「삭제 n」. The focus goes to its
//             [되살리기], and a restore puts the saved quantity back and the focus on the quantity. Adding a product whose saved line
//             was deleted restores that line. A deleted line is not counted and is not in the request.
//
//   adding    pick a product in the combobox, press [품목 추가]: the line is added at the bottom (never twice for one product, up to
//             20) and the focus goes to its quantity. The combobox is cleared and takes the next one.
//   deleting  the focus goes to the quantity of the line that took the place (or the one before it), and to [품목 추가] when no
//             line is left.
//   errors    a quantity that is empty, 0, a decimal or over 1,000,000 is told on its own line when the person leaves the field and
//             after a try to save. The parent decides what shows (visibleLineErrors: the saving try, the server's messages) and gives it as `errors`.
//   limit     at 20 lines the search and [품목 추가] are disabled and the limit sentence says what to do.
//   narrow    below 768px the table becomes two-line cards (SKU and name, then the reference number, the quantity and delete).
//   search    only the search can fail: the lines the person entered stay, and the list offers its own retry.
// The sellable number of a line is the reference the search gave when the line was added (판매 가능 (참고)). It is never worked
// out here and the server checks the real stock when the order is confirmed.

export const referenceHelp = "이 화면을 연 시각의 판매 가능입니다. 주문을 확정할 때 서버가 다시 확인합니다.";

export type LinesEditorHandle = {
  // The SKU search input (the empty-list error and a missing pick point here).
  focusSearch: () => void;
  // The quantity input of a line.
  focusQuantity: (key: string) => void;
  // The empty fields a failed check of the screen blocked (an empty list, an empty quantity) shake once. A field that has a value
  // the check refuses (0, a decimal, too many, a product twice) keeps its border and message and stays still (Decisions 146).
  // No focus moves.
  shake: (found: { list: string | null; rows: Record<string, string> }) => void;
};

type Props = {
  lines: readonly DraftLine[];
  onChange: (lines: DraftLine[]) => void;
  // Messages the person is meant to see now (from visibleLineErrors, which adds the server's).
  errors: LineErrors;
  // A write is in the air or waits for its check: nothing can be changed.
  locked?: boolean;
  // The quantity text of a line changed: the parent forgets the server's message for that line.
  onEdit?: (key: string) => void;
  // The person left a quantity field that has text: its message may show from now on (visibleLineErrors).
  onLeave?: (key: string) => void;
  // ERP-S07: show what changed against the saved version, keep deleted saved lines for [되살리기].
  tracking?: boolean;
  // "bar": the count lives in the fixed bottom bar below 768px (ERP-S06). "own": the head stays and carries the count (ERP-S07).
  head?: "bar" | "own";
  // Rows with a danger tint (409 INSUFFICIENT_STOCK). Their message is in `errors.rows`.
  tinted?: ReadonlySet<string>;
  // The form's own failed-check feedback (useValidationFeedback). With it the form draws the one assertive line and the editor's
  // messages go there; without it the editor draws its own (a failed [품목 추가] is the only thing it announces).
  validation?: ValidationFeedback;
  ref?: Ref<LinesEditorHandle>;
};

type Picked = { product: { id: string; sku: string; name: string }; available: number };
type Target = { kind: "quantity"; key: string; token: number } | { kind: "restore"; key: string; token: number } | { kind: "add"; token: number };

function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="flex items-start gap-2 text-caption text-danger-text">
      <span className="flex h-4.5 items-center">
        <Icon icon={CircleAlert} />
      </span>
      {children}
    </p>
  );
}

// 「판매 가능 (참고)」 help: a Popover that opens on press and closes with Esc (Decisions 122), as the sellable help of ERP-S03.
export function ReferenceHelp({ side = "bottom", className }: { side?: "top" | "bottom"; className?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="판매 가능 (참고) 뜻"
          className={
            "relative size-6 min-h-6 w-6 text-subtle after:absolute after:-inset-2 hover:text-strong aria-expanded:bg-surface-3 aria-expanded:text-strong max-md:min-h-6 max-md:w-6 pointer-coarse:min-h-6 pointer-coarse:w-6" +
            (className ? ` ${className}` : "")
          }
        >
          <Icon icon={Info} />
        </Button>
      </PopoverTrigger>
      <PopoverContent side={side} align="end" className="w-64 p-3 text-body font-normal whitespace-normal text-default">
        {referenceHelp}
      </PopoverContent>
    </Popover>
  );
}

export function LinesEditor({ lines, onChange, errors, locked = false, onEdit, onLeave, tracking = false, head = "bar", tinted, validation: shared, ref }: Props) {
  const base = useId();
  const narrow = useNarrow();
  const ids = { head: `${base}-head`, search: `${base}-search`, searchError: `${base}-search-error`, limit: `${base}-limit` };
  const qtyId = (key: string) => `${base}-q-${key}`;
  const noteId = (key: string) => `${base}-n-${key}`;
  const restoreId = (key: string) => `${base}-r-${key}`;
  // The lines on screen and in the request. A deleted saved line is listed after them (tracking).
  const shown = activeLines(lines);
  const removed = lines.filter((line) => line.removed);
  const addButton = useRef<HTMLButtonElement>(null);
  const counter = useRef(0);

  // ---- the search --------------------------------------------------------------------------------------------------
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const search = useSkuSearch({ text, enabled: listOpen });
  // [품목 추가] with nothing picked, or the product already on the order: the focus stays on the button, an assertive line reads
  // the message once and the search shakes (DESIGN Decisions 145, 146).
  const own = useValidationFeedback();
  const validation = shared ?? own;
  const atLimit = shown.length >= maxOrderLines;
  const taken = new Set(shown.map((line) => line.productId));

  function pick(option: SkuOption) {
    const row = search.balanceOf(option.id);
    setText(option.sku);
    setPickError(null);
    if (row) setPicked({ product: row.product, available: row.available });
  }

  function changeText(next: string) {
    setText(next);
    setPicked(null);
    setPickError(null);
  }

  // ---- focus -------------------------------------------------------------------------------------------------------
  const [target, setTarget] = useState<Target | null>(null);
  useEffect(() => {
    if (!target) return;
    if (target.kind === "add") addButton.current?.focus();
    else if (target.kind === "restore") document.getElementById(restoreId(target.key))?.focus();
    else document.getElementById(qtyId(target.key))?.focus();
    // qtyId is a function of the stable id base; the token makes a repeated target run again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  // The focus goes to the search to point at its message; the list stays shut so it does not cover the message.
  const quiet = useRef(false);
  function focusSearchQuietly() {
    quiet.current = true;
    document.getElementById(ids.search)?.focus();
    quiet.current = false;
  }

  useImperativeHandle(ref, () => ({
    focusSearch: focusSearchQuietly,
    focusQuantity: (key) => document.getElementById(qtyId(key))?.focus(),
    shake: (found) =>
      shakeFields([
        ...(found.list && shown.length === 0 ? [ids.search] : []),
        ...lines.filter((line) => !line.removed && found.rows[line.key] !== undefined && line.quantityText.trim() === "").map((line) => qtyId(line.key)),
      ]),
  }));

  // ---- changing the lines ------------------------------------------------------------------------------------------
  function addLine() {
    if (locked || atLimit) return;
    if (!picked) {
      setPickError(lineMessages.pickFirst);
      // Only an empty search shakes; a text typed but never picked has its message and stays still.
      validation.fail(`SKU 검색: ${lineMessages.pickFirst}`, text.trim() === "" ? [ids.search] : []);
      return;
    }
    if (taken.has(picked.product.id)) {
      setPickError(lineMessages.duplicate);
      validation.fail(`SKU 검색: ${lineMessages.duplicate}`, []);
      return;
    }
    // A product whose saved line was deleted comes back as that line, not as a second line of the same product.
    const gone = lines.find((line) => line.removed && line.productId === picked.product.id);
    if (gone) {
      restoreLine(gone.key);
      setText("");
      setPicked(null);
      setPickError(null);
      validation.clear();
      return;
    }
    counter.current += 1;
    const key = `l${counter.current}`;
    onChange([
      ...lines,
      { key, productId: picked.product.id, sku: picked.product.sku, name: picked.product.name, available: picked.available, quantityText: "" },
    ]);
    setText("");
    setPicked(null);
    setPickError(null);
    // The message of the failed press is answered: a line that stays would be read again by whoever browses the page.
    validation.clear();
    setTarget({ kind: "quantity", key, token: (target?.token ?? 0) + 1 });
  }

  function deleteLine(key: string) {
    if (locked) return;
    const line = lines.find((candidate) => candidate.key === key);
    if (!line) return;
    const token = (target?.token ?? 0) + 1;
    if (tracking && line.savedQuantity !== undefined) {
      // A saved line stays, struck through, until the draft is saved: the focus goes to its [되살리기].
      onChange(lines.map((candidate) => (candidate.key === key ? { ...candidate, removed: true } : candidate)));
      onEdit?.(key);
      setTarget({ kind: "restore", key, token });
      return;
    }
    const index = shown.findIndex((candidate) => candidate.key === key);
    const rest = lines.filter((candidate) => candidate.key !== key);
    onChange(rest);
    const near = shown.filter((candidate) => candidate.key !== key);
    const next = near[index] ?? near[index - 1];
    setTarget(next ? { kind: "quantity", key: next.key, token } : { kind: "add", token });
  }

  // Back to the saved quantity, at the line's own place; the focus goes to its quantity.
  function restoreLine(key: string) {
    // A restored line is one more active line: not past the limit.
    if (locked || atLimit) return;
    const line = lines.find((candidate) => candidate.key === key);
    if (!line || line.savedQuantity === undefined) return;
    onEdit?.(key);
    onChange(
      lines.map((candidate) =>
        candidate.key === key ? { ...candidate, removed: false, quantityText: formatQuantityInput(String(line.savedQuantity)) } : candidate,
      ),
    );
    setTarget({ kind: "quantity", key, token: (target?.token ?? 0) + 1 });
  }

  function changeQuantity(key: string, raw: string) {
    onEdit?.(key);
    onChange(lines.map((line) => (line.key === key ? { ...line, quantityText: cleanQuantityInput(raw) } : line)));
  }

  function leaveQuantity(key: string) {
    const line = lines.find((candidate) => candidate.key === key);
    if (!line) return;
    if (line.quantityText.trim() !== "") onLeave?.(key);
    const formatted = formatQuantityInput(line.quantityText);
    if (formatted !== line.quantityText) onChange(lines.map((candidate) => (candidate.key === key ? { ...candidate, quantityText: formatted } : candidate)));
  }

  // ---- drawing -----------------------------------------------------------------------------------------------------
  const searchError = pickError ?? errors.list ?? null;
  const describedBy = [searchError ? ids.searchError : null, atLimit ? ids.limit : null].filter(Boolean).join(" ") || undefined;
  const excessRows = excessRowCount(lines);

  // What changed in a line against the saved version (tracking): 「수정됨 · 저장값 n」 or 「추가됨」.
  function changeCaption(line: DraftLine): string | null {
    if (!tracking) return null;
    const change = lineChange(line);
    if (change === "added") return "추가됨";
    if (change === "edited" && line.savedQuantity !== undefined) return `수정됨 · 저장값 ${formatCount(line.savedQuantity)}`;
    return null;
  }

  // The message of a line: its error, or (with a valid quantity) the caption that the quantity is over the reference number.
  function quantityMessage(line: DraftLine, width: string) {
    const error = errors.rows[line.key];
    const excess = error ? 0 : referenceExcess(line);
    if (error) return <FieldError id={`${qtyId(line.key)}-error`}>{error}</FieldError>;
    if (excess > 0) {
      return (
        <p id={noteId(line.key)} className={`${width} text-caption text-warning-text`}>
          {`참고 판매 가능보다 ${formatCount(excess)}개 많음 · 확정 때 다시 확인`}
        </p>
      );
    }
    return null;
  }

  function quantityInput(line: DraftLine, index: number) {
    const error = errors.rows[line.key];
    const excess = error ? 0 : referenceExcess(line);
    return (
      <div data-shake className="relative flex w-44 shrink-0 items-center max-md:w-33">
        <Input
          id={qtyId(line.key)}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label={`${index + 1}행 ${line.sku} 수량`}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${qtyId(line.key)}-error` : excess > 0 ? noteId(line.key) : undefined}
          readOnly={locked}
          value={line.quantityText}
          onChange={(event) => changeQuantity(line.key, event.target.value)}
          onBlur={() => leaveQuantity(line.key)}
          className="num pr-8"
        />
        <span aria-hidden="true" className="pointer-events-none absolute right-3 text-caption text-subtle">
          개
        </span>
      </div>
    );
  }

  function deleteButton(line: DraftLine, index: number) {
    return (
      <Button
        variant="ghost"
        size="icon"
        aria-label={`${index + 1}행 ${line.sku} 삭제`}
        disabled={locked}
        onClick={() => deleteLine(line.key)}
      >
        <Icon icon={Trash2} />
      </Button>
    );
  }

  function restoreButton(line: DraftLine) {
    return (
      <Button id={restoreId(line.key)} variant="ghost" size="sm" aria-label={`${line.sku} 되살리기`} disabled={locked || atLimit} onClick={() => restoreLine(line.key)}>
        되살리기
      </Button>
    );
  }

  const removedNote = (line: DraftLine) => `삭제됨 · 저장값 ${formatCount(line.savedQuantity ?? 0)}`;

  return (
    <section aria-labelledby={ids.head} data-slot="lines-editor" className="flex min-w-0 flex-col gap-4">
      {/* ERP-S06 below 768px: the count lives in the fixed bottom bar (the sheet), so this head is for screen readers only. */}
      <div className={cn("flex items-baseline justify-between gap-4", head === "bar" && "max-md:sr-only")}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h2 id={ids.head} className="text-body-strong text-strong">
            {`품목 ${shown.length} / ${maxOrderLines}`}
          </h2>
          {narrow && head === "own" && <ReferenceHelp side="top" />}
          {tracking && removed.length > 0 && <span className="text-caption text-warning-text">{`· 삭제 ${removed.length}`}</span>}
          {narrow && head === "own" && excessRows > 0 && (
            <span className="text-caption text-warning-text">{`· 판매 가능 초과 ${excessRows}행`}</span>
          )}
        </div>
        <p className="text-caption text-muted max-md:hidden">최대 20개 · 서로 다른 SKU</p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={ids.search} className="text-label text-muted">
          SKU 검색
        </label>
        <div className="flex items-center gap-2 max-md:flex-col max-md:items-stretch">
          <div className="w-90 max-md:w-auto">
            <SkuCombobox
              id={ids.search}
              text={text}
              onTextChange={changeText}
              picked={picked !== null}
              onPick={pick}
              list={search.list}
              onOpenChange={setListOpen}
              showAvailable
              readOnly={locked}
              disabled={atLimit}
              quietFocus={quiet}
              invalid={Boolean(searchError)}
              describedBy={describedBy}
              placeholder="SKU 앞부분"
              disabledIds={taken}
            />
          </div>
          <Button ref={addButton} disabled={locked || atLimit} onClick={addLine} className="max-md:w-full">
            <Icon icon={Plus} />
            품목 추가
          </Button>
          {atLimit && (
            <p id={ids.limit} className="text-caption text-muted">
              {lineMessages.limit}
            </p>
          )}
        </div>
        {searchError && <FieldError id={ids.searchError}>{searchError}</FieldError>}
        {!shared && <ValidationLive announcement={validation.announcement} />}
      </div>

      {shown.length === 0 && removed.length === 0 ? (
        <ListEmpty title="아직 품목이 없습니다" description="위 「SKU 검색」에서 상품을 고르고 [품목 추가]를 누르세요." />
      ) : narrow ? (
        <ul
          aria-label="품목 목록"
          className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0"
        >
          {shown.map((line, index) => {
            const caption = changeCaption(line);
            return (
              <li key={line.key} data-line-key={line.key} className={cn("flex flex-col gap-2 px-3 py-3", tinted?.has(line.key) && "bg-danger-bg")}>
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-mono text-mono text-strong">{line.sku}</span>
                  <span className="min-w-0 truncate text-caption text-muted" title={line.name}>
                    {line.name}
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="flex min-h-11 flex-1 items-center gap-1 text-caption text-muted">
                    판매 가능(참고)
                    {line.available !== undefined && <Quantity value={line.available} size="key" tone="default" />}
                  </span>
                  {quantityInput(line, index)}
                  {deleteButton(line, index)}
                </div>
                {caption && <p className="text-right text-caption text-warning-text">{caption}</p>}
                {quantityMessage(line, "text-right")}
              </li>
            );
          })}
          {removed.map((line) => (
            <li key={line.key} data-line-key={line.key} data-removed="" className="flex flex-col gap-2 px-3 py-3">
              <div className="flex min-w-0 items-baseline gap-2 text-subtle line-through">
                <span className="shrink-0 font-mono text-mono">{line.sku}</span>
                <span className="min-w-0 truncate text-caption" title={line.name}>
                  {line.name}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption text-warning-text">{removedNote(line)}</span>
                {restoreButton(line)}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Table label="품목 목록" className="max-w-items">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-14">#</TableHead>
              <TableHead className="w-48">SKU</TableHead>
              <TableHead className={tracking ? "min-w-36" : undefined}>상품</TableHead>
              <TableHead className="num w-48 border-l border-hairline">
                <span className="inline-flex items-center gap-1">
                  판매 가능 (참고)
                  <ReferenceHelp />
                </span>
              </TableHead>
              <TableHead className={cn("num", tracking ? "w-56 xl:w-80" : "w-56")}>주문 수량</TableHead>
              <TableHead className="w-14">
                <span className="sr-only">삭제</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((line, index) => {
              const caption = changeCaption(line);
              return (
                <TableRow key={line.key} data-line-key={line.key} className={tinted?.has(line.key) ? "bg-danger-bg" : undefined}>
                  <TableCell className="num text-muted">{index + 1}</TableCell>
                  <TableCell className="font-mono text-mono text-default">{line.sku}</TableCell>
                  <TableCell className="max-w-0 truncate text-default" title={line.name}>
                    {line.name}
                  </TableCell>
                  <TableCell className="num border-l border-hairline">
                    {line.available !== undefined && <Quantity value={line.available} size="key" tone="default" />}
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <div className="ml-auto flex flex-col gap-1">
                      {/* The change caption is left of the input from 1280px and under it below, where the column is narrower. */}
                      <div className="flex flex-col items-end gap-1 xl:flex-row-reverse xl:items-center xl:justify-start xl:gap-3">
                        {quantityInput(line, index)}
                        {caption && <span className="text-caption whitespace-nowrap text-warning-text">{caption}</span>}
                      </div>
                      <div className={tracking ? "ml-auto" : "ml-auto w-44"}>{quantityMessage(line, tracking ? "whitespace-nowrap" : "")}</div>
                    </div>
                  </TableCell>
                  <TableCell className="px-1">{deleteButton(line, index)}</TableCell>
                </TableRow>
              );
            })}
            {removed.map((line) => (
              <TableRow key={line.key} data-line-key={line.key} data-removed="">
                <TableCell />
                <TableCell className="font-mono text-mono text-subtle line-through">{line.sku}</TableCell>
                <TableCell className="max-w-0 truncate text-subtle line-through" title={line.name}>
                  {line.name}
                </TableCell>
                <TableCell className="border-l border-hairline" />
                <TableCell className="text-right text-caption text-warning-text">{removedNote(line)}</TableCell>
                <TableCell className="px-1">{restoreButton(line)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
