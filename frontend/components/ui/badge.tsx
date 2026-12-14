import { cn } from "@/lib/utils";
import { AvailableGlyph, CancelledGlyph, ConfirmedGlyph, DraftGlyph, OutOfStockGlyph, ShippedGlyph } from "@/components/status-glyphs";

const neutral = "border-panel bg-surface-2 text-muted";
const info = "border-info-border bg-info-bg text-info-text";
const success = "border-success-border bg-success-bg text-success-text";
const warning = "border-warning-border bg-warning-bg text-warning-text";
const danger = "border-danger-border bg-danger-bg text-danger-text";

// DESIGN StatusBadge: 이 값들(주문 상태 여섯, 발주 상태 넷(승인 대기, 반려, 발주됨, 입고 완료), 판매 가능과 판매 불가, 상품의 사용과 사용 안 함, 구성원의 비활성) 외에는 배지를 만들지 않는다. 그래서 범용 Badge를 내보내지 않는다.
// "판매 불가"는 판매 가능이 0이라는 뜻이다. "재고 없음", "품절"로 바꾸지 않는다.
const statuses = {
  DRAFT: { label: "초안", glyph: DraftGlyph, tone: neutral },
  CONFIRMED: { label: "확정", glyph: ConfirmedGlyph, tone: info },
  SHIPPED: { label: "출고 완료", glyph: ShippedGlyph, tone: success },
  // 1.0(Decisions 154, 화면설계서 v0.19): 초안과 같은 중립 색, 원 안의 ×. 취소는 사용자가 한 일이라 danger 색을 쓰지 않는다.
  CANCELLED: { label: "취소됨", glyph: CancelledGlyph, tone: neutral },
  // 2.0 I-4(SB-ERP-S07-1440-partial, 화면설계서 v0.31 상태 배지 값, 새 색 · 새 글리프 없음): 일부 출고는 확정과 같은 info 색에 원 + 가로선(판매 불가와 같은 글리프),
  // 종결은 중립 색에 체크(판매 가능과 같은 글리프)다. 주문 상태는 한 목록에 판매 가능, 판매 불가와 나오지 않아 글리프를 나눠 써도 구분된다.
  PARTIALLY_SHIPPED: { label: "일부 출고", glyph: OutOfStockGlyph, tone: info },
  CLOSED: { label: "종결", glyph: AvailableGlyph, tone: neutral },
  // 2.0 I-6 발주 상태(SB-ERP-S15-1440, 화면설계서 v0.31 상태 배지 값, 새 색 · 새 글리프 없음): 발주됨은 확정과 같은 info 색에 원 + 가운데 점, 입고 완료는 출고 완료와 같은
  // success 색에 채운 원 + 체크다. 초안, 종결, 취소됨은 주문의 같은 이름 값을 그대로 쓴다. 일부 입고(PARTIALLY_RECEIVED)는 배지가 아니다: 상태 열에는 「발주됨」이 남고 입고 진행 열이 말한다.
  // 2.0 I-8(같은 장, 새 색 · 새 글리프 없음): 승인 대기는 warning 색에 원 + 가로선(판매 불가와 같은 글리프), 반려는 danger 색에 원 + ×(취소됨과 같은 글리프)다. 반려와 취소됨은 색으로 갈린다.
  PENDING_APPROVAL: { label: "승인 대기", glyph: OutOfStockGlyph, tone: warning },
  REJECTED: { label: "반려", glyph: CancelledGlyph, tone: danger },
  ORDERED: { label: "발주됨", glyph: ConfirmedGlyph, tone: info },
  RECEIVED: { label: "입고 완료", glyph: ShippedGlyph, tone: success },
  AVAILABLE: { label: "판매 가능", glyph: AvailableGlyph, tone: success },
  OUT_OF_STOCK: { label: "판매 불가", glyph: OutOfStockGlyph, tone: warning },
  // 상품 화면(1.0 기능 2, SB-ERP-S10): 「사용」은 출고 완료와 같은 채운 원 + 체크의 success, 「사용 안 함」은 판매 불가와 같은
  // 원 + 가로선이고 중립 색이다(경고가 아니다: 사용자가 끈 것이다). 주문 상태와 한 목록에 나오지 않아 글리프를 나눠 써도 구분된다.
  ACTIVE: { label: "사용", glyph: ShippedGlyph, tone: success },
  INACTIVE: { label: "사용 안 함", glyph: OutOfStockGlyph, tone: neutral },
  // 구성원 화면(1.0 기능 5, SB-ERP-S12-1440 7번): 「사용」은 같은 ACTIVE를 쓰고, 이 조직에서 꺼진 구성원은 「비활성」이다(사용 안 함과 같은 글리프, 중립 색).
  DEACTIVATED: { label: "비활성", glyph: OutOfStockGlyph, tone: neutral },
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
