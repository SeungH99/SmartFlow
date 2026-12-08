"use client";

import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { RotateCw } from "lucide-react";
import { SupportInfo } from "@/components/access-state";
import { KoreaTime } from "@/components/data/time";
import { Quantity } from "@/components/data/quantity";
import { Icon } from "@/components/icon";
import { InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SkeletonGroup, Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api";
import { parseStockMovementPage } from "@/lib/erp";
import { movementTypeLabels, readFailureCause } from "@/lib/inventory";
import { orderMovementsPath } from "@/lib/orders";
import { queryKey, ReadError, unwrapRead, useQueryScope } from "@/lib/query";
import type { OrderStatus } from "@/lib/erp";

// 주문 이력 (ERP-S07, SB-ERP-S07-1440-confirmed / -shipped, 화면정의서 ERP-S07 상태): the ledger rows of this order, newest first
// (`stock-movements/?order_id=`). A row is the change type and the SKU, the change of the on-hand and of the reserved quantity
// (U+2212 for a decrease), who and when. The history has its own read: when only it fails the order's status and lines stay on
// the page and this area offers [이력 다시 읽기]; a retry that works puts the focus on the title (open-items 66).
// A draft has no ledger row yet: 「아직 재고 변경 이력이 없습니다. 확정하면 예약 이력이 여기에 기록됩니다.」
export function orderHistoryKey(scope: { userId: string; orgId: string }, orderId: string) {
  return queryKey(scope, "order-movements", orderId);
}

export function OrderHistory({ orgId, orderId, status }: { orgId: string; orderId: string; status: OrderStatus }) {
  const scope = useQueryScope();
  const title = useRef<HTMLHeadingElement>(null);
  const history = useQuery({
    queryKey: orderHistoryKey(scope, orderId),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(orderMovementsPath(orgId, orderId), { signal }), parseStockMovementPage),
  });

  const error = history.error instanceof ReadError ? history.error : null;
  const failed = history.isError && !history.data;
  const rows = history.data?.results ?? [];

  async function retry() {
    const result = await history.refetch();
    if (result.isSuccess) title.current?.focus();
  }

  return (
    <section aria-labelledby="order-history-title" data-slot="order-history" className="flex min-w-0 flex-col gap-3">
      <h2 ref={title} id="order-history-title" tabIndex={-1} className="text-section-title text-strong">
        주문 이력
      </h2>
      {failed ? (
        <InlineAlert
          tone="danger"
          title="이력을 불러오지 못했습니다"
          meta={
            <>
              {error?.problem?.requestId && (
                <span>
                  요청 ID <span className="font-mono text-mono-sm">{error.problem.requestId}</span>
                </span>
              )}
              {error?.problem?.requestId && " · "}
              <KoreaTime value={history.errorUpdatedAt} style="seconds" />
              {error?.problem && <SupportInfo code={error.problem.code} status={error.problem.status} />}
            </>
          }
          actions={
            <Button onClick={() => void retry()} loading={history.isFetching} loadingLabel="불러오는 중">
              <Icon icon={RotateCw} />
              이력 다시 읽기
            </Button>
          }
        >
          {`${readFailureCause(error?.kind ?? "unavailable")} 주문 상태와 품목은 그대로입니다.`}
        </InlineAlert>
      ) : history.isPending ? (
        <SkeletonGroup label="이력을 불러오는 중입니다" className="grid gap-3">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="grid gap-1 border-b border-hairline pb-3">
              <Skeleton className="w-48" />
              <Skeleton className="h-2.5 w-32" />
            </div>
          ))}
        </SkeletonGroup>
      ) : rows.length === 0 ? (
        <p data-slot="order-history-empty" className="text-muted">
          {status === "DRAFT"
            ? "아직 재고 변경 이력이 없습니다. 확정하면 예약 이력이 여기에 기록됩니다."
            : "아직 재고 변경 이력이 없습니다."}
        </p>
      ) : (
        <div className="w-full max-w-items md:w-3/4">
          <div
            aria-hidden="true"
            className="grid grid-cols-[minmax(0,1fr)_5rem_5rem] items-center gap-x-4 border-b border-panel pb-2 text-label text-muted"
          >
            <span>구분 · SKU</span>
            <span className="text-right">실재고</span>
            <span className="text-right">예약</span>
          </div>
          <ul data-slot="order-history-list" className="m-0 list-none p-0">
            {rows.map((movement) => (
              <li
                key={movement.id}
                data-movement-id={movement.id}
                className="grid grid-cols-[minmax(0,1fr)_5rem_5rem] items-center gap-x-4 gap-y-1 border-b border-hairline py-3"
              >
                <span className="min-w-0">
                  <b className="font-medium text-strong">{movementTypeLabels[movement.type]}</b>
                  {" · "}
                  <span className="font-mono text-mono-sm text-default">{movement.product.sku}</span>
                </span>
                <Quantity value={movement.onHandDelta} delta srLabel="실재고" />
                <Quantity value={movement.reservedDelta} delta srLabel="예약" />
                <span className="col-span-full text-caption text-subtle">
                  {movement.actor.displayName} · <KoreaTime value={movement.occurredAt} style="detail" />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
