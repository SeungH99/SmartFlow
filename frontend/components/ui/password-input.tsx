"use client";

import { useState, type ComponentProps } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Icon } from "@/components/icon";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Input } from "./input";

type PasswordInputProps = Omit<ComponentProps<"input">, "type"> & {
  // 보이는지를 바깥에서 정한다. 주지 않으면 스스로 기억한다.
  // 폼이 비밀번호를 지우거나 제출할 때 다시 가리려면 이 값으로 되돌린다.
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
};

// DESIGN Decisions 34(2026-12-06 사용자 결정, SB ERP-S01 4번): 입력 오른쪽 바깥에 ghost 아이콘 버튼을 둔다(간격 4px).
// 토글의 라벨은 "비밀번호 보기"로 두고 상태는 aria-pressed만 전한다. 라벨까지 바꾸면 스크린리더가 상태를 두 번 읽는다.
function PasswordInput({ visible, onVisibleChange, className, disabled, ...props }: PasswordInputProps) {
  const [remembered, setRemembered] = useState(false);
  const shown = visible ?? remembered;

  function toggle() {
    if (visible === undefined) setRemembered(!shown);
    onVisibleChange?.(!shown);
  }

  return (
    <div data-slot="password-input" data-shake className="flex items-center gap-1">
      {/* 보이는 동안에는 type="text"다. 브라우저와 확장이 일반 글처럼 고치거나 맞춤법 서버로 보내지 않게 세 속성을 고정한다. */}
      <Input
        {...props}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        type={shown ? "text" : "password"}
        className={cn("min-w-0 flex-1", className)}
      />
      {/* 잠긴 입력의 값은 토글로도 드러내지 않는다. */}
      <Button variant="ghost" size="icon" aria-label="비밀번호 보기" aria-pressed={shown} disabled={disabled} onClick={toggle}>
        <Icon icon={shown ? EyeOff : Eye} />
      </Button>
    </div>
  );
}

export { PasswordInput };
