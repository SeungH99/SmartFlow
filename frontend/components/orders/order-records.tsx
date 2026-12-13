"use client";

import { KoreaTime } from "@/components/data/time";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OrderDetail as Order } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { returnReasonLabels } from "@/lib/returns";

// ERP-S07 출고·반품 기록(2.0 I-4, SB-ERP-S07-1440-partial 8번, -390-partial 4번, 화면설계서 DR-2): 품목 표 아래의 목록 하나다. 출고 목록과 반품 목록으로 나누지 않는다.
// 열은 종류와 번호(출고 건과 반품 건 번호는 mono 링크, 아래 「주문 이력」으로 간다), 행위자, 일시, 품목과 수량이고 가장 최근이 위다. 종류는 「출고」, 「반품」(2.0 I-5, 사유를 덧붙인다),
// 「잔량 취소」다. 잔량 취소 줄은 번호가 없고(「—」) 풀린 예약을 「예약 풀림」과 함께 적는다. 기록이 없으면 한 줄 안내다.
// 모든 값은 서버가 돌려준 출고 건, 반품 건과 종결 열이다. 풀린 예약은 품목의 남은 수량(주문 수량 - 출고 누계)이고 종결한 주문의 남은 수량은 바뀌지 않는다.

type Item = {
  key: string;
  kind: "출고" | "반품" | "잔량 취소";
  number: string | null;
  actor: string;
  at: string;
  summary: string;
  note: string | null;
};

function itemsOf(order: Order): Item[] {
  const items: Item[] = order.shipments.map((shipment) => ({
    key: shipment.id,
    kind: "출고",
    number: shipment.shipmentNo,
    actor: shipment.shippedBy?.displayName ?? "",
    at: shipment.shippedAt,
    summary: shipment.lines.map((line) => `${line.product.sku} ${formatCount(line.quantity)}`).join(" · "),
    note: null,
  }));
  for (const record of order.returns) {
    items.push({
      key: record.id,
      kind: "반품",
      number: record.returnNo,
      actor: record.createdBy?.displayName ?? "",
      at: record.createdAt,
      summary: `${record.lines.map((line) => `${line.product.sku} ${formatCount(line.quantity)}`).join(" · ")} · ${returnReasonLabels[record.reason]}`,
      note: record.note,
    });
  }
  if (order.status === "CLOSED" && order.closedAt) {
    const released = order.lines.filter((line) => line.quantity > line.shippedQuantity);
    items.push({
      key: "close-remaining",
      kind: "잔량 취소",
      number: null,
      actor: order.closedBy?.displayName ?? "",
      at: order.closedAt,
      summary: released.map((line) => `${line.product.sku} ${formatCount(line.quantity - line.shippedQuantity)}`).join(" · "),
      note: order.closeNote,
    });
  }
  // 가장 최근이 위다. 같은 시각이면 서버의 순서(출고 시각 오름차순)를 뒤집은 순서다.
  return items.reverse().sort((first, second) => Date.parse(second.at) - Date.parse(first.at));
}

function RecordNumber({ item }: { item: Item }) {
  if (item.number === null) return <span className="text-muted">—</span>;
  return (
    <a href="#order-history-title" className="font-mono text-mono-sm">
      {item.number}
    </a>
  );
}

export function OrderRecords({ order, narrow }: { order: Order; narrow: boolean }) {
  // 초안과 취소된 주문은 출고한 적이 없어 목록을 두지 않는다.
  if (order.status === "DRAFT" || order.status === "CANCELLED") return null;
  const items = itemsOf(order);
  return (
    <section aria-labelledby="order-records-title" data-slot="order-records" className="flex min-w-0 flex-col gap-3">
      <h2 id="order-records-title" className="text-body-strong text-strong">
        {items.length > 0 ? `출고·반품 기록 ${formatCount(items.length)}건` : "출고·반품 기록"}
      </h2>
      {items.length === 0 ? (
        <p data-slot="order-records-empty" className="m-0 text-muted">
          아직 출고 · 반품 기록이 없습니다.
        </p>
      ) : narrow ? (
        <ul aria-label="출고·반품 기록" className="m-0 flex list-none flex-col divide-y divide-hairline rounded-md border border-panel bg-surface-1 p-0">
          {items.map((item) => (
            <li key={item.key} data-record={item.kind} className="grid gap-1 px-3 py-3">
              <span className="flex flex-wrap items-baseline gap-x-2 text-default">
                <b className="font-medium text-strong">{item.kind}</b>
                <RecordNumber item={item} />
                <span className="text-caption text-muted">{item.summary}</span>
              </span>
              <span className="text-caption text-subtle">
                {item.actor}
                {item.actor && " · "}
                <KoreaTime value={item.at} style="list" />
              </span>
              {item.note && <span className="text-caption text-muted">{`사유 메모 ${item.note}`}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <Table label="출고·반품 기록" className="max-w-items">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-56">종류 · 번호</TableHead>
              <TableHead className="w-36">행위자</TableHead>
              <TableHead className="w-36">일시</TableHead>
              <TableHead>품목 · 수량</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.key} data-record={item.kind}>
                <TableCell>
                  <span className="mr-2 text-strong">{item.kind}</span>
                  <RecordNumber item={item} />
                </TableCell>
                <TableCell className="text-default">{item.actor}</TableCell>
                <TableCell className="text-muted tabular-nums">
                  <KoreaTime value={item.at} style="list" />
                </TableCell>
                <TableCell className="max-w-0 min-w-40 truncate text-default" title={item.summary}>
                  {item.summary}
                  {item.kind === "잔량 취소" && <span className="text-muted">{" 예약 풀림"}</span>}
                  {item.note && <span className="text-muted">{` · 사유 메모 ${item.note}`}</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
