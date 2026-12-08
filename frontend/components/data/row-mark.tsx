"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseDuration } from "@/components/ui/toast";

// Rows the server just changed for the person's own write (DESIGN Motion, Decisions 93, 95, G23). The row gets the
// `row-mark` utility (globals.css): a success-bg tint that fades out over fade-row-mark (1600ms). The number in the
// row is never animated and changes at once. With reduced motion the tint stays 1600ms and then goes at once.
//
// Mark only what the server confirmed for the person's own successful write: not an unconfirmed or failed result,
// not the first load, not someone else's change. A write that arrives on the list (a receipt that took the person back
// to S03) marks its row once. Nothing is announced: the write result alert already told the person.
//
// At most 5 rows at once. A call that would make more than 5 marked rows marks none of its rows (Decisions 95: 6 or
// more is not marked). Marking an id that is already marked only restarts its hold timer, not the fade.
//
// Use: const marks = useRowMarks(); <TableRow key={id} {...marks.rowProps(id)} /> and marks.mark(ids) after the
// server's answer. A row that is in an error or unconfirmed state sets data-row-state on the tr, and then the tint is
// not drawn (unconfirmed > error > selected > hover > tint). The fade keeps running while it is hidden.
export const maxMarkedRows = 5;

const fallbackMs = 1600;

function markDurationMs(): number {
  return parseDuration(getComputedStyle(document.documentElement).getPropertyValue("--fade-row-mark"), fallbackMs);
}

export type RowMarks = {
  isMarked: (id: string) => boolean;
  // Returns false when nothing was marked (more than 5 rows, or no ids).
  mark: (ids: readonly string[]) => boolean;
  // Props for a table row: the class and a data attribute for tests and styles.
  rowProps: (id: string) => { className?: string; "data-row-mark"?: "" };
};

export function useRowMarks(): RowMarks {
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const active = timers.current;
    return () => {
      for (const timer of active.values()) clearTimeout(timer);
      active.clear();
    };
  }, []);

  const mark = useCallback((ids: readonly string[]) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return false;
    const active = timers.current;
    const total = new Set([...active.keys(), ...unique]);
    if (total.size > maxMarkedRows) return false;
    const hold = markDurationMs();
    for (const id of unique) {
      clearTimeout(active.get(id));
      active.set(
        id,
        setTimeout(() => {
          active.delete(id);
          setMarked(new Set(active.keys()));
        }, hold),
      );
    }
    setMarked(new Set(active.keys()));
    return true;
  }, []);

  const isMarked = useCallback((id: string) => marked.has(id), [marked]);

  const rowProps = useCallback(
    (id: string) => (marked.has(id) ? { className: "row-mark", "data-row-mark": "" as const } : {}),
    [marked],
  );

  return { isMarked, mark, rowProps };
}
