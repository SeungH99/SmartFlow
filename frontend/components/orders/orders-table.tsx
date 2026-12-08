"use client";

import type { MouseEvent, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { Quantity } from "@/components/data/quantity";
import type { RowMarks } from "@/components/data/row-mark";
import { tableAboveFooter } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCount } from "@/lib/format";
import type { OrderSummary } from "@/lib/erp";
import { itemSummary, orderDetailHref } from "@/lib/orders";
import { cn } from "@/lib/utils";

// ERP-S05 table (DESIGN DataTable, SB S05 sheets). From 768px: 주문 번호 (link, mono, 200px) / 상태 (160px) / 품목 (the rest,
// the first line's name and 「외 n」, cut with an ellipsis and the whole text in title) / 총 수량 (num, 96px) / 최종 변경.
// Below 768px the same row is two lines in three columns: 주문 번호 over 「품목 요약 · 수량」, 상태 over 최종 변경, and a
// chevron column (head 「상세」 for screen readers). The text that has a second place at 390px is drawn twice and CSS shows
// one of them (display: none leaves the other out of the reading order too).
// Until the detail page exists (availableRoutes.orderDetail) the number is plain text: visible and selectable, no link, no chevron.
// The link is the only target of a row. Below 768px its press area is the whole row (open-items 56). The chevron is decoration.
// A selection column (ERP-S05 batch ship) can be put in front by the screen: `selectionHead` and `selectionCell` give the
// head and the cell, and a row gets a cell only when the screen gives one. Nothing is drawn without them.

type OrdersTableProps = {
  rows: readonly OrderSummary[];
  orgId: string;
  // Called for a plain press of a row link (not a new tab or window): the screen remembers the order for the way back.
  onOpenOrder?: (order: OrderSummary) => void;
  selectionHead?: ReactNode;
  selectionCell?: (order: OrderSummary) => ReactNode;
  // The rows the person's own write just made (a saved draft): they get the row mark once (G23).
  marks?: RowMarks;
};

export function OrdersTable({ rows, orgId, onOpenOrder, selectionHead, selectionCell, marks }: OrdersTableProps) {
  const selectable = selectionHead !== undefined && selectionCell !== undefined;
  return (
    <Table label="주문 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {selectable && <TableHead className="w-11 px-1 max-md:hidden">{selectionHead}</TableHead>}
          <TableHead className="md:w-50">
            <span className="max-md:hidden">주문 번호</span>
            <span className="md:hidden">주문 · 품목</span>
          </TableHead>
          <TableHead className="md:w-40 max-md:w-px">
            <span className="max-md:hidden">상태</span>
            <span className="md:hidden">상태 · 최종 변경</span>
          </TableHead>
          <TableHead className="max-md:hidden">품목</TableHead>
          <TableHead className="num w-24 max-md:hidden">총 수량</TableHead>
          <TableHead className="w-px max-md:hidden">최종 변경</TableHead>
          <TableHead className="w-11 px-1 md:hidden">
            <span className="sr-only">상세</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((order) => (
          <OrderRow
            key={order.id}
            order={order}
            orgId={orgId}
            onOpenOrder={onOpenOrder}
            selection={selectable ? selectionCell(order) : undefined}
            mark={marks?.rowProps(order.id)}
          />
        ))}
      </TableBody>
    </Table>
  );
}

// A plain press: the primary button with no modifier. Anything else opens elsewhere and the person does not come back here.
function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

type OrderRowProps = {
  order: OrderSummary;
  orgId: string;
  onOpenOrder?: (order: OrderSummary) => void;
  // The selection cell (first column). Without a value the row has no such cell.
  selection?: ReactNode;
  // The row mark of a write the server just confirmed (className and data attribute from useRowMarks).
  mark?: { className?: string; "data-row-mark"?: "" };
};

export function OrderRow({ order, orgId, onOpenOrder, selection, mark }: OrderRowProps) {
  const summary = itemSummary(order.firstProductName, order.lineCount);
  const linked = availableRoutes.orderDetail;
  return (
    <TableRow data-order-no={order.orderNo} data-row-mark={mark?.["data-row-mark"]} className={cn("group/row max-md:relative", mark?.className)}>
      {selection !== undefined && <TableCell className="w-11 px-1 max-md:hidden">{selection}</TableCell>}
      <TableCell className="md:w-50 max-md:w-full max-md:max-w-0 max-md:overflow-hidden max-md:py-2">
        {linked ? (
          <a
            href={orderDetailHref(orgId, order.id)}
            data-order-link={order.orderNo}
            onClick={(event) => {
              if (isPlainPress(event)) onOpenOrder?.(order);
            }}
            className="inline-block rounded-xs font-mono text-mono-sm whitespace-nowrap text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring max-md:after:absolute max-md:after:inset-0"
          >
            {order.orderNo}
          </a>
        ) : (
          <span data-order-text={order.orderNo} className="inline-block font-mono text-mono-sm whitespace-nowrap text-default">
            {order.orderNo}
          </span>
        )}
        <span className="flex min-w-0 text-caption leading-4 text-muted md:hidden">
          <span className="truncate" title={summary}>{summary}</span>
          <span className="shrink-0 whitespace-pre">{` · ${formatCount(order.totalQuantity)}개`}</span>
        </span>
      </TableCell>
      <TableCell className="md:w-40 max-md:w-px max-md:py-2">
        <StatusBadge status={order.status} />
        <KoreaTime value={order.updatedAt} style="list" className="block pt-1 text-caption leading-4 text-muted md:hidden" />
      </TableCell>
      <TableCell className="max-w-0 truncate text-default max-md:hidden" title={summary || undefined}>
        {summary}
      </TableCell>
      <TableCell className="num w-24 max-md:hidden">
        <Quantity value={order.totalQuantity} />
      </TableCell>
      <TableCell className="w-px text-muted max-md:hidden">
        <KoreaTime value={order.updatedAt} style="list" />
      </TableCell>
      <TableCell className="w-11 px-1 text-subtle md:hidden">
        {linked && <Icon icon={ChevronRight} />}
      </TableCell>
    </TableRow>
  );
}
