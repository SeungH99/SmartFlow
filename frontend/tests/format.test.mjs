import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCount, formatDateTime, formatDelta, formatRange, koreaIso, lastPage } from "../lib/format.ts";

test("formatCount: thousands separators", () => {
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(1284), "1,284");
  assert.equal(formatCount(1000000), "1,000,000");
});

test("formatDelta: plus for an increase, U+2212 for a decrease, no sign for zero", () => {
  assert.equal(formatDelta(1000), "+1,000");
  assert.equal(formatDelta(360), "+360");
  assert.equal(formatDelta(0), "0");
  const decrease = formatDelta(-360);
  assert.equal(decrease, "−360");
  assert.equal(decrease.codePointAt(0), 0x2212);
  // Not a hyphen-minus, not an en dash.
  assert.ok(!decrease.includes("-"));
  assert.ok(!decrease.includes("–"));
  assert.equal(formatDelta(-1200), "−1,200");
});

test("formatCount writes a negative with the minus sign too", () => {
  assert.equal(formatCount(-5), "−5");
});

test("formatRange: first row, last row and total", () => {
  assert.equal(formatRange(1, 50, 1284), "1–50 / 1,284");
  assert.equal(formatRange(2, 50, 1284), "51–100 / 1,284");
  assert.equal(formatRange(26, 50, 1284), "1,251–1,284 / 1,284");
  assert.equal(formatRange(1, 50, 3), "1–3 / 3");
  assert.equal(formatRange(3, 20, 41), "41–41 / 41");
  // A page past the last one reads as the last page, and a page below 1 as the first.
  assert.equal(formatRange(30, 50, 1284), "1,251–1,284 / 1,284");
  assert.equal(formatRange(0, 50, 1284), "1–50 / 1,284");
});

test("lastPage is at least 1", () => {
  assert.equal(lastPage(0, 50), 1);
  assert.equal(lastPage(50, 50), 1);
  assert.equal(lastPage(51, 50), 2);
  assert.equal(lastPage(1284, 50), 26);
});

test("a UTC time is shown in Asia/Seoul (+9 hours)", () => {
  assert.equal(formatDateTime("2026-12-03T05:20:00Z", "detail"), "2026-12-03 14:20");
  assert.equal(formatDateTime("2026-12-03T05:20:00Z", "list"), "12-03 14:20");
  assert.equal(formatDateTime("2026-12-03T05:20:12Z", "seconds"), "2026-12-03 14:20:12");
  assert.equal(formatDateTime("2026-12-03T05:20:00Z"), "2026-12-03 14:20");
});

test("midnight is 00:00 and the date and year roll over in Korea time", () => {
  assert.equal(formatDateTime("2026-12-02T15:00:00Z", "seconds"), "2026-12-03 00:00:00");
  assert.equal(formatDateTime("2026-12-31T15:30:00Z", "detail"), "2027-01-01 00:30");
  assert.equal(formatDateTime("2026-12-31T14:59:59Z", "seconds"), "2026-12-31 23:59:59");
});

test("an offset in the input is honoured and fractions of a second are accepted", () => {
  assert.equal(formatDateTime("2026-12-03T14:20:00+09:00"), "2026-12-03 14:20");
  assert.equal(formatDateTime("2026-12-03T00:20:00-05:00"), "2026-12-03 14:20");
  assert.equal(formatDateTime("2026-12-02T09:00:00.123456Z", "seconds"), "2026-12-02 18:00:00");
});

test("the result does not depend on the zone of the machine that formats it", () => {
  const before = process.env.TZ;
  try {
    for (const zone of ["UTC", "America/Los_Angeles", "Asia/Seoul", "Pacific/Auckland"]) {
      process.env.TZ = zone;
      assert.equal(formatDateTime("2026-12-03T05:20:00Z", "detail"), "2026-12-03 14:20", zone);
      assert.equal(koreaIso("2026-12-03T05:20:00Z"), "2026-12-03T14:20:00+09:00", zone);
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("a time without an offset is refused instead of read in the local zone", () => {
  assert.equal(formatDateTime("2026-12-03T05:20:00"), null);
  assert.equal(formatDateTime("2026-12-03"), null);
  assert.equal(formatDateTime("not a time"), null);
  assert.equal(formatDateTime(""), null);
  assert.equal(formatDateTime(Number.NaN), null);
  assert.equal(koreaIso("2026-12-03T05:20:00"), null);
});

test("Date and epoch milliseconds are accepted", () => {
  const epoch = Date.UTC(2026, 11, 3, 5, 20, 0);
  assert.equal(formatDateTime(epoch), "2026-12-03 14:20");
  assert.equal(formatDateTime(new Date(epoch), "list"), "12-03 14:20");
});

test("koreaIso carries the +09:00 offset for <time datetime>", () => {
  assert.equal(koreaIso("2026-12-03T05:20:07Z"), "2026-12-03T14:20:07+09:00");
  assert.equal(koreaIso("2026-12-31T15:30:00Z"), "2027-01-01T00:30:00+09:00");
});
