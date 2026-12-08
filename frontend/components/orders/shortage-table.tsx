"use client";

import type { Ref } from "react";
import { RotateCw } from "lucide-react";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { RequestMeta } from "@/components/write-alerts";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Shortage } from "@/lib/order-lines";

// 409 INSUFFICIENT_STOCK on [주문 확정] (SB-ERP-S07-1440-409 number 1, SB-09-2 number 2, DESIGN 쓰기 table): a danger alert with
// the SKUs the server found short, each with the quantity asked for, the sellable quantity the server read now and the
// shortage (requested minus sellable, written with U+2212). The draft stays and the quantities are not changed. A SKU is a link
// that moves the focus to the quantity of its line; [첫 부족 행으로 이동] does the same for the first one; [재고 다시 읽기]
// reads the 판매 가능 (참고) of the lines again. role="alert" and the focus goes to the alert when the answer comes.
// The numbers are the server's own (Shortage), none is worked out here but the difference the sheet shows.

export function ShortageAlert({
  shortages,
  requestId,
  code,
  status,
  onGoToSku,
  onGoFirst,
  onReread,
  rereading,
  alertRef,
}: {
  shortages: readonly Shortage[];
  requestId?: string;
  code?: string;
  status?: number;
  // The focus moves to the quantity of the line with this SKU.
  onGoToSku: (sku: string) => void;
  onGoFirst: () => void;
  onReread: () => void;
  rereading: boolean;
  alertRef?: Ref<HTMLDivElement>;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="shortage-alert"
      title={shortages.length > 0 ? `재고가 부족해 확정하지 못했습니다 (${shortages.length}개 품목)` : "재고가 부족해 확정하지 못했습니다"}
      actions={
        <>
          <Button size="sm" onClick={onReread} loading={rereading} loadingLabel="불러오는 중">
            <Icon icon={RotateCw} />
            재고 다시 읽기
          </Button>
          <Button size="sm" variant="ghost" onClick={onGoFirst}>
            첫 부족 행으로 이동
          </Button>
        </>
      }
      meta={
        <RequestMeta requestId={requestId} code={code} status={status}>
          {requestId ? " · " : null}수량을 고쳐 저장한 뒤 다시 확정하세요
          {code ? " · " : null}
        </RequestMeta>
      }
    >
      <p>주문은 초안으로 남아 있고 입력한 품목과 수량은 그대로입니다. 부족한 행에 판매 가능 수량을 표시했습니다.</p>
      {shortages.length > 0 && <ShortageTable shortages={shortages} onGoToSku={onGoToSku} />}
    </InlineAlert>
  );
}

// The table of the shortage alert: SKU, requested, sellable now, short by (U+2212). With `onGoToSku` the SKU is a link to the line it is on
// (the editor of a draft); without it the SKU is plain text (the ship dialog has no editor).
export function ShortageTable({ shortages, onGoToSku }: { shortages: readonly Shortage[]; onGoToSku?: (sku: string) => void }) {
  return (
    <Table label="부족한 품목" className="mt-3 border-0 bg-transparent">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="bg-transparent">SKU</TableHead>
          <TableHead className="num bg-transparent">요청</TableHead>
          <TableHead className="num bg-transparent">판매 가능</TableHead>
          <TableHead className="num bg-transparent">부족</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {shortages.map((shortage) => (
          <TableRow key={shortage.sku} className="hover:bg-transparent">
            <TableCell className="font-mono text-mono">
              {onGoToSku ? (
                <a
                  href={`#${shortage.sku}`}
                  onClick={(event) => {
                    event.preventDefault();
                    onGoToSku(shortage.sku);
                  }}
                  className="inline-flex min-h-11 items-center"
                >
                  {shortage.sku}
                </a>
              ) : (
                shortage.sku
              )}
            </TableCell>
            <TableCell className="num">
              <Quantity value={shortage.requestedQuantity} tone="muted" />
            </TableCell>
            <TableCell className="num">
              <Quantity value={shortage.available} tone="strong" />
            </TableCell>
            <TableCell className="num">
              <Quantity value={shortage.available - shortage.requestedQuantity} delta tone="default" className="text-danger-text" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// 409 INSUFFICIENT_STOCK on [전체 출고 기록]: the same table in a danger alert (the brief: 「일관된 UI」). The current backend takes the
// shipped quantity from the reservation, so it does not answer this; the page is ready for it. The order stays confirmed.
export function ShipShortageAlert({ shortages, requestId, code, status, alertRef }: {
  shortages: readonly Shortage[];
  requestId?: string;
  code?: string;
  status?: number;
  alertRef?: Ref<HTMLDivElement>;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="ship-shortage-alert"
      title={shortages.length > 0 ? `재고가 부족해 출고하지 못했습니다 (${shortages.length}개 품목)` : "재고가 부족해 출고하지 못했습니다"}
      meta={<RequestMeta requestId={requestId} code={code} status={status} />}
    >
      <p>주문은 확정 상태로 남아 있습니다.</p>
      {shortages.length > 0 && <ShortageTable shortages={shortages} />}
    </InlineAlert>
  );
}
