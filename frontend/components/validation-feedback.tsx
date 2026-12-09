"use client";

import { useCallback, useState } from "react";

// 브라우저 쪽 필수 입력 검증이 실패했을 때의 반응(DESIGN 폼 검증 문구, Decisions 145, 146).
//   포커스  옮기지 않는다. 포커스는 누른 버튼에 그대로 있다. SKU 칸이 비어도 선택 목록은 열리지 않는다.
//   알림    aria-live="assertive" 영역이 오류 문구를 한 번 읽는다. 같은 문구로 다시 실패해도 읽도록 실패마다 새 노드를 넣는다.
//   흔들림  막힌 칸이 한 번 흔들린다(motion-shake). 실패할 때마다 처음부터 다시 시작한다. reduced-motion에서는 CSS가 흔들지 않는다.
// 서버가 400으로 돌려준 오류는 이 파일을 쓰지 않는다. 그쪽은 첫 오류 칸으로 포커스를 옮기는 기존 규칙이다.

// 흔들 자리. 입력 칸을 감싸는 요소에 data-shake를 달면 그 요소가 흔들리고, 없으면 입력 자체가 흔들린다.
// (SKU 칸의 아이콘과 수량의 "개"는 입력 밖에 겹쳐 있어서 입력만 흔들면 따로 논다.)
export function shakeFields(ids: readonly string[]) {
  for (const id of ids) {
    const field = document.getElementById(id);
    if (!field) continue;
    const target = field.closest<HTMLElement>("[data-shake]") ?? field;
    // 클래스를 떼고 레이아웃을 읽어 애니메이션을 끊은 뒤 다시 붙여야 같은 칸이 연달아 실패해도 처음부터 흔들린다.
    target.classList.remove("motion-shake");
    void target.offsetWidth;
    target.classList.add("motion-shake");
  }
}

export type Announcement = { message: string; token: number };
export type ValidationFeedback = ReturnType<typeof useValidationFeedback>;

// 실패 알림 영역. 항상 그려 둔다(처음부터 있는 영역이어야 보조 기술이 바뀐 내용을 읽는다).
export function ValidationLive({ announcement }: { announcement: Announcement }) {
  return (
    <p aria-live="assertive" aria-atomic="true" data-slot="validation-live" className="sr-only">
      {announcement.message && <span key={announcement.token}>{announcement.message}</span>}
    </p>
  );
}

// fail(message, ids): 알림 문구를 바꾸고(실패마다 새 노드) 막힌 칸을 흔든다. clear(): 다음 제출이 검증을 통과했을 때 문구를 비운다.
export function useValidationFeedback() {
  const [announcement, setAnnouncement] = useState<Announcement>({ message: "", token: 0 });
  const fail = useCallback((message: string, ids: readonly string[]) => {
    setAnnouncement((previous) => ({ message, token: previous.token + 1 }));
    shakeFields(ids);
  }, []);
  const clear = useCallback(() => {
    setAnnouncement((previous) => (previous.message === "" ? previous : { message: "", token: previous.token }));
  }, []);
  return { announcement, fail, clear };
}
