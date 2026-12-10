"use client";

import type { MouseEvent } from "react";
import { ChevronRight } from "lucide-react";
import { tableAboveFooter } from "@/components/data/pagination";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ProductRow } from "@/lib/erp";
import { registrationDate } from "@/lib/products";

// ERP-S10 상품 목록 (DESIGN DataTable, SB-ERP-S10-1440, -390). 768px부터 상품명(링크) / SKU(mono) / 상태 / 등록일 / [수정]이다.
// 상품명 링크와 [수정]은 같은 수정 대화상자를 연다(상품 상세 화면이 없다). 이름이 길면 말줄임이고 title에 전체가 있다.
// 768px 미만은 행 두 줄이다: 상품명 아래 「SKU · 등록 MM-DD」, 오른쪽에 상태 배지, 끝에 chevron(열기 열의 머리는 스크린 리더용).
// 링크가 행의 유일한 누름 대상이고 768px 미만에서는 누름 영역이 행 전체다.
// 링크는 평범한 클릭이면 대화상자를 열고(새 탭이나 보조키는 목록 주소를 그대로 연다), 닫으면 포커스는 이 링크나 [수정]으로 돌아간다.

type ProductsTableProps = {
  rows: readonly ProductRow[];
  href: string;
  onOpen: (product: ProductRow) => void;
};

function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function ProductsTable({ rows, href, onOpen }: ProductsTableProps) {
  return (
    <Table label="상품 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>
            <span className="max-md:hidden">상품명</span>
            <span className="md:hidden">상품 · SKU</span>
          </TableHead>
          <TableHead className="w-px max-md:hidden">SKU</TableHead>
          <TableHead className="md:w-32 max-md:w-px">상태</TableHead>
          <TableHead className="w-px max-md:hidden">등록일</TableHead>
          <TableHead className="w-20 max-md:hidden">
            <span className="sr-only">수정</span>
          </TableHead>
          <TableHead className="w-11 px-1 md:hidden">
            <span className="sr-only">열기</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((product) => (
          <ProductRowView key={product.id} product={product} href={href} onOpen={onOpen} />
        ))}
      </TableBody>
    </Table>
  );
}

function ProductRowView({ product, href, onOpen }: { product: ProductRow; href: string; onOpen: (product: ProductRow) => void }) {
  const wide = registrationDate(product.createdAt);
  const short = registrationDate(product.createdAt, true);
  return (
    <TableRow data-product-sku={product.sku} className="max-md:relative">
      <TableCell className="max-w-0 truncate max-md:w-full max-md:overflow-hidden max-md:py-2">
        <a
          href={href}
          data-product-link={product.id}
          title={product.name}
          onClick={(event) => {
            if (!isPlainPress(event)) return;
            event.preventDefault();
            onOpen(product);
          }}
          className="inline-block max-w-full truncate rounded-xs align-bottom text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring max-md:after:absolute max-md:after:inset-0"
        >
          {product.name}
        </a>
        <span className="flex min-w-0 text-caption leading-4 text-muted md:hidden">
          <span className="font-mono text-mono-sm">{product.sku}</span>
          {short && <span className="shrink-0 whitespace-pre">{` · 등록 ${short}`}</span>}
        </span>
      </TableCell>
      <TableCell className="w-px font-mono text-mono-sm text-default max-md:hidden">{product.sku}</TableCell>
      <TableCell className="md:w-32 max-md:w-px max-md:py-2">
        <StatusBadge status={product.isActive ? "ACTIVE" : "INACTIVE"} />
      </TableCell>
      <TableCell className="w-px text-muted max-md:hidden">{wide}</TableCell>
      <TableCell className="w-20 text-right max-md:hidden">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`${product.name} 수정`}
          data-product-edit={product.id}
          onClick={() => onOpen(product)}
        >
          수정
        </Button>
      </TableCell>
      <TableCell className="w-11 px-1 text-subtle md:hidden">
        <Icon icon={ChevronRight} />
      </TableCell>
    </TableRow>
  );
}
