"use client";

import { subjectParticle } from "@/lib/korean";
import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import { DialogBody, DialogFooter, DialogHeader } from "./ui/dialog";

// 입력 이탈 가드(DESIGN Dialog 입력 폐기 확인, SB-09-1, Rulings G9, G10).
// 저장하지 않은 입력이 있을 때(dirty) 화면을 떠나는 길 네 가지를 막고 확인 대화상자를 연다.
//   1. 화면 안 링크 클릭(내비 항목, 돌아가기 링크 등). 화면 이동은 전체 문서 이동이라 라우터 훅으로 막을 수 없어 클릭을 가로챈다.
//   2. 조직 전환 버튼(data-org-switch를 단 링크). 본문이 다르고, 전환 뒤 이전 조직의 화면 데이터를 지운다.
//   3. 브라우저 뒤로 가기. 입력이 생기면 같은 주소의 기록 하나(센티널)를 쌓아 두고, 뒤로 가면 센티널이 빠진 것을 알아채 다시 쌓고 묻는다.
//   4. 탭 닫기와 새로고침. 브라우저 기본 경고(beforeunload)만 쓴다.
// 입력이 없으면 아무것도 하지 않는다(리스너도 달지 않는다).
// summary는 「사라지는 것」이다(예: 「이 주문 초안의 수정 내용(품목 3개)」, 「입력 중인 입고(TWL-4080-GY · 120개)」).
// 조사 「이/가」는 summary에서 고른다(lib/korean.ts의 subjectParticle, 2026-12-08 결정): 끝의 괄호 앞 낱말의 마지막 한글 음절 받침으로
// 정한다. 「…수정 내용(품목 3개)」는 이, 「…입고(TWL-4080-GY · 120개)」는 가다.
export { subjectParticle };

// 저장이 끝나 화면이 스스로 다음 화면으로 가는 길. 쌓아 둔 센티널이 현재 기록이면 먼저 뒤로 가서 걷어 낸 뒤 이동한다.
// 그러지 않으면 새 화면에서 뒤로 갈 때 폼이 센티널 기록으로 한 번 더 나타난다. popstate가 오지 않으면 400ms 뒤에 이동한다.
export function leaveTo(href: string) {
  if (!window.history.state?.smartflowDirtyGuard) {
    window.location.assign(href);
    return;
  }
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    window.removeEventListener("popstate", go);
    window.location.assign(href);
  };
  window.addEventListener("popstate", go);
  window.setTimeout(go, 400);
  window.history.back();
}

type Pending =
  | { kind: "link"; element: HTMLAnchorElement; orgSwitch: boolean }
  | { kind: "back" };

// leaving: the screen is about to move on by itself (a saved form goes to the next screen). The guard then asks nothing, shows no
// browser warning and leaves its history entry alone, so the move is the only navigation in flight.
type Props = { dirty: boolean; summary: string; leaving?: boolean };

const sentinel = { smartflowDirtyGuard: true };

function isPlainLeftClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

// 같은 문서 안에서 머무는 링크(해시만 다른 링크, 새 탭, 다운로드)는 이탈이 아니다.
function leavesPage(anchor: HTMLAnchorElement) {
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#")) return false;
  const next = new URL(anchor.href, window.location.href);
  if (next.origin !== window.location.origin) return true;
  return !(next.pathname === window.location.pathname && next.search === window.location.search && next.hash !== "");
}

export function DirtyGuard({ dirty, summary, leaving: movingOn = false }: Props) {
  const [pending, setPending] = useState<Pending | null>(null);
  // 닫히는 동안에도 같은 문구와 같은 링크를 보인다(닫힘 모션 중에 글이 바뀌지 않게 한다).
  const shown = useRef<Pending | null>(null);
  if (pending) shown.current = pending;
  // 확인을 거쳤거나 이동을 시작했다. 다시 가로채지 않고 beforeunload 경고도 내지 않는다.
  const leaving = useRef(false);
  const pushed = useRef(false);

  // Declared before the effect below: in the commit where the screen starts its own move, this runs first.
  useEffect(() => {
    if (movingOn) leaving.current = true;
  }, [movingOn]);

  useEffect(() => {
    if (!dirty) {
      // 입력이 없어졌다(저장했거나 비웠다). 쌓아 둔 센티널이 현재 기록이면 걷어 낸다. 뒤로 가기가 한 번에 돌아가게 한다.
      if (pushed.current) {
        pushed.current = false;
        if (!leaving.current && window.history.state?.smartflowDirtyGuard) window.history.back();
      }
      return;
    }

    function onClick(event: MouseEvent) {
      if (leaving.current || event.defaultPrevented || !isPlainLeftClick(event)) return;
      const anchor = event.target instanceof Element ? event.target.closest("a") : null;
      if (!anchor || !leavesPage(anchor)) return;
      event.preventDefault();
      event.stopPropagation();
      setPending({ kind: "link", element: anchor, orgSwitch: anchor.hasAttribute("data-org-switch") });
    }

    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (leaving.current) return;
      event.preventDefault();
      // 오래된 브라우저는 returnValue가 있어야 경고를 낸다.
      event.returnValue = "";
    }

    function onPopState() {
      if (leaving.current || !pushed.current) return;
      // 센티널이 빠졌다: 뒤로 갔다. 같은 주소에 센티널을 다시 쌓아 화면에 머물고 묻는다.
      window.history.pushState(sentinel, "");
      setPending({ kind: "back" });
    }

    // 이동을 시작한 화면(leaving)은 센티널을 새로 쌓지 않는다.
    if (!pushed.current && !leaving.current) {
      window.history.pushState(sentinel, "");
      pushed.current = true;
    }
    // 캡처 단계다. 앞서 달린 React의 onClick(예: 조직 전환의 캐시 정리)보다 먼저 막는다.
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("popstate", onPopState);
    };
  }, [dirty]);

  function discard() {
    const current = pending;
    if (!current) return;
    leaving.current = true;
    setPending(null);
    if (current.kind === "link") {
      // 눌렀던 링크를 다시 누른다. 가드는 leaving이라 지나가고 링크의 동작(조직 전환의 캐시 정리, 이동)이 그대로 일어난다.
      current.element.click();
    } else {
      // 센티널과 원래 기록, 두 칸을 건너 그 앞의 기록으로 간다.
      window.history.go(-2);
    }
  }

  const link = shown.current?.kind === "link" ? shown.current : null;
  const description = link?.orgSwitch
    ? `조직 선택으로 이동하면 ${summary}${subjectParticle(summary)} 사라집니다. 이전 조직의 화면 데이터도 모두 지웁니다.`
    : `이 화면을 떠나면 ${summary}${subjectParticle(summary)} 사라집니다.`;

  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) setPending(null); }}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // 계속 편집: 입력과 포커스를 되돌린다(누른 링크, 조직 전환 버튼). 링크가 없으면 Radix 기본을 따른다.
          if (leaving.current || !link?.element.isConnected) return;
          event.preventDefault();
          link.element.focus();
        }}
      >
        <DialogHeader>
          <AlertDialogTitle>저장하지 않은 입력을 버릴까요?</AlertDialogTitle>
        </DialogHeader>
        <DialogBody>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </DialogBody>
        <DialogFooter>
          <AlertDialogCancel>계속 편집</AlertDialogCancel>
          <AlertDialogAction variant="danger" onClick={discard}>입력 버리고 이동</AlertDialogAction>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
