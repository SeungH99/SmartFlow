"use client";

import type { MouseEvent } from "react";
import { ChevronRight } from "lucide-react";
import { tableAboveFooter } from "@/components/data/pagination";
import { Icon } from "@/components/icon";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ProductRow } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { blankAmount, formatWon } from "@/lib/money";
import { registrationDate } from "@/lib/products";

// ERP-S10 상품 목록 (DESIGN DataTable, SB-ERP-S10-1440, -390). 768px부터 상품명(링크) / SKU(mono) / 상태 / 등록일 / [수정]이다.
// 상품명 링크와 [수정]은 같은 수정 대화상자를 연다(상품 상세 화면이 없다). 이름이 길면 말줄임이고 title에 전체가 있다.
// 기본 판매가와 기본 매입가 열(이슈 #84, 2026-12-11 사용자 결정): 오른쪽 정렬 tabular 숫자(`num`)이고 설정하지 않은 값은 「-」다. 상태와 등록일 사이에 두고
// 폭을 고정(w-28)하고 상품명 열에 바닥 폭(md:min-w-40)을 두며 상태 열은 배지 폭(w-px)으로 줄여, 표가 상품명 열을 한 글자 폭으로 줄이거나 래퍼 안에서 넘치지 않게 한다(이슈 #82). 금액은 천 단위 쉼표와 「원」(formatWon).
// 안전재고 열(2.0 기능 3, SB-ERP-S10-1440 8번): 매입가 오른쪽의 같은 폭 숫자 열이다. 0(사용 안 함)이면 「-」이고 숫자만 쓴다(알림에 쓰이는 값이라 색을 쓰지 않는다, text-default 400).
// 1280px 미만에서는 숨긴다(max-xl:hidden): 900px의 표 래퍼(786px)에 상품명 160 + SKU 110 + 상태 80 + 숫자 열 셋 336 + 등록일 96 + 수정 80이 들어가지 않아, 열을 더하면 가격 열이
// 112px 밑으로 줄거나 래퍼가 넘친다(a19, 이슈 #82·#84). 값은 수정 대화상자와 재고 화면의 캡션에서 읽는다. SB는 1440과 390만 그렸다.
// 768px 미만은 행 두 줄이다: 상품명 아래 「SKU · 등록 MM-DD」와 셋째 줄 「판매가 N원」(판매가가 있을 때만, 매입가는 보이지 않는다. 같은 줄에 두면 390px에서 SKU가 잘린다), 오른쪽에 상태 배지, 끝에 chevron(열기 열의 머리는 스크린 리더용).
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
          <TableHead className="w-px">상태</TableHead>
          <TableHead className="num w-28 max-md:hidden">기본 판매가</TableHead>
          <TableHead className="num w-28 max-md:hidden">기본 매입가</TableHead>
          <TableHead className="num w-28 max-xl:hidden">안전재고</TableHead>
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
      {/* 이슈 #82와 #84: max-w-0만 있으면 자동 너비 표가 가격 열 둘이 더해진 900px에서 이 열을 한 글자 폭으로 줄인다. 160px 바닥을 둔다(768px 미만 카드 행은 그대로). */}
      <TableCell className="max-w-0 truncate max-md:w-full max-md:overflow-hidden max-md:py-2 md:min-w-40">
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
        {product.defaultPrice !== null && (
          <span className="block text-caption leading-4 text-muted tabular-nums md:hidden">{`판매가 ${formatWon(product.defaultPrice)}`}</span>
        )}
      </TableCell>
      <TableCell className="w-px font-mono text-mono-sm text-default max-md:hidden">{product.sku}</TableCell>
      <TableCell className="w-px max-md:py-2">
        <StatusBadge status={product.isActive ? "ACTIVE" : "INACTIVE"} />
      </TableCell>
      <TableCell className="num w-28 max-md:hidden">{product.defaultPrice === null ? blankAmount : formatWon(product.defaultPrice)}</TableCell>
      <TableCell className="num w-28 max-md:hidden">{product.defaultCost === null ? blankAmount : formatWon(product.defaultCost)}</TableCell>
      <TableCell className="num w-28 max-xl:hidden">{product.safetyStock === 0 ? blankAmount : formatCount(product.safetyStock)}</TableCell>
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
