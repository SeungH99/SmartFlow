import type { ComponentProps } from "react";
import { formatDateTime, koreaIso, type Instant, type TimeStyle } from "@/lib/format";

// A server time shown in Korea time (Rulings G22, Q6): list MM-DD HH:mm, detail and history YYYY-MM-DD HH:mm,
// unconfirmed and error meta YYYY-MM-DD HH:mm:ss. No zone letters; the +09:00 offset sits in datetime.
// The same text comes out on the server and in the browser, so it hydrates cleanly.
// A value that cannot be read as a time is not shown (nothing is made up).
export function KoreaTime({ value, style = "detail", ...props }: Omit<ComponentProps<"time">, "children" | "dateTime"> & {
  value: Instant;
  style?: TimeStyle;
}) {
  const text = formatDateTime(value, style);
  const iso = koreaIso(value);
  if (text === null || iso === null) return null;
  return (
    <time data-slot="time" dateTime={iso} className="tabular-nums" {...props}>
      {text}
    </time>
  );
}
