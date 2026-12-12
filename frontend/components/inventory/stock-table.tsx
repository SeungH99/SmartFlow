"use client";

import { Clock, Info, TriangleAlert } from "lucide-react";
import { PendingValue } from "@/components/data/pending-value";
import { Quantity } from "@/components/data/quantity";
import { tableAboveFooter } from "@/components/data/pagination";
import type { RowMarks } from "@/components/data/row-mark";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { StockBalance } from "@/lib/erp";
import { lowStockCaption } from "@/lib/inventory";
import { cn } from "@/lib/utils";

// ERP-S03 table (DESIGN DataTable, SB S03 sheets). Columns: 상품 · SKU (one column, name over SKU), 판매 가능, 실재고, 예약, 이력.
// 판매 가능 is the number of the page: 16/500 strong, the server's `available` as it is (never worked out here).
// The product column and 판매 가능 are pinned at the left, so the quantity stays beside its name when the rest scrolls
// (768-1279px, Decisions 47). Below 768px nothing is pinned sideways (SB S03 390: "가로 스크롤 없음"): 실재고 and 예약 are left
// out and read in the panel summary, 이력 is an icon button with its column head shown, and the three columns (product,
// 판매 가능, 이력) fit without a scroll. Issue #86: at 320px the pinned 161 + 124px columns left the 이력 column (52px) under
// them in a 286px scroll area (WCAG 1.4.10), so the button could not be pressed.
// The product column is 160px from 375px, 144px from 360px and 108px under 360px, so the three columns (the other two are about
// 124 and 52px) fit the scroll area at every width: 286px at 320px, 326px at 360px. The name is cut sooner, the SKU line still fits.
// 2.0 기능 3 (SB-ERP-S03-1440-lowstock 4번, Decisions 183): a row the server found below its safety stock carries the caption 「안전재고 n 미만」
// under the 판매 가능 number: warning text colour + a triangle (aria-hidden) + the words, so the colour is never the only cue. It is 13px 400, smaller
// than the number (16px 500), so 판매 가능 stays the most prominent value. It is not a badge: the badge values stay 판매 가능 and 판매 불가.
// `is_low_stock` is the server's; nothing here compares the numbers. A row whose receipt result is not known has no caption (its numbers are not confirmed).
// A row whose receipt result is not known shows the last confirmed 판매 가능 and 실재고 as PendingValue (data-row-state).

export const sellableHelp = "실재고에서 확정 주문이 예약한 수량을 뺀 값입니다. 새 주문에 쓸 수 있는 수량입니다.";

// A cell pinned at the left keeps its own face, so the cells scrolling under it do not show through, and takes the face
// of the row for hover and selection. The tint of a changed row is drawn here too (the row's own tint is behind it).
// Below 768px the cells are not pinned sideways (`max-md:static`); the head keeps its vertical pin (top-0 of TableHead) and drops
// only the left offset (`max-md:left-auto`).
const pinned = [
  "sticky max-md:static bg-surface-1 group-hover/row:bg-surface-2 group-aria-selected/row:bg-surface-3",
  "group-hover/row:bg-none group-aria-selected/row:bg-none",
];
const pinnedHead = "sticky z-nav bg-surface-2";
// At 390px the product column is 160px (the name is cut with an ellipsis, as in the sheet) so 판매 가능 and 이력 fit without a scroll.
// Narrower: 144px from 360px and 108px under 360px (the widths are fixed: an auto-layout cell does not shrink below its own text,
// so a min/max range does not work). The ranges must not leave a gap or overlap: Tailwind's `max-[Npx]` is "narrower than N" and
// `min-[Npx]` is "N or wider" (checked in the generated CSS), so 375 and 360 each belong to exactly one range. Tailwind writes
// `max-[Npx]` before `max-md`, so with both on the same element `max-md` would win.
const productWidthSmall = [
  "max-md:min-[375px]:w-40 max-md:min-[375px]:min-w-40 max-md:min-[375px]:max-w-40",
  "max-[375px]:min-[360px]:w-36 max-[375px]:min-[360px]:min-w-36 max-[375px]:min-[360px]:max-w-36",
  "max-[360px]:w-27 max-[360px]:min-w-27 max-[360px]:max-w-27",
];

type StockTableProps = {
  rows: readonly StockBalance[];
  selectedId: string | null;
  // The product whose receipt result is unknown, and which of the two states it is in.
  pending: { productId: string; state: "checking" | "unconfirmed" } | null;
  marks: RowMarks;
  onOpenHistory: (row: StockBalance) => void;
};

export function StockTable({ rows, selectedId, pending, marks, onOpenHistory }: StockTableProps) {
  return (
    <Table label="재고 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={cn(pinnedHead, "left-0 max-md:left-auto min-w-50 max-w-50 xl:max-w-90", productWidthSmall)}>
            <span className="max-md:hidden">상품 · SKU</span>
            <span className="md:hidden">상품</span>
          </TableHead>
          <TableHead
            className={cn(
              pinnedHead,
              "num border-l border-hairline max-md:w-32 max-xl:left-50 max-md:left-auto",
            )}
          >
            <span className="inline-flex items-center gap-1">
              판매 가능
              <SellableHelp />
            </span>
          </TableHead>
          <TableHead className="num max-md:hidden">실재고</TableHead>
          <TableHead className="num max-md:hidden">예약</TableHead>
          <TableHead className="w-px max-md:w-14 max-md:text-center max-md:px-1">
            <span className="sr-only max-md:not-sr-only">이력</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const id = row.product.id;
          const unknown = pending?.productId === id ? pending.state : null;
          const mark = marks.rowProps(id);
          const markClass = mark.className;
          return (
            <TableRow
              key={id}
              aria-selected={selectedId === id ? true : undefined}
              data-row-state={unknown ? "unconfirmed" : undefined}
              data-product-id={id}
              {...mark}
              className={cn("group/row", markClass)}
            >
              <TableCell
                className={cn(pinned, "left-0 min-w-50 max-w-50 xl:max-w-90", productWidthSmall, markClass)}
              >
                <span className="block truncate text-body text-default" title={row.product.name}>
                  {row.product.name}
                </span>
                <span className="block font-mono text-mono-sm leading-4 text-subtle">{row.product.sku}</span>
              </TableCell>
              <TableCell className={cn(pinned, "num border-l border-hairline max-md:w-32 max-xl:left-50 max-md:left-auto", markClass)}>
                {unknown ? (
                  <PendingValue lastConfirmed={row.available} state={unknown} placement="cell" />
                ) : (
                  <div className="flex flex-col items-end">
                    {row.available === 0 ? (
                      <span className="inline-flex items-center gap-2">
                        <StatusBadge status="OUT_OF_STOCK" />
                        <Quantity value={0} size="key" tone="warning" />
                      </span>
                    ) : (
                      <Quantity value={row.available} size="key" tone="strong" />
                    )}
                    {row.isLowStock && (
                      <span data-slot="low-stock-caption" className="flex items-start justify-end gap-1 text-right text-caption whitespace-normal text-warning-text">
                        <Icon icon={TriangleAlert} className="mt-px" />
                        <span>{lowStockCaption(row.safetyStock)}</span>
                      </span>
                    )}
                  </div>
                )}
              </TableCell>
              <TableCell className="num max-md:hidden">
                {unknown ? (
                  <PendingValue lastConfirmed={row.onHand} state={unknown} placement="cell" />
                ) : (
                  <Quantity value={row.onHand} tone="muted" />
                )}
              </TableCell>
              <TableCell className="num max-md:hidden">
                <Quantity value={row.reserved} tone="muted" />
              </TableCell>
              <TableCell className="w-px max-md:px-1">
                <Button
                  variant="ghost"
                  size="sm"
                  data-history-button={id}
                  aria-label={`${row.product.sku} 변경 이력`}
                  aria-expanded={selectedId === id}
                  onClick={() => onOpenHistory(row)}
                  className="relative max-md:w-11 max-md:px-0 max-md:no-underline max-md:hover:bg-surface-2"
                >
                  <Icon icon={Clock} />
                  <span className="max-md:sr-only">이력</span>
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// The head help (Decisions 122): a Popover that opens on press and closes with Esc.
function SellableHelp() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="판매 가능 뜻"
          className="relative -my-1 -mr-2 ml-0 size-6 min-h-6 w-6 text-subtle after:absolute after:-inset-2 hover:text-strong aria-expanded:bg-surface-3 aria-expanded:text-strong max-md:min-h-6 max-md:w-6 pointer-coarse:min-h-6 pointer-coarse:w-6"
        >
          <Icon icon={Info} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3 text-body font-normal whitespace-normal text-default">
        {sellableHelp}
      </PopoverContent>
    </Popover>
  );
}
