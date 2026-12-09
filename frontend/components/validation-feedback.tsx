"use client";

import { useCallback, useState } from "react";

// 브라우저 쪽 필수 입력 검증이 실패했을 때의 반응(DESIGN 폼 검증 문구, Decisions 145, 146).
//   포커스  옮기지 않는다. 포커스는 누른 버튼에 그대로 있다. SKU 칸이 비어도 선택 목록은 열리지 않는다.
//   알림    aria-live="assertive" 영역이 오류 문구를 한 번 읽는다. 같은 문구로 다시 실패해도 읽도록 실패마다 새 노드를 넣는다.
//   흔들림  막힌 칸이 한 번 흔들린다(motion-shake). 실패할 때마다 처음부터 다시 시작한다. reduced-motion에서는 CSS가 흔들지 않는다.
// 서버가 400으로 돌려준 오류는 이 파일을 쓰지 않는다. 그쪽은 첫 오류 칸으로 포커스를 옮기는 기존 규칙이다.

// 흔들 자리. 입력 칸을 감싸는 요소에 data-shake를 달면 그 요소가 흔들리고, 없으면 입력 자체가 흔들린다.
// (SKU 칸의 아이콘과 수량의 "개"는 입력 밖에 겹쳐 있어서 입력만 흔들면 따로 논다. 비밀번호는 눈 모양 토글까지 함께 흔든다.)
// 흔들림이 끝나거나 취소되면 클래스를 뗀다. 클래스가 남아 있으면 display 전환이나 모션 설정을 바꿀 때 다시 재생된다.
const shaking = "motion-shake";
const stops = new WeakMap<HTMLElement, () => void>();

// 이 요소에 아직 있는 motion-shake 애니메이션. getAnimations가 없는 환경(jsdom)에서는 알 수 없으므로 null이다.
function alive(target: HTMLElement): boolean | null {
  if (typeof target.getAnimations !== "function") return null;
  return target.getAnimations().some((animation) => (animation as CSSAnimation).animationName === shaking);
}

function shake(target: HTMLElement) {
  // 이전 흔들림의 귀를 먼저 닫는다.
  stops.get(target)?.();
  // 클래스를 떼고 레이아웃을 읽어 애니메이션을 끊은 뒤 다시 붙여야 같은 칸이 연달아 실패해도 처음부터 흔들린다.
  target.classList.remove(shaking);
  void target.offsetWidth;
  target.classList.add(shaking);

  const stop = () => {
    target.removeEventListener("animationend", onEnd);
    target.removeEventListener("animationcancel", onEnd);
    target.classList.remove(shaking);
    stops.delete(target);
  };
  const onEnd = (event: Event) => {
    if (event.target !== target || (event as AnimationEvent).animationName !== shaking) return;
    // 방금 다시 시작하느라 끊은 이전 애니메이션의 취소 알림이 늦게 오는 경우다. 새 애니메이션이 돌고 있으면 클래스를 둔다.
    if (event.type === "animationcancel" && alive(target)) return;
    stop();
  };
  target.addEventListener("animationend", onEnd);
  target.addEventListener("animationcancel", onEnd);
  stops.set(target, stop);

  // reduced-motion에서는 애니메이션이 아예 시작하지 않아 끝 알림도 없다. 다음 프레임에 없으면 클래스를 뗀다.
  if (alive(target) !== null) {
    requestAnimationFrame(() => {
      if (stops.get(target) === stop && alive(target) === false) stop();
    });
  }
}

export function shakeFields(ids: readonly string[]) {
  for (const id of ids) {
    const field = document.getElementById(id);
    if (!field) continue;
    shake(field.closest<HTMLElement>("[data-shake]") ?? field);
  }
}

export type Announcement = { message: string; token: number; count: number };
export type ValidationFeedback = ReturnType<typeof useValidationFeedback>;

// 실패 알림 영역. 항상 그려 둔다(처음부터 있는 영역이어야 보조 기술이 바뀐 내용을 읽는다).
export function ValidationLive({ announcement }: { announcement: Announcement }) {
  return (
    <p aria-live="assertive" aria-atomic="true" data-slot="validation-live" className="sr-only">
      {announcement.message && <span key={announcement.token}>{announcement.message}</span>}
    </p>
  );
}

// fail(message, ids, count): 제출이 막혔다. 알림 문구를 새 노드로 바꾸고(같은 문구여도 다시 읽는다) 칸을 흔든다. count는 문제의 수다.
//   흔들 칸은 호출하는 쪽이 고른다(Decisions 146: 비어 있는 필수 칸만). 값이 있는데 틀린 칸은 테두리와 문구와 알림만 있고 흔들지 않는다.
// sync(message, count): 제출한 뒤 입력을 고치는 동안 남은 문제를 따라간다. 키를 칠 때마다 읽으면 시끄러우므로 문제의 "수"가 바뀔 때만
//   (요약이 나타나거나 늘거나 줄 때) 한 번 읽고 흔들지 않는다. 수가 같으면 문구가 바뀌어도(비어 있음에서 "0"으로) 읽지도 바꾸지도
//   않는다. fail이 방금 읽은 수와 같으면 누른 직후에 다시 읽지 않는다. 0이면 소리 없이 비운다.
// clear(): 남은 문제가 없을 때(제출이 통과했다, 수정을 취소했다, 품목을 더했다) 소리 없이 비운다.
export function useValidationFeedback() {
  const [announcement, setAnnouncement] = useState<Announcement>({ message: "", token: 0, count: 0 });
  const fail = useCallback((message: string, ids: readonly string[], count = 1) => {
    setAnnouncement((previous) => ({ message, token: previous.token + 1, count }));
    shakeFields(ids);
  }, []);
  const sync = useCallback((message: string, count: number) => {
    setAnnouncement((previous) => {
      if (count === 0 || message === "") return previous.message === "" && previous.count === 0 ? previous : { message: "", token: previous.token, count: 0 };
      if (previous.count === count) return previous;
      return { message, token: previous.token + 1, count };
    });
  }, []);
  const clear = useCallback(() => sync("", 0), [sync]);
  return { announcement, fail, sync, clear };
}
