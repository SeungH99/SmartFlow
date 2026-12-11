"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

// 선택 모달(SKU 선택, 거래처 선택)이 같이 쓰는 「다시 불러오기」 규칙 (이슈 #86, #88).
//
// TanStack Query는 데이터가 없는 쿼리를 다시 읽으면 "pending"으로 되돌려 `isError`가 false가 된다. 그래서 실패 알림과 방금 누른 버튼이
// 읽는 동안 사라지고 포커스가 대화상자 컨테이너로 떨어졌다. 이 훅은 알림과 버튼을 읽는 동안에도 남겨 둔다(aria-busy, aria-disabled).
//   - 마우스로 누르면 검색 입력으로 간다(`afterPress`가 한다).
//   - 키보드로 눌러 다시 실패하면 같은 버튼에 남고, 실패 문구를 상태 줄로 한 번 더 읽어 준다(`announce`).
//   - 키보드로 눌러 성공하면 버튼이 알림과 함께 사라지므로 포커스를 검색 입력으로 옮긴다. 화면설계서는 "알림이 사라지고 행이 나온다"까지만
//     적어 이 자리를 정하지 않았다. 마우스 누름이 이미 쓰는 자리라 가장 덜 놀랍다고 보았다. 포커스가 버튼과 함께 사라진 경우에만
//     옮기고, 그 사이 사용자가 다른 컨트롤로 옮겼으면 건드리지 않는다.
//   - 터치(pointer: coarse)는 옮기지 않는다(화면 키보드가 다시 올라오지 않게).
// `refocusSearch`는 누른 그 보기(세대)에서만 유효하다. 보기가 바뀌면 버리고, 다른 보기에서 끝난 재시도는 세우지 않는다
// (그러지 않으면 터치로 닫은 뒤의 다른 알림이 포커스를 가져간다).

type RetryQuery = {
  data: unknown;
  isPlaceholderData: boolean;
  fetchStatus: string;
  refetch: () => Promise<{ isError: boolean }>;
};

type Options = {
  query: RetryQuery;
  // 지금 보기(검색어, 필터, 쪽)를 하나의 문자열로 만든 값. 바뀌면 재시도 표식을 버린다.
  viewKey: string;
  // `query.isError && !fetching`: 이 보기의 읽기가 실패해 멈춰 있다.
  failed: boolean;
  searchRef: RefObject<HTMLInputElement | null>;
  // 키보드 재시도가 다시 실패했을 때 실패 문구를 상태 줄로 읽어 준다.
  announce: (message: string) => void;
  errorTitle: string;
  // 마우스 누름이면 검색 입력으로 포커스를 옮긴다(터치와 키보드는 옮기지 않는다).
  afterPress: (event: ReactMouseEvent) => void;
};

export function usePickerRetry({ query, viewKey, failed, searchRef, announce, errorTitle, afterPress }: Options) {
  const page = query.data;
  const placeholder = query.isPlaceholderData;
  const [retryView, setRetryView] = useState<string | null>(null);
  const retrying = retryView === viewKey;

  // 실패한 보기는 이 보기의 쪽이 올 때까지 "실패"로 남는다. 오프라인에서 다시 읽기가 멈춰도(fetchStatus "paused", 쿼리는 다시 "pending"이지만
  // 아무것도 읽지 않는다) 알림과 버튼이 사라지지 않게 한다. `keepPreviousData` 때문에 다른 보기를 읽는 쿼리는 앞 보기의 쪽을 자리표시
  // 데이터로 들고 있어 `page`가 있다. 그래서 "이 보기의 진짜 데이터가 없다"를 `page === undefined`가 아니라 `page === undefined || placeholder`로 본다
  // (아니면 오프라인 재시도에서 알림과 포커스를 가진 버튼이 사라지고 앞 검색어의 행이 새 검색어의 결과처럼 나온다).
  const [failedView, setFailedView] = useState<string | null>(null);
  useEffect(() => {
    if (failed) setFailedView(viewKey);
    else if (page !== undefined && !placeholder) setFailedView(null);
  }, [failed, page, placeholder, viewKey]);

  // 오프라인이면 읽기가 네트워크를 기다리고 약속이 끝나지 않는다. 버튼이 영원히 바쁜 채로 남으면 안 된다.
  const paused = query.fetchStatus === "paused";
  useEffect(() => {
    if (retrying && paused) setRetryView(null);
  }, [retrying, paused]);

  const alertShown = failed || retrying || (failedView === viewKey && (page === undefined || placeholder));

  // 키보드 재시도의 "이 답은 지금 화면의 보기에 대한 것인가"는 끝난 시점의 보기 문자열 비교가 아니라 세대 번호로 가린다. 보기가 바뀔 때마다
  // 세대가 올라가므로 A→B→A로 돌아와도 앞서 누른 재시도는 낡은 것이다. `retryView`와 `failedView`는 보기 문자열로 키가 걸려 있어
  // 다른 보기에서는 값이 맞지 않아 쓰이지 않으므로 보기가 바뀔 때 따로 지우지 않는다.
  const refocusSearch = useRef(false);
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
    refocusSearch.current = false;
  }, [viewKey]);

  function retry(event: ReactMouseEvent) {
    if (retrying) return;
    afterPress(event);
    // 키보드로 누른 "클릭"은 detail이 0이다.
    const fromKeyboard = event.detail === 0;
    const key = viewKey;
    const stamp = epoch.current;
    setRetryView(key);
    void query.refetch().then((result) => {
      // 그 사이 다른 검색어, 필터, 쪽으로 갔으면 이 답은 화면에 있는 것의 답이 아니다.
      if (epoch.current === stamp && fromKeyboard) {
        if (result.isError) announce(errorTitle);
        else refocusSearch.current = true;
      }
      setRetryView((current) => (current === key ? null : current));
    });
  }

  useEffect(() => {
    if (alertShown || !refocusSearch.current) return;
    refocusSearch.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute("role") === "dialog") searchRef.current?.focus({ preventScroll: true });
  }, [alertShown, searchRef]);

  return { retrying, alertShown, retry };
}
