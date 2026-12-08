import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { maxMarkedRows, useRowMarks } from "./row-mark";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

test("a marked row carries the row-mark class for 1.6 seconds, then it is gone", () => {
  const { result } = renderHook(() => useRowMarks());
  expect(result.current.rowProps("a")).toEqual({});
  act(() => void result.current.mark(["a"]));
  expect(result.current.isMarked("a")).toBe(true);
  expect(result.current.rowProps("a")).toEqual({ className: "row-mark", "data-row-mark": "" });
  expect(result.current.isMarked("b")).toBe(false);
  wait(1599);
  expect(result.current.isMarked("a")).toBe(true);
  wait(1);
  expect(result.current.isMarked("a")).toBe(false);
  expect(result.current.rowProps("a")).toEqual({});
});

test("five rows are marked together", () => {
  const { result } = renderHook(() => useRowMarks());
  let accepted = false;
  act(() => void (accepted = result.current.mark(["a", "b", "c", "d", "e"])));
  expect(accepted).toBe(true);
  expect(maxMarkedRows).toBe(5);
  for (const id of ["a", "b", "c", "d", "e"]) expect(result.current.isMarked(id)).toBe(true);
});

test("six rows or more are not marked at all", () => {
  const { result } = renderHook(() => useRowMarks());
  let accepted = true;
  act(() => void (accepted = result.current.mark(["a", "b", "c", "d", "e", "f"])));
  expect(accepted).toBe(false);
  for (const id of ["a", "b", "c", "d", "e", "f"]) expect(result.current.isMarked(id)).toBe(false);
});

test("the same row twice in one call counts once", () => {
  const { result } = renderHook(() => useRowMarks());
  act(() => void result.current.mark(["a", "a", "a", "a", "a", "a"]));
  expect(result.current.isMarked("a")).toBe(true);
});

test("never more than five rows are marked at one time: a call that would pass five marks none of its rows", () => {
  const { result } = renderHook(() => useRowMarks());
  act(() => void result.current.mark(["a", "b", "c", "d"]));
  let accepted = true;
  act(() => void (accepted = result.current.mark(["e", "f"])));
  expect(accepted).toBe(false);
  expect(result.current.isMarked("e")).toBe(false);
  expect(result.current.isMarked("f")).toBe(false);
  expect(result.current.isMarked("a")).toBe(true);
  act(() => void (accepted = result.current.mark(["e"])));
  expect(accepted).toBe(true);
});

test("no ids marks nothing", () => {
  const { result } = renderHook(() => useRowMarks());
  let accepted = true;
  act(() => void (accepted = result.current.mark([])));
  expect(accepted).toBe(false);
});

test("marking a marked row again holds it a full 1.6 seconds from now", () => {
  const { result } = renderHook(() => useRowMarks());
  act(() => void result.current.mark(["a"]));
  wait(1000);
  act(() => void result.current.mark(["a"]));
  wait(1599);
  expect(result.current.isMarked("a")).toBe(true);
  wait(1);
  expect(result.current.isMarked("a")).toBe(false);
});

test("a row can be marked again after it has faded", () => {
  const { result } = renderHook(() => useRowMarks());
  act(() => void result.current.mark(["a"]));
  wait(1600);
  act(() => void result.current.mark(["a"]));
  expect(result.current.isMarked("a")).toBe(true);
});

test("on unmount the timers are cleared", () => {
  const { result, unmount } = renderHook(() => useRowMarks());
  act(() => void result.current.mark(["a"]));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
