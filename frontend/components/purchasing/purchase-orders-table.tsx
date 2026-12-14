"use client";

import { ChevronRight } from "lucide-react";
import { tableAboveFooter } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PurchaseOrderSummary } from "@/lib/erp";
import { formatWon } from "@/lib/money";
import { purchaseOrderBadgeStatus, purchaseOrderDetailHref, receivingProgress, receivingProgressShort } from "@/lib/purchasing";

// ERP-S15 발주 목록 표 (DESIGN DataTable, SB-ERP-S15-1440, -390). 768px부터 발주 번호(링크, mono) / 상태 / 공급처 / 합계 / 입고 진행 / 최종 변경이다.
// 입고 진행은 「n/m 품목 입고」 글자뿐이고(막대나 색 없음) 입고 대상이 아닌 상태(초안, 취소됨)는 「-」(text-muted)다. 숫자는 서버 값이다.
// 768px 미만은 행 두 줄이다: 첫 줄은 번호의 뒤 6자리(링크, 앞 부분은 스크린 리더가 읽는다)와 공급처, 둘째 줄은 「합계 · 입고 n/m」이고
// 오른쪽에 상태 배지와 최종 변경, 끝에 chevron이다. 링크가 행의 유일한 누름 대상이고 768px 미만에서는 누름 영역이 행 전체다.

type Props = { rows: readonly PurchaseOrderSummary[]; orgId: string };

export function PurchaseOrdersTable({ rows, orgId }: Props) {
  return (
    <Table label="발주 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="md:w-50">
            <span className="max-md:hidden">발주 번호</span>
            <span className="md:hidden">발주 · 공급처</span>
          </TableHead>
          <TableHead className="md:w-36 max-md:w-px">
            <span className="max-md:hidden">상태</span>
            <span className="md:hidden">상태 · 최종 변경</span>
          </TableHead>
          <TableHead className="max-md:hidden">공급처</TableHead>
          <TableHead className="num w-40 max-md:hidden">합계</TableHead>
          <TableHead className="w-44 max-md:hidden">입고 진행</TableHead>
          <TableHead className="w-px max-md:hidden">최종 변경</TableHead>
          <TableHead className="w-11 px-1 md:hidden">
            <span className="sr-only">상세</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <PurchaseOrderRow key={row.id} row={row} orgId={orgId} />
        ))}
      </TableBody>
    </Table>
  );
}

// 번호는 768px부터 전부, 그 아래는 뒤 6자리만 보이고 앞은 스크린 리더가 읽는다. 링크의 aria-label은 어느 폭에서나 전체 번호다.
function NumberText({ poNo }: { poNo: string }) {
  const split = Math.max(poNo.length - 6, 0);
  return (
    <>
      <span className="max-md:hidden">{poNo}</span>
      <span className="md:hidden">
        <span className="sr-only">{poNo.slice(0, split)}</span>
        {poNo.slice(split)}
      </span>
    </>
  );
}

function PurchaseOrderRow({ row, orgId }: { row: PurchaseOrderSummary; orgId: string }) {
  const progress = receivingProgress(row);
  return (
    <TableRow data-po-no={row.poNo} className="max-md:relative">
      <TableCell className="md:w-50 max-md:w-full max-md:max-w-0 max-md:overflow-hidden max-md:py-2">
        <span className="flex min-w-0 items-baseline gap-2">
          <a
            href={purchaseOrderDetailHref(orgId, row.id)}
            data-po-link={row.poNo}
            aria-label={row.poNo}
            className="inline-block shrink-0 rounded-xs font-mono text-mono-sm whitespace-nowrap text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring max-md:after:absolute max-md:after:inset-0"
          >
            <NumberText poNo={row.poNo} />
          </a>
          <span className="min-w-0 truncate text-caption leading-4 text-muted md:hidden" title={row.supplier.name}>
            {row.supplier.name}
          </span>
        </span>
        <span className="block min-w-0 truncate text-caption leading-4 text-muted md:hidden">
          <span className="num">{formatWon(row.totalAmount)}</span>
          {` · ${receivingProgressShort(row)}`}
        </span>
      </TableCell>
      <TableCell className="md:w-36 max-md:w-px max-md:py-2">
        <StatusBadge status={purchaseOrderBadgeStatus(row.status)} />
        <KoreaTime value={row.updatedAt} style="list" className="block pt-1 text-caption leading-4 text-muted md:hidden" />
      </TableCell>
      <TableCell className="max-w-0 min-w-24 truncate text-default max-md:hidden" title={row.supplier.name}>
        {row.supplier.name}
      </TableCell>
      <TableCell className="num w-40 text-default max-md:hidden">{formatWon(row.totalAmount)}</TableCell>
      <TableCell className="w-44 text-default max-md:hidden">
        {progress ?? (
          <span className="text-muted">
            <span aria-hidden="true">-</span>
            <span className="sr-only">입고 대상 아님</span>
          </span>
        )}
      </TableCell>
      <TableCell className="w-px text-muted max-md:hidden">
        <KoreaTime value={row.updatedAt} style="list" />
      </TableCell>
      <TableCell className="w-11 px-1 text-subtle md:hidden">
        <Icon icon={ChevronRight} />
      </TableCell>
    </TableRow>
  );
}
