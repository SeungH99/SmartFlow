"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCount, formatRange, lastPage } from "@/lib/format";

// DESIGN DataTable / Pagination (SB S03 and S05): under the table, "1–50 / 1,284개", then 이전, page numbers, 다음.
// 50 rows a page and no row-count choice. The current page has aria-current="page". At 768px and wider the numbers are
// shown; below that the numbers go and the middle is "3 / 26" (44px buttons, same range text).
//
// The pager is controlled by the address: `page` comes from the URL and `onPageChange` writes it (replaceListUrl).
// Keep the pager mounted while the list is busy and outside BusyRegion, so the pressed button keeps its focus when
// the skeleton comes. 이전 and 다음 at the ends use aria-disabled, not disabled, for the same reason: a disabled
// button that had the focus drops it. A click on a disabled end or on the current page does nothing.
//
// Use className={tableAboveFooter} on the Table above, so the table and the footer share one frame.
export const tableAboveFooter = "rounded-b-none border-b-0";

// The gap mark of the sheets (U+2026). Built from its code point: source files carry no ellipsis character.
const gapMark = String.fromCharCode(0x2026);

// A page number, or null for a gap.
export type PageItem = number | null;

// Page 1 of 26 shows 1 2 3, a gap, 26. In the middle: 1, a gap, 12 13 14, a gap, 26. At the end: 1, a gap, 24 25 26. Seven pages or fewer show all.
// A gap that would hide exactly one page shows that page. The sheets draw only page 1; the rest is the usual rule.
export function pageItems(current: number, last: number): PageItem[] {
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1);
  const shown = new Set([1, last, current - 1, current, current + 1]);
  if (current <= 3) for (const page of [1, 2, 3]) shown.add(page);
  if (current >= last - 2) for (const page of [last - 2, last - 1, last]) shown.add(page);
  const pages = [...shown].filter((page) => page >= 1 && page <= last).sort((a, b) => a - b);
  const items: PageItem[] = [];
  for (const page of pages) {
    const previous = items[items.length - 1];
    if (typeof previous === "number" && page - previous === 2) items.push(previous + 1);
    else if (typeof previous === "number" && page - previous > 2) items.push(null);
    items.push(page);
  }
  return items;
}

// The pager button: a pill with no face (DESIGN). The current page has bg-surface-3 and text-strong at 500.
const pagerButton = [
  "min-w-9 pointer-coarse:min-w-11 max-md:min-w-11 px-2 font-normal text-muted no-underline decoration-transparent",
  "hover:bg-surface-2 hover:text-strong hover:decoration-transparent",
  "aria-[current=page]:bg-surface-3 aria-[current=page]:font-medium aria-[current=page]:text-strong aria-[current=page]:hover:bg-surface-3",
  "aria-disabled:cursor-not-allowed aria-disabled:text-disabled aria-disabled:hover:bg-transparent aria-disabled:hover:text-disabled",
];

type PaginationProps = Omit<ComponentProps<"div">, "children"> & {
  // The current page (from the address) and the number of rows the server counted in all.
  page: number;
  count: number;
  pageSize: number;
  // The counting word after the total: "개" for SKUs, "건" for orders.
  unit: string;
  onPageChange: (page: number) => void;
};

export function Pagination({ page, count, pageSize, unit, onPageChange, className, ...props }: PaginationProps) {
  // A list with no rows has no pager (the empty state speaks).
  if (count <= 0) return null;
  const last = lastPage(count, pageSize);
  // An address can name a page past the last one. The pager shows the last page as the current one (the screen
  // clamps the address with lastPage). A press still goes to the screen unless it names the address's own page.
  const current = Math.min(Math.max(1, page), last);
  const atStart = current <= 1;
  const atEnd = current >= last;
  const go = (target: number) => {
    if (target < 1 || target > last || target === page) return;
    onPageChange(target);
  };

  return (
    <div
      data-slot="pagination"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-b-md border border-panel bg-surface-1 px-3 py-2 text-caption text-muted",
        className,
      )}
      {...props}
    >
      <span className="tabular-nums">{`${formatRange(page, pageSize, count)}${unit}`}</span>
      <nav aria-label="페이지" className="flex items-center gap-1 max-md:gap-2">
        <Button
          variant="ghost"
          size="sm"
          aria-label="이전 페이지"
          aria-disabled={atStart || undefined}
          onClick={() => go(current - 1)}
          className={cn(pagerButton)}
        >
          이전
        </Button>
        {pageItems(current, last).map((item, index) =>
          item === null ? (
            <span key={`gap-${index}`} aria-hidden="true" className="px-1 text-subtle max-md:hidden">
              {gapMark}
            </span>
          ) : (
            <Button
              key={item}
              variant="ghost"
              size="sm"
              aria-current={item === current ? "page" : undefined}
              onClick={() => go(item)}
              className={cn(pagerButton, "tabular-nums max-md:hidden")}
            >
              {formatCount(item)}
            </Button>
          ),
        )}
        {/* Below 768px the numbers are replaced by the position. */}
        <span aria-current="page" className="px-2 tabular-nums whitespace-nowrap text-default md:hidden">
          {`${formatCount(current)} / ${formatCount(last)}`}
        </span>
        <Button
          variant="ghost"
          size="sm"
          aria-label="다음 페이지"
          aria-disabled={atEnd || undefined}
          onClick={() => go(current + 1)}
          className={cn(pagerButton)}
        >
          다음
        </Button>
      </nav>
    </div>
  );
}
