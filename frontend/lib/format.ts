// Display formats for numbers and times. Pure and erasable TypeScript: node --test imports it directly, and the
// server render and the browser must give the same text (a mismatch breaks hydration).

// Server times are UTC ISO strings. They are shown in Korea time, 24 hour clock (Rulings G22, Q6, DESIGN Copy).
const timeZone = "Asia/Seoul";

const counts = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

// The Intl clock needs hourCycle h23: with hour12 false some engines print midnight as 24.
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

// U+2212. A decrease is written with the real minus sign, not a hyphen (Rulings G23).
const minus = "−";

// A thousands-separated count: 1,284. A negative value (it should not occur for a stock count) uses the minus sign.
export function formatCount(value: number): string {
  return value < 0 ? `${minus}${counts.format(-value)}` : counts.format(value);
}

// A signed change for the history: +1,000, a minus sign and 360 for a decrease, 0. Zero has no sign.
export function formatDelta(value: number): string {
  if (value > 0) return `+${counts.format(value)}`;
  if (value < 0) return `${minus}${counts.format(-value)}`;
  return counts.format(0);
}

// "1-50 / 1,284" style range for a page: first row, last row, total (the dash is U+2013 as in the sheets).
// A page past the last one (an address typed by hand, or rows deleted meanwhile) is read as the last page, so the
// text never says "1,501-1,284".
export function formatRange(page: number, pageSize: number, total: number): string {
  const current = Math.min(Math.max(1, page), lastPage(total, pageSize));
  const first = Math.min((current - 1) * pageSize + 1, total);
  const last = Math.min(current * pageSize, total);
  return `${counts.format(first)}–${counts.format(last)} / ${counts.format(total)}`;
}

export function lastPage(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

// A string must carry its own offset (Z or +09:00). A time without one would be read in the machine's own
// zone, so the server and the browser could print different times.
const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

export type Instant = string | number | Date;

function toDate(instant: Instant): Date | null {
  if (typeof instant === "string" && !zoned.test(instant)) return null;
  const date = instant instanceof Date ? instant : new Date(instant);
  return Number.isNaN(date.getTime()) ? null : date;
}

function koreaParts(date: Date) {
  const parts: Record<string, string> = {};
  for (const { type, value } of clock.formatToParts(date)) parts[type] = value;
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}

// list: MM-DD HH:mm, detail: YYYY-MM-DD HH:mm (details and history), seconds: YYYY-MM-DD HH:mm:ss (unconfirmed and
// error meta). No zone letters (DESIGN Copy). Returns null for an unreadable value.
export type TimeStyle = "list" | "detail" | "seconds";

export function formatDateTime(instant: Instant, style: TimeStyle = "detail"): string | null {
  const date = toDate(instant);
  if (!date) return null;
  const { year, month, day, hour, minute, second } = koreaParts(date);
  if (style === "list") return `${month}-${day} ${hour}:${minute}`;
  if (style === "detail") return `${year}-${month}-${day} ${hour}:${minute}`;
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

// The ISO 8601 value for <time datetime>, with the +09:00 offset (DESIGN Copy).
export function koreaIso(instant: Instant): string | null {
  const date = toDate(instant);
  if (!date) return null;
  const { year, month, day, hour, minute, second } = koreaParts(date);
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+09:00`;
}
