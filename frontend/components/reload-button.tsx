"use client";

import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";

// 같은 주소를 다시 불러오는 버튼이다. 서버가 그린 실패 화면의 [다시 시도]가 쓴다.
// href가 빈 링크는 클라이언트 렌더링에서 href 속성이 사라져 동작하지 않으므로 링크로 만들지 않는다.
export function ReloadButton({ children, ...props }: Omit<ComponentProps<typeof Button>, "onClick" | "children"> & { children: ReactNode }) {
  return <Button {...props} onClick={() => window.location.reload()}>{children}</Button>;
}
