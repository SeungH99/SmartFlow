"use client";

import type { Ref } from "react";
import { Button } from "@/components/ui/button";
import { formatCount } from "@/lib/format";

// 선택 바(DS .sf-selbar, SB-ERP-S05-1440-batch-ship 2번, DESIGN 일괄 출고 선택): 표 위에 나타나고 0건이면 사라진다.
// 「n건 선택 · 품목 n개 · 총 n개」는 role=status라 고를 때마다 읽힌다. [선택 해제](ghost) · [선택 주문 출고](primary).
// accent는 [선택 주문 출고] 하나다. 면은 bg-surface-2 + border-panel + radius-md, 글은 text-muted 13px이고 「n건 선택」만 strong 500이다.
// 화면 폭이 좁아지면(768px 이상 안에서) 글과 버튼이 줄을 나눠 쌓인다.
export function SelectionBar({
  count,
  lines,
  quantity,
  onClear,
  onShip,
  shipRef,
  busy,
  held,
}: {
  count: number;
  lines: number;
  quantity: number;
  onClear: () => void;
  onShip: () => void;
  shipRef: Ref<HTMLButtonElement>;
  // 쓰기가 날아가는 중이다: 버튼이 기록 중으로 막힌다.
  busy: boolean;
  // 결과를 모르는 요청(또는 다른 탭의 작업)이 일괄 출고를 막고 있다.
  held: boolean;
}) {
  return (
    <div
      role="region"
      aria-label="선택한 주문"
      data-slot="selection-bar"
      className="flex min-h-9 flex-wrap items-center gap-2 rounded-md border border-panel bg-surface-2 px-3 py-2 text-caption text-muted"
    >
      <span role="status" aria-live="polite" className="mr-auto">
        <b className="font-medium text-strong">{`${formatCount(count)}건 선택`}</b>
        {` · 품목 ${formatCount(lines)}개 · 총 ${formatCount(quantity)}개`}
      </span>
      <Button variant="ghost" size="sm" onClick={onClear} disabled={busy}>
        선택 해제
      </Button>
      <Button ref={shipRef} variant="primary" size="sm" onClick={onShip} loading={busy} loadingLabel="기록 중" disabled={held}>
        선택 주문 출고
      </Button>
    </div>
  );
}
