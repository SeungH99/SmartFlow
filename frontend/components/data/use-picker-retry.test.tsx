import { act, renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { usePickerRetry } from "./use-picker-retry";

// 이슈 #88 검토 2: 재시도의 "이 답은 화면에 있는 보기의 답인가" 판정은 끝난 시점의 보기 문자열 비교가 아니라 누를 때마다 다른 표식이다.
// 보기가 A에서 B로 갔다 A로 돌아와도(A→B→A) 앞서 누른 키보드 재시도가 나중에 끝나며 포커스를 가져오면 안 된다.

type Result = { isError: boolean };
const keyboardPress = { detail: 0 } as ReactMouseEvent;

let input: HTMLInputElement;

beforeEach(() => {
  input = document.createElement("input");
  document.body.append(input);
});

afterEach(() => {
  input.remove();
});

type Props = { viewKey: string; failed: boolean; data?: object };

function setup(initial: Props) {
  let resolveRefetch: (result: Result) => void = () => {};
  const refetch = vi.fn(
    () =>
      new Promise<Result>((resolve) => {
        resolveRefetch = resolve;
      }),
  );
  const announce = vi.fn();
  const searchRef = { current: input };
  const hook = renderHook(
    (props: Props) =>
      usePickerRetry({
        query: { data: props.data, isPlaceholderData: false, fetchStatus: "idle", refetch },
        viewKey: props.viewKey,
        failed: props.failed,
        searchRef,
        announce,
        errorTitle: "실패",
        afterPress: () => {},
      }),
    { initialProps: initial },
  );
  return { hook, announce, resolve: (result: Result) => resolveRefetch(result) };
}

describe("usePickerRetry", () => {
  test("키보드 재시도가 같은 보기에서 성공하면 포커스가 버튼과 함께 사라질 때 검색 입력으로 간다", async () => {
    const { hook, resolve } = setup({ viewKey: "A", failed: true });
    act(() => hook.result.current.retry(keyboardPress));
    await act(async () => resolve({ isError: false }));
    hook.rerender({ viewKey: "A", failed: false, data: {} });
    expect(document.activeElement).toBe(input);
  });

  test("A에서 누른 키보드 재시도가 A→B→A로 돌아온 뒤 끝나도 포커스를 가져오지 않는다", async () => {
    const { hook, announce, resolve } = setup({ viewKey: "A", failed: true });
    act(() => hook.result.current.retry(keyboardPress));
    hook.rerender({ viewKey: "B", failed: false });
    hook.rerender({ viewKey: "A", failed: true });
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => resolve({ isError: false }));
    hook.rerender({ viewKey: "A", failed: false, data: {} });
    expect(document.activeElement).toBe(document.body);
    expect(announce).not.toHaveBeenCalled();
  });
});
