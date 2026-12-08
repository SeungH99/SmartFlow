import { cn } from "@/lib/utils";
import { AvailableGlyph, ConfirmedGlyph, DraftGlyph, OutOfStockGlyph, ShippedGlyph } from "@/components/status-glyphs";

const neutral = "border-panel bg-surface-2 text-muted";
const info = "border-info-border bg-info-bg text-info-text";
const success = "border-success-border bg-success-bg text-success-text";
const warning = "border-warning-border bg-warning-bg text-warning-text";

// DESIGN StatusBadge: 이 다섯 값 외에는 배지를 만들지 않는다. 그래서 범용 Badge를 내보내지 않는다.
// "판매 불가"는 판매 가능이 0이라는 뜻이다. "재고 없음", "품절"로 바꾸지 않는다.
const statuses = {
  DRAFT: { label: "초안", glyph: DraftGlyph, tone: neutral },
  CONFIRMED: { label: "확정", glyph: ConfirmedGlyph, tone: info },
  SHIPPED: { label: "출고 완료", glyph: ShippedGlyph, tone: success },
  AVAILABLE: { label: "판매 가능", glyph: AvailableGlyph, tone: success },
  OUT_OF_STOCK: { label: "판매 불가", glyph: OutOfStockGlyph, tone: warning },
} as const;

type Status = keyof typeof statuses;

function isStatus(value: string): value is Status {
  return Object.hasOwn(statuses, value);
}

// 높이 24px, radius-xs(6px 둥근 사각형, 알약은 누를 수 있는 것에만 쓴다), label 13/18/500, 글리프 12px. 영어 API 값은 배지에 넣지 않는다.
function StatusBadge({ status, className }: { status: Status; className?: string }) {
  // 서버가 모르는 값을 보내도 임의의 배지를 그리지 않는다.
  if (!isStatus(status)) return null;
  const { label, glyph: Glyph, tone } = statuses[status];
  return (
    <span
      data-slot="status-badge"
      data-status={status}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-xs border px-2 align-middle text-label whitespace-nowrap",
        tone,
        className,
      )}
    >
      <Glyph />
      {label}
    </span>
  );
}

export { StatusBadge, isStatus, type Status };
