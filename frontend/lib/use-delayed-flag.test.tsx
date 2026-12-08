import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { skeletonDelayMs, useDelayedFlag } from "./use-delayed-flag";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

test("the default delay is 300ms", () => {
  expect(skeletonDelayMs).toBe(300);
});

test("not yet at 299ms, on at 300ms", () => {
  const { result } = renderHook(() => useDelayedFlag(true));
  expect(result.current).toBe(false);
  wait(299);
  expect(result.current).toBe(false);
  wait(1);
  expect(result.current).toBe(true);
});

test("never on while the request is not running", () => {
  const { result } = renderHook(() => useDelayedFlag(false));
  wait(5000);
  expect(result.current).toBe(false);
});

test("a request that ends before 300ms never turns it on", () => {
  const { result, rerender } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
  wait(250);
  rerender({ active: false });
  wait(1000);
  expect(result.current).toBe(false);
});

test("it drops in the render where the request ends", () => {
  const { result, rerender } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
  wait(300);
  expect(result.current).toBe(true);
  rerender({ active: false });
  expect(result.current).toBe(false);
});

test("the next request counts from zero, not from the one before", () => {
  const { result, rerender } = renderHook(({ active }) => useDelayedFlag(active), { initialProps: { active: true } });
  wait(250);
  rerender({ active: false });
  rerender({ active: true });
  wait(299);
  expect(result.current).toBe(false);
  wait(1);
  expect(result.current).toBe(true);
});

test("the delay can be given", () => {
  const { result } = renderHook(() => useDelayedFlag(true, 1000));
  wait(999);
  expect(result.current).toBe(false);
  wait(1);
  expect(result.current).toBe(true);
});
