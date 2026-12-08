import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { formatCount, formatDelta } from "@/lib/format";

// DESIGN DataTable and Rulings G23: a quantity is a tabular number with thousands separators. It never animates:
// no transition, no counting up, no fade. The text changes at once when the value changes.
//
// `relative` keeps the hidden label (absolutely positioned) inside the cell, so a scrolling table does not widen the page.
// The span carries the `num` utility (tabular-nums, right aligned, no wrap). Right alignment happens in the cell, so
// a table cell or head that holds a quantity also gets className="num".
//
// size: "default" is table `num` 14/20, "key" is `num-key` 16/22 500 (the 판매 가능 column), "large" is `num-lg` 20/28 500
//       (the history panel summary).
// tone: "strong" for the number the screen is about, "default" and "muted" for the others, "warning" is for a sellable 0.
const sizes = { default: "text-num", key: "text-num-key", large: "text-num-lg" } as const;
const tones = {
  strong: "text-strong",
  default: "text-default",
  muted: "text-muted",
  warning: "text-warning-text",
} as const;

type QuantityProps = Omit<ComponentProps<"span">, "children"> & {
  // A whole number the server confirmed.
  value: number;
  size?: keyof typeof sizes;
  tone?: keyof typeof tones;
  // Show the value as a change: +1,000 or a minus sign and 360, 0 without a sign.
  delta?: boolean;
  // Hidden text read before the number, for a column whose name is not repeated in every cell ("실재고", "예약").
  srLabel?: string;
  // Hidden text read after a zero ("판매 불가"). With it a zero is written in the warning colour (DESIGN DataTable).
  zeroLabel?: string;
};

export function Quantity({ value, size = "default", tone = "default", delta = false, srLabel, zeroLabel, className, ...props }: QuantityProps) {
  const zeroNote = value === 0 && zeroLabel !== undefined;
  return (
    <span
      data-slot="quantity"
      className={cn("num relative", sizes[size], tones[zeroNote ? "warning" : tone], className)}
      {...props}
    >
      {srLabel && <span className="sr-only">{srLabel} </span>}
      {delta ? formatDelta(value) : formatCount(value)}
      {zeroNote && <span className="sr-only"> {zeroLabel}</span>}
    </span>
  );
}
