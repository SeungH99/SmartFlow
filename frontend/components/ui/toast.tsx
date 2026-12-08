"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Icon } from "@/components/icon";

// DESIGN Toast(SB-09-5): 복사 확인과 보기 동작 확인(이력 더 불러옴, 필터 초기화 뒤의 건수, 목록 다시 읽음)에만 쓴다.
// 쓰기 결과(성공, 실패, 미확정)는 토스트로 보이지 않는다. InlineAlert가 알린다(Decisions 65).
// - 한 번에 1개다. 새 것이 이전 것을 바꾸고, 바뀔 때는 글만 투명도로 바뀐다. 4초(--hold-toast)를 처음부터 새로 센다.
// - 4초는 진입이 끝난 때부터 센다. 마우스가 올라가 있거나 포커스가 있으면 멈추고, 떠나면 남은 시간부터 이어 센다.
//   나가는 도중에 마우스가 올라오면 되돌아오고, 마우스가 나가면 바로 나간다(Decisions 100).
// - 포커스를 옮기지 않는다. role="status"는 처음부터 DOM에 있는 자리(viewport)에 두어 새 글이 읽힌다.
//   같은 문구를 숨긴 상태 영역에 또 넣지 않는다(두 번 읽힌다).
// - 진입과 퇴장은 motion-toast(아래 8px와 투명도, dur-control)다. 시간은 토큰이라 reduced-motion에서는 0ms로 끝난다.
type ToastApi = (message: string) => void;

const ToastContext = createContext<ToastApi | null>(null);

// 토스트를 띄운다. 같은 화면 안의 상태 변화 확인에만 쓴다.
export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

// 토큰의 시간을 ms로 읽는다. 빌드가 "4000ms"를 "4s"로, "200ms"를 ".2s"로 줄여 쓰므로 단위를 가려 읽는다.
// 읽지 못하면 기본값이다(DESIGN 토큰: dur-control 200ms, hold-toast 4000ms).
export function parseDuration(raw: string, fallback: number): number {
  const match = /^\s*(-?\d*\.?\d+)\s*(ms|s)?\s*$/.exec(raw);
  if (!match) return fallback;
  const value = parseFloat(match[1]);
  return match[2] === "s" ? value * 1000 : value;
}

function tokenMs(name: string, fallback: number): number {
  return parseDuration(getComputedStyle(document.documentElement).getPropertyValue(name), fallback);
}

type Visible = { id: number; message: string; phase: "open" | "closing" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState<Visible | null>(null);
  // 콜백이 화면 상태를 읽도록 ref에 둔다(콜백을 안정적으로 유지한다).
  const visibleRef = useRef<Visible | null>(null);
  const counter = useRef(0);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 남은 시간과 그 시간을 센 시작 시각.
  const remaining = useRef(0);
  const startedAt = useRef(0);
  const hovered = useRef(false);
  const focused = useRef(false);
  // 나가는 도중에 되돌아왔다. 멈춤이 풀리면 남은 시간을 세지 않고 바로 나간다.
  const leaveOnRelease = useRef(false);

  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  const clearTimers = useCallback(() => {
    clearTimeout(holdTimer.current);
    clearTimeout(exitTimer.current);
  }, []);

  const startExit = useCallback(() => {
    clearTimers();
    setVisible((current) => (current ? { ...current, phase: "closing" } : current));
    exitTimer.current = setTimeout(() => setVisible(null), tokenMs("--dur-control", 200));
  }, [clearTimers]);

  const startHold = useCallback((ms: number) => {
    clearTimeout(holdTimer.current);
    remaining.current = ms;
    startedAt.current = Date.now();
    holdTimer.current = setTimeout(startExit, ms);
  }, [startExit]);

  const pause = useCallback(() => {
    const current = visibleRef.current;
    if (current?.phase === "closing") {
      clearTimeout(exitTimer.current);
      leaveOnRelease.current = true;
      visibleRef.current = { ...current, phase: "open" };
      setVisible(visibleRef.current);
      return;
    }
    clearTimeout(holdTimer.current);
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
  }, []);

  const release = useCallback(() => {
    if (hovered.current || focused.current) return;
    if (leaveOnRelease.current) {
      leaveOnRelease.current = false;
      startExit();
      return;
    }
    if (visibleRef.current) startHold(remaining.current);
  }, [startExit, startHold]);

  const show = useCallback<ToastApi>((message) => {
    clearTimers();
    leaveOnRelease.current = false;
    const replacing = visibleRef.current !== null;
    const next: Visible = { id: ++counter.current, message, phase: "open" };
    visibleRef.current = next;
    setVisible(next);
    // 처음 뜨는 토스트는 진입이 끝난 뒤부터 센다. 바뀌는 토스트는 움직이지 않으므로 바로 센다.
    const hold = tokenMs("--hold-toast", 4000);
    startHold(replacing ? hold : hold + tokenMs("--dur-control", 200));
    // 이미 마우스가 올라와 있거나 포커스가 있으면 멈춘 채 시작한다.
    if (hovered.current || focused.current) pause();
  }, [clearTimers, startHold, pause]);

  useEffect(() => clearTimers, [clearTimers]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div role="status" data-slot="toast-viewport" className="toast-viewport">
        {visible && (
          <div
            data-slot="toast"
            data-state={visible.phase === "closing" ? "closed" : "open"}
            onMouseEnter={() => {
              hovered.current = true;
              pause();
            }}
            onMouseLeave={() => {
              hovered.current = false;
              release();
            }}
            onFocusCapture={() => {
              focused.current = true;
              pause();
            }}
            onBlurCapture={() => {
              focused.current = false;
              release();
            }}
            className="pointer-events-auto inline-flex min-h-9 max-w-full items-center gap-2 rounded-md border border-panel bg-surface-3 px-4 py-2 text-body text-strong shadow-popover motion-toast"
          >
            <Icon icon={Check} />
            {/* 글만 투명도로 바뀐다: 새 토스트가 바꿀 때 글 요소만 다시 만들어 진입 투명도를 건다. */}
            <span key={visible.id} className="page-enter min-w-0">{visible.message}</span>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}
