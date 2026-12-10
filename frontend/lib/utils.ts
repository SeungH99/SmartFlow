import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// app/globals.css의 @theme와 @utility가 만드는 토큰 클래스의 이름이다.
// tests/design-tokens.test.mjs가 이 목록이 app/tokens.css, app/globals.css와 같은지 확인한다.
export const tokenNames = {
  color: [
    "canvas", "surface-1", "surface-2", "surface-3", "surface-4", "inverse", "scrim",
    "hairline", "panel", "control", "control-hover",
    "strong", "default", "muted", "subtle", "disabled", "on-accent", "on-inverse", "link", "link-hover",
    "accent", "accent-hover", "accent-active",
    "chart-1", "chart-2",
    "success-text", "success-bg", "success-border",
    "info-text", "info-bg", "info-border",
    "warning-text", "warning-bg", "warning-border",
    "danger-text", "danger-bg", "danger-border",
    "danger-solid", "danger-solid-hover", "danger-solid-active",
  ],
  text: [
    "page-title", "section-title", "panel-title", "body", "body-strong", "label", "caption", "button",
    "num", "num-key", "num-lg", "mono", "mono-sm", "mono-title",
  ],
  radius: ["xs", "sm", "md", "lg", "btn"],
  shadow: ["popover", "overlay"],
  container: ["dialog", "panel", "panel-narrow", "form", "items"],
  ease: ["enter", "move"],
  layer: ["sticky", "nav", "popover", "panel", "dialog", "toast"],
  duration: ["press", "hover", "control", "overlay"],
  motion: ["scrim", "dialog", "drawer-left", "drawer-right", "sheet", "popover", "toast", "shake"],
} as const;

// tailwind-merge는 모르는 text-* 클래스를 글자 색으로 본다. 글자 크기 이름을 등록하지 않으면
// cn("text-strong", "text-num-key")에서 색이 지워져 판매 가능 수량의 강조가 사라진다.
const merge = extendTailwindMerge<"motion" | "num">({
  extend: {
    theme: {
      color: [...tokenNames.color],
      text: [...tokenNames.text],
      radius: [...tokenNames.radius],
      shadow: [...tokenNames.shadow],
      container: [...tokenNames.container],
      ease: [...tokenNames.ease],
    },
    classGroups: {
      z: [{ z: [...tokenNames.layer] }],
      duration: [{ duration: [...tokenNames.duration] }],
      motion: [{ motion: [...tokenNames.motion] }],
      num: ["num"],
    },
    // num은 오른쪽 정렬을 함께 정한다. 뒤에 온 num이 앞의 text-left를 지운다(반대 방향은 지우지 않는다).
    conflictingClassGroups: {
      num: ["text-alignment"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
