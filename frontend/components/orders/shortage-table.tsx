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

// 재고 부족 알림의 표: SKU, 요청, 지금 판매 가능, 부족(U+2212). `onGoToSku`가 있으면 SKU가 그 품목 행으로 가는 링크다(초안의 편집기).
// 없으면 SKU는 글자다(출고 대화상자에는 편집기가 없다). `showAvailable`이 false면 판매 가능 열을 그리지 않는다: 출고에서 서버가 준
// 수는 판매 가능이라고 이름 붙일 수 없다.
export function ShortageTable({
  shortages,
  onGoToSku,
  showAvailable = true,
}: {
  shortages: readonly Shortage[];
  onGoToSku?: (sku: string) => void;
  showAvailable?: boolean;
}) {
  return (
    <Table label="부족한 품목" className="mt-3 border-0 bg-transparent">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="bg-transparent">SKU</TableHead>
          <TableHead className="num bg-transparent">요청</TableHead>
          {showAvailable && <TableHead className="num bg-transparent">판매 가능</TableHead>}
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
            {showAvailable && (
              <TableCell className="num">
                <Quantity value={shortage.available} tone="strong" />
              </TableCell>
            )}
            <TableCell className="num">
              <Quantity value={shortage.available - shortage.requestedQuantity} delta tone="default" className="text-danger-text" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// 409 PRODUCT_INACTIVE on [주문 확정] (SB-ERP-S07-1440-inactive number 1, 1.0 계획 D3): the draft holds products that were switched off
// (or whose switch the server saw). A danger alert with the count of the lines, [해당 행으로 이동], the request ID and the way to fix it.
// The draft stays as it is. The line itself is tinted with its own message (inactiveMessage in lib/order-lines); the alert only
// leads there. role="alert" and the focus goes to the alert when the answer comes.
export function InactiveProductAlert({ count, requestId, code, status, onGoFirst, alertRef }: {
  count: number;
  requestId?: string;
  code?: string;
  status?: number;
  onGoFirst: () => void;
  alertRef?: Ref<HTMLDivElement>;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="inactive-product-alert"
      title={count > 0 ? `사용 안 함 상품이 있어 확정하지 못했습니다 (${count}개 품목)` : "사용 안 함 상품이 있어 확정하지 못했습니다"}
      actions={
        count > 0 ? (
          <Button size="sm" variant="ghost" onClick={onGoFirst}>
            해당 행으로 이동
          </Button>
        ) : undefined
      }
      meta={
        <RequestMeta requestId={requestId} code={code} status={status}>
          {requestId ? " · " : null}행을 지우거나 상품을 바꾼 뒤 다시 확정하세요
          {code ? " · " : null}
        </RequestMeta>
      }
    >
      주문은 초안으로 남아 있고 입력한 품목과 수량은 그대로입니다. 해당 행의 상품은 사용 안 함이라 확정할 수 없습니다.
    </InlineAlert>
  );
}

// 409 UNIT_PRICE_REQUIRED on [주문 확정] (SB-ERP-S07-1440-price-error number 2, 1.0 기능 7, Eng Review 2 D10): lines of the draft have no unit price. The
// server checked before it reserved anything, so nothing changed. A danger alert with the count of the lines, [해당 행으로 이동], the request ID and the way to
// fix it. The draft stays as it is. The line itself is tinted and says 「단가를 입력하세요.」 under its unit price (priceRequiredMessage); the alert only
// leads there. role="alert"; the focus goes to the first line's unit price when the answer comes.
export function MissingPriceAlert({ count, requestId, code, status, onGoFirst, alertRef }: {
  count: number;
  requestId?: string;
  code?: string;
  status?: number;
  onGoFirst: () => void;
  alertRef?: Ref<HTMLDivElement>;
}) {
  return (
    <InlineAlert
      ref={alertRef}
      tone="danger"
      data-slot="missing-price-alert"
      title="주문을 확정하지 못했습니다"
      actions={
        count > 0 ? (
          <Button size="sm" variant="ghost" onClick={onGoFirst}>
            해당 행으로 이동
          </Button>
        ) : undefined
      }
      meta={<RequestMeta requestId={requestId} code={code} status={status} />}
    >
      {count > 0
        ? `단가를 입력하지 않은 품목이 ${count}개 있습니다. 표시된 행에 단가를 입력한 뒤 다시 확정하세요. 초안은 그대로 남아 있습니다.`
        : "단가를 입력하지 않은 품목이 있습니다. 단가를 입력한 뒤 다시 확정하세요. 초안은 그대로 남아 있습니다."}
    </InlineAlert>
  );
}

// [전체 출고 기록]의 409 INSUFFICIENT_STOCK: danger 알림에 같은 표를 그린다(요구: 「일관된 UI」). 지금 백엔드는 출고 수량을 예약에서
// 가져오므로 이 응답을 내지 않는다. 페이지가 이 응답을 받을 준비만 해 둔다. 주문은 확정으로 남는다. 서버가 준 수를 「판매 가능」이라
// 부르지 않으므로 요청과 부족만 그린다.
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
      {shortages.length > 0 && <ShortageTable shortages={shortages} showAvailable={false} />}
    </InlineAlert>
  );
}
