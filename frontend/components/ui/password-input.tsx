"use client";

import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Icon } from "@/components/icon";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Input } from "./input";

type PasswordInputProps = Omit<ComponentProps<"input">, "type"> & {
  // 보이는지를 바깥에서 정한다. 주지 않으면 스스로 기억한다.
  // 폼이 비밀번호를 지울 때 다시 가리려면 이 값으로 되돌린다.
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
};

// SB ERP-S01 4번: 입력 오른쪽에 ghost 아이콘 버튼을 둔다(간격 4px). 입력 안에 겹치지 않는다.
// 토글의 라벨은 "비밀번호 보기"로 두고 상태는 aria-pressed만 전한다(2026-12-06 사용자 결정).
// 라벨까지 바꾸면 스크린리더가 상태를 두 번 읽는다.
function PasswordInput({ visible, onVisibleChange, className, ...props }: PasswordInputProps) {
  const [remembered, setRemembered] = useState(false);
  const shown = visible ?? remembered;

  function toggle() {
    if (visible === undefined) setRemembered(!shown);
    onVisibleChange?.(!shown);
  }

  return (
    <div data-slot="password-input" className="flex items-center gap-1">
      <Input {...props} type={shown ? "text" : "password"} className={cn("min-w-0 flex-1", className)} />
      <Button variant="ghost" size="icon" aria-label="비밀번호 보기" aria-pressed={shown} onClick={toggle}>
        <Icon icon={shown ? EyeOff : Eye} />
      </Button>
    </div>
  );
}

export { PasswordInput };
