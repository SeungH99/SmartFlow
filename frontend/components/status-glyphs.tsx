import { useId, type ReactNode } from "react";

// DESIGN Shapes: 상태 배지 글리프는 12px이고 상태마다 모양이 다르다. 색이 없어도 모양으로 구분된다.
// Lucide 아이콘이 아니라 직접 그린 SVG다.
function Glyph({ name, children }: { name: string; children: ReactNode }) {
  return (
    <svg
      data-slot="status-glyph"
      data-glyph={name}
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

// 점선 원
export function DraftGlyph() {
  return (
    <Glyph name="dashed-circle">
      <circle cx="6" cy="6" r="4.6" strokeDasharray="2 1.6" strokeLinecap="butt" />
    </Glyph>
  );
}

// 원 + 가운데 점
export function ConfirmedGlyph() {
  return (
    <Glyph name="circle-dot">
      <circle cx="6" cy="6" r="4.6" />
      <circle cx="6" cy="6" r="2.2" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

// 원 + 안의 ×. 취소됨(1.0, Decisions 154)은 초안과 같은 중립 배지이고 글리프로 구분한다.
export function CancelledGlyph() {
  return (
    <Glyph name="circle-x">
      <circle cx="6" cy="6" r="4.6" />
      <path d="M4.3 4.3l3.4 3.4M7.7 4.3L4.3 7.7" />
    </Glyph>
  );
}

// 채운 원 + 체크. 체크는 색을 칠하지 않고 마스크로 뚫어서 배지의 바탕이 비친다.
export function ShippedGlyph() {
  const mask = useId();
  return (
    <Glyph name="filled-circle-check">
      <mask id={mask}>
        <rect width="12" height="12" fill="white" stroke="none" />
        <path d="M3.6 6.1l1.6 1.6 3.2-3.4" stroke="black" strokeWidth="1.5" />
      </mask>
      <circle cx="6" cy="6" r="5.2" fill="currentColor" stroke="none" mask={`url(#${mask})`} />
    </Glyph>
  );
}

// 체크
export function AvailableGlyph() {
  return (
    <Glyph name="check">
      <path d="M2.6 6.3l2.2 2.2 4.6-5" strokeWidth="1.6" />
    </Glyph>
  );
}

// 원 + 가로선
export function OutOfStockGlyph() {
  return (
    <Glyph name="circle-minus">
      <circle cx="6" cy="6" r="4.6" />
      <path d="M3.8 6h4.4" />
    </Glyph>
  );
}
