"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/format";

// DESIGN DataTable / Pagination (Decisions 143, keyset pagination): under the table, "총 1,284개" and the two buttons 이전
// and 다음. There are no page numbers and no range text, and the shape is the same at 390px (44px buttons). 50 rows a page
// and no row-count choice.
//
// The pager is controlled by the address: the screen gives the cursors the server sent with the rows (`previousCursor`
// and `nextCursor`, null at that end) and `onCursorChange` writes the one that was pressed (replaceListUrl). A cursor
// is opaque and goes back exactly as it came. Keep the pager mounted while the list is busy and outside BusyRegion, so
// the pressed button keeps its focus when the skeleton comes. 이전 and 다음 at the ends use aria-disabled, not disabled, for
// the same reason: a disabled button that had the focus drops it. A click on a disabled end does nothing.
//
// Use className={tableAboveFooter} on the Table above, so the table and the footer share one frame.
export const tableAboveFooter = "rounded-b-none border-b-0";

// The pager button: a pill with no face (DESIGN).
const pagerButton = [
  "min-w-9 pointer-coarse:min-w-11 max-md:min-w-11 px-2 font-normal text-muted no-underline decoration-transparent",
  "hover:bg-surface-2 hover:text-strong hover:decoration-transparent",
  "aria-disabled:cursor-not-allowed aria-disabled:text-disabled aria-disabled:hover:bg-transparent aria-disabled:hover:text-disabled",
];

type PaginationProps = Omit<ComponentProps<"div">, "children"> & {
  // The number of rows the server counted for the organization and the filters, in all.
  count: number;
  // The cursors of the page on screen (the response's previous_cursor and next_cursor).
  previousCursor: string | null;
  nextCursor: string | null;
  // The counting word after the total: "개" for SKUs, "건" for orders.
  unit: string;
  // The word before the number. "총" by default; the stock list says "부족" while the [부족] toggle is on (SB-ERP-S03-1440-lowstock).
  totalLabel?: string;
  onCursorChange: (cursor: string) => void;
};

export function Pagination({ count, previousCursor, nextCursor, unit, totalLabel = "총", onCursorChange, className, ...props }: PaginationProps) {
  // A list with no rows has no pager (the empty state speaks).
  if (count <= 0) return null;
  const atStart = previousCursor === null;
  const atEnd = nextCursor === null;
  const go = (cursor: string | null) => {
    if (cursor === null) return;
    onCursorChange(cursor);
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
      <span className="tabular-nums">{`${totalLabel} ${formatCount(count)}${unit}`}</span>
      <nav aria-label="페이지" className="flex items-center gap-1 max-md:gap-2">
        <Button
          variant="ghost"
          size="sm"
          aria-label="이전 페이지"
          aria-disabled={atStart || undefined}
          onClick={() => go(previousCursor)}
          className={cn(pagerButton)}
        >
          이전
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label="다음 페이지"
          aria-disabled={atEnd || undefined}
          onClick={() => go(nextCursor)}
          className={cn(pagerButton)}
        >
          다음
        </Button>
      </nav>
    </div>
  );
}
