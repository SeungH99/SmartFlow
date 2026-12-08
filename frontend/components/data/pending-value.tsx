import { TriangleAlert } from "lucide-react";
import { Icon } from "@/components/icon";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/format";

// DESIGN PendingValue: a number the server has not confirmed after a write. The number shown is the last value the server
// confirmed, never an estimate of the result. There is no prop for an expected value, and no sign is put before the number.
//
// Four cues, each enough alone: faded (text-subtle, 400), a 1px dotted underline (this use only), an icon (spinner while
// checking, warning triangle when unconfirmed) and a label ("확인 중" in a neutral tag, "미확정" in a warning tag).
// Screen readers get one hidden sentence; the underline, icon and label are aria-hidden:
//   checking     "마지막 확인값 {값}, 확인 중"
//   unconfirmed  "마지막 확인값 {값}, 결과 미확정"
// The tag spinner is 10px with a 1.5px stroke (SB bundle .sf-pending__tag .sf-spin), the bar spinner elsewhere is 14px with 2px.
// The plain bold number comes back only after the screen read the value from the server again. The screen announces
// "수량을 다시 읽었습니다" in its status region. Show the same state in every cell the write can change.
const spokenState = { checking: "확인 중", unconfirmed: "결과 미확정" } as const;
const tagLabel = { checking: "확인 중", unconfirmed: "미확정" } as const;

type PendingValueProps = {
  // The last quantity the server confirmed for this cell.
  lastConfirmed: number;
  // checking: the answer is on its way. unconfirmed: the result is not known (no answer, or an unknown code).
  state: keyof typeof spokenState;
  // inline: value then tag, right aligned. cell: tag to the left and the number stays on the column's right edge
  // (DESIGN: in a table cell, Decisions 119). Use cell inside a td that has className="num".
  placement?: "inline" | "cell";
  className?: string;
};

export function PendingValue({ lastConfirmed, state, placement = "inline", className }: PendingValueProps) {
  const value = formatCount(lastConfirmed);
  const unconfirmed = state === "unconfirmed";
  return (
    <span
      data-slot="pending-value"
      data-state={state}
      className={cn(
        // relative: the hidden sentence is absolutely positioned. Without a positioned parent it would sit outside the
        // scrolling table region and widen the page.
        "relative inline-flex items-center gap-2 whitespace-nowrap",
        placement === "cell" ? "flex-row-reverse justify-start" : "justify-end",
        className,
      )}
    >
      <span className="sr-only">{`마지막 확인값 ${value}, ${spokenState[state]}`}</span>
      <span
        aria-hidden="true"
        data-slot="pending-value-number"
        className="num cursor-default text-num font-normal text-subtle underline decoration-dotted decoration-1 decoration-subtle underline-offset-4"
      >
        {value}
      </span>
      <span
        aria-hidden="true"
        data-slot="pending-value-tag"
        className={cn(
          "inline-flex items-center gap-1 rounded-xs border px-1 text-label",
          unconfirmed ? "border-warning-border bg-warning-bg text-warning-text" : "border-panel bg-surface-2 text-muted",
        )}
      >
        {unconfirmed ? <Icon icon={TriangleAlert} /> : <Spinner className="size-2.5" thin />}
        {tagLabel[state]}
      </span>
    </span>
  );
}
