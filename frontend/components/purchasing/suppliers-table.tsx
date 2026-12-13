"use client";

import type { MouseEvent } from "react";
import { ChevronRight } from "lucide-react";
import { tableAboveFooter } from "@/components/data/pagination";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { SupplierRow } from "@/lib/erp";
import { isEmptyText } from "@/lib/purchasing";

// ERP-S11 공급처 목록 (DESIGN DataTable, SB-ERP-S11-1440, -390). 768px부터 이름(링크) / 담당자 / 연락처 메모 / 사용 여부 / [수정]이다.
// 이름 링크와 [수정]은 같은 수정 대화상자를 연다(공급처 상세 화면이 없다). 이름과 메모가 길면 말줄임이고 title에 전체가 있다. 비면 「-」(text-muted).
// 768px 미만은 행 두 줄이다: 이름 아래 「담당자 · 연락처 메모」(없으면 「메모 없음」), 오른쪽에 사용 여부 배지, 끝에 chevron.
// 링크가 행의 유일한 누름 대상이고 768px 미만에서는 누름 영역이 행 전체다. 링크는 평범한 클릭이면 대화상자를 열고(새 탭이나 보조키는 목록
// 주소를 그대로 연다), 닫으면 포커스는 이 링크나 [수정]으로 돌아간다.

type SuppliersTableProps = {
  rows: readonly SupplierRow[];
  href: string;
  // 읽기 전용(영업 담당)은 없다: 이름은 링크가 아닌 글자이고 [수정] 열과 chevron이 없다.
  onOpen?: (supplier: SupplierRow) => void;
};

function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function SuppliersTable({ rows, href, onOpen }: SuppliersTableProps) {
  return (
    <Table label="공급처 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="md:w-64">
            <span className="max-md:hidden">이름</span>
            <span className="md:hidden">이름 · 담당자</span>
          </TableHead>
          <TableHead className="w-40 max-md:hidden">담당자</TableHead>
          <TableHead className="max-md:hidden">연락처 메모</TableHead>
          <TableHead className="md:w-32 max-md:w-px">사용 여부</TableHead>
          {onOpen && (
            <TableHead className="w-20 max-md:hidden">
              <span className="sr-only">수정</span>
            </TableHead>
          )}
          {onOpen && (
            <TableHead className="w-11 px-1 md:hidden">
              <span className="sr-only">열기</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((supplier) => (
          <SupplierRowView key={supplier.id} supplier={supplier} href={href} onOpen={onOpen} />
        ))}
      </TableBody>
    </Table>
  );
}

function Dash() {
  return (
    <span className="text-muted">
      <span aria-hidden="true">-</span>
      <span className="sr-only">없음</span>
    </span>
  );
}

function SupplierRowView({ supplier, href, onOpen }: { supplier: SupplierRow; href: string; onOpen?: (supplier: SupplierRow) => void }) {
  const narrowLine = [supplier.contactName.trim(), supplier.contactMemo.trim() || "메모 없음"].filter(Boolean).join(" · ");
  return (
    <TableRow data-supplier-name={supplier.name} className="max-md:relative">
      <TableCell className="max-w-0 truncate max-md:w-full max-md:overflow-hidden max-md:py-2 md:w-64">
        {onOpen ? (
          <a
            href={href}
            data-supplier-link={supplier.id}
            title={supplier.name}
            onClick={(event) => {
              if (!isPlainPress(event)) return;
              event.preventDefault();
              onOpen(supplier);
            }}
            className="inline-block max-w-full truncate rounded-xs align-bottom text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring max-md:after:absolute max-md:after:inset-0"
          >
            {supplier.name}
          </a>
        ) : (
          <span title={supplier.name} className="inline-block max-w-full truncate align-bottom text-strong">
            {supplier.name}
          </span>
        )}
        <span className="block min-w-0 truncate text-caption leading-4 text-muted md:hidden" title={narrowLine}>
          {narrowLine}
        </span>
      </TableCell>
      <TableCell className="w-40 max-w-0 truncate text-default max-md:hidden" title={supplier.contactName || undefined}>
        {isEmptyText(supplier.contactName) ? <Dash /> : supplier.contactName}
      </TableCell>
      <TableCell className="max-w-0 truncate text-default max-md:hidden" title={supplier.contactMemo || undefined}>
        {isEmptyText(supplier.contactMemo) ? <Dash /> : supplier.contactMemo}
      </TableCell>
      <TableCell className="md:w-32 max-md:w-px max-md:py-2">
        <StatusBadge status={supplier.isActive ? "ACTIVE" : "INACTIVE"} />
      </TableCell>
      {onOpen && (
        <TableCell className="w-20 text-right max-md:hidden">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`${supplier.name} 수정`}
            data-supplier-edit={supplier.id}
            onClick={() => onOpen(supplier)}
          >
            수정
          </Button>
        </TableCell>
      )}
      {onOpen && (
        <TableCell className="w-11 px-1 text-subtle md:hidden">
          <Icon icon={ChevronRight} />
        </TableCell>
      )}
    </TableRow>
  );
}
