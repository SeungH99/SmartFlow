"use client";

import type { MouseEvent, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { availableRoutes } from "@/components/app-shell/nav-model";
import { Quantity } from "@/components/data/quantity";
import { tableAboveFooter } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCount } from "@/lib/format";
import type { OrderSummary } from "@/lib/erp";
import { itemSummary, orderDetailHref } from "@/lib/orders";

// ERP-S05 table (DESIGN DataTable, SB S05 sheets). From 768px: 주문 번호 (link, mono, 200px) / 상태 (160px) / 거래처 (180px, one line with
// the whole name in title; 「-」 in text-muted with the hidden words 「거래처 없음」 when the order has none, SB-ERP-S05-1440-customer 4·5번) / 품목 (the rest,
// the first line's name and 「외 n」, cut with an ellipsis and the whole text in title) / 총 수량 (num, 96px) / 최종 변경.
// Below 768px the same row is two lines in three columns: 주문 번호 over 「거래처 · 품목 요약 · 수량」 (SB-ERP-S05-390-customer 3번, 「거래처 없음」 when none), 상태 over 최종 변경, and a
// chevron column (head 「상세」 for screen readers). The text that has a second place at 390px is drawn twice and CSS shows
// one of them (display: none leaves the other out of the reading order too).
// Until the detail page exists (availableRoutes.orderDetail) the number is plain text: visible and selectable, no link, no chevron.
// The link is the only target of a row. Below 768px its press area is the whole row (open-items 56). The chevron is decoration.
// 일괄 출고의 선택 열(T6)은 화면이 앞에 둔다: `selectionHead`와 `selectionCell`이 머리와 칸을 주고, 칸은 화면이 줄 때만 그린다.
// 둘이 없으면 아무것도 그리지 않는다. 고른 행(`selectedIds`)은 bg-surface-3이다. 상태는 행의 체크박스가 알리므로 행에는 aria-selected를 달지 않는다. 열은 768px 미만에서 숨긴다.

type OrdersTableProps = {
  rows: readonly OrderSummary[];
  orgId: string;
  // Called for a plain press of a row link (not a new tab or window): the screen remembers the order for the way back.
  onOpenOrder?: (order: OrderSummary) => void;
  selectionHead?: ReactNode;
  selectionCell?: (order: OrderSummary) => ReactNode;
  selectedIds?: ReadonlySet<string>;
};

export function OrdersTable({ rows, orgId, onOpenOrder, selectionHead, selectionCell, selectedIds }: OrdersTableProps) {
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
          <TableHead className="w-45 max-md:hidden">거래처</TableHead>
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
            selected={selectedIds?.has(order.id) ?? false}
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
  // 일괄 출고로 고른 행.
  selected?: boolean;
};

export function OrderRow({ order, orgId, onOpenOrder, selection, selected = false }: OrderRowProps) {
  const summary = itemSummary(order.firstProductName, order.lineCount);
  const linked = availableRoutes.orderDetail;
  const customerName = order.customer?.name ?? null;
  return (
    <TableRow data-order-no={order.orderNo} data-selected={selected || undefined} className="group/row data-selected:bg-surface-3 max-md:relative">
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
          <span className="truncate" title={`${customerName ?? "거래처 없음"} · ${summary}`}>
            {`${customerName ?? "거래처 없음"} · ${summary}`}
          </span>
          <span className="shrink-0 whitespace-pre">{` · ${formatCount(order.totalQuantity)}개`}</span>
        </span>
      </TableCell>
      <TableCell className="md:w-40 max-md:w-px max-md:py-2">
        <StatusBadge status={order.status} />
        <KoreaTime value={order.updatedAt} style="list" className="block pt-1 text-caption leading-4 text-muted md:hidden" />
      </TableCell>
      <TableCell className="w-45 max-w-45 truncate text-default max-md:hidden" title={customerName ?? undefined}>
        {customerName ?? (
          <span className="text-muted">
            <span aria-hidden="true">-</span>
            <span className="sr-only">거래처 없음</span>
          </span>
        )}
      </TableCell>
      {/* 품목 열은 남은 폭을 쓰되 min-w-40(160px) 밑으로는 줄지 않는다. 고정 열 폭의 합이 900px 본문보다 크면 자동 너비 표가 이 열부터 한 글자로
          줄였다(이슈 #82). min-w가 있으면 거래처 열 등 다른 열이 먼저 줄어든다. 1440px에서는 값이 그대로다. */}
      <TableCell className="max-w-0 min-w-40 truncate text-default max-md:hidden" title={summary || undefined}>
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
