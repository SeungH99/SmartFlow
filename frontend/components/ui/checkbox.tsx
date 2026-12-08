"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

// DESIGN 체크박스(DS .sf-check): 네이티브 input이다. 스페이스로 켜고 끄며 이름은 라벨이나 aria-label이 준다.
// 면과 표시는 globals.css의 checkbox-box가 그린다(강조색이 아니라 text-strong 면). 포커스 링은 키보드 포커스에서만 보인다.
// `indeterminate`는 일부만 골랐다는 모양이다. DOM 속성이라 속성으로 못 주고 효과에서 켠다. 클릭하면 브라우저가 이 상태를 끈다.
// 네이티브 input이라 보조 기술은 indeterminate를 mixed로 읽는다. aria-checked를 따로 달지 않는다.
// 누르는 칸은 16px 상자를 감싼 라벨이다. 표 안에서는 36px 정사각형이라 터치와 포인터 모두 상자보다 넓다.
type CheckboxProps = Omit<ComponentProps<"input">, "type" | "ref"> & {
  indeterminate?: boolean;
  // 상자를 감싼 라벨의 클래스(누르는 칸의 크기).
  boxClassName?: string;
};

function Checkbox({ indeterminate = false, className, boxClassName, ...props }: CheckboxProps) {
  const input = useRef<HTMLInputElement>(null);
  // 제어되는 값이 바뀔 때마다 다시 맞춘다: 클릭이 끈 indeterminate를 다음 그림에서 되살린다.
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  });
  return (
    <label data-slot="checkbox" className={cn("inline-flex size-9 cursor-pointer items-center justify-center", boxClassName)}>
      <input
        ref={input}
        type="checkbox"
        className={cn("checkbox-box focus-visible:focus-ring", className)}
        {...props}
      />
    </label>
  );
}

export { Checkbox };
