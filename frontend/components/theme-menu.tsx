"use client";

import { createContext, startTransition, useContext, useOptimistic, type ReactNode } from "react";
import { Contrast } from "lucide-react";
import { Icon } from "@/components/icon";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu";
import { setTheme } from "@/lib/theme-actions";
import { isThemeChoice, themeChoices, type ThemeChoice } from "@/lib/theme";

// 테마 선택(DESIGN UserMenu, SB-09-5). 값의 기준은 서버가 그린 <html data-theme>(쿠키 theme)이다.
// 루트 레이아웃이 그 값을 ThemeProvider에 넘기므로 서버 첫 그리기와 하이드레이션이 같은 값을 본다(체크 표시가 어긋나지 않는다).
// 고르는 상태(optimistic)는 Provider 하나가 가지므로 사용자 메뉴, 테마 버튼, 내비의 세 사용자 메뉴가 같은 값을 본다.
type ThemeState = { theme: ThemeChoice; choose: (value: string) => void };

function applyAttribute(choice: ThemeChoice) {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

// 속성을 바로 바꾸고(전체 새로고침 없음, 전환 모션 없음) 서버 액션이 쿠키를 쓴다. 액션이 실패하면 속성을 서버 값으로 되돌린다.
async function commit(choice: ThemeChoice, served: ThemeChoice) {
  applyAttribute(choice);
  try {
    await setTheme(choice);
  } catch {
    applyAttribute(served);
  }
}

// Provider 밖(테스트)에서도 고를 수는 있다. 서버 값은 시스템으로 본다.
const ThemeContext = createContext<ThemeState>({ theme: "system", choose: (value) => { if (isThemeChoice(value)) void commit(value, "system"); } });

export function ThemeProvider({ value, children }: { value: ThemeChoice; children: ReactNode }) {
  const [theme, setOptimistic] = useOptimistic(value);
  function choose(next: string) {
    if (!isThemeChoice(next) || next === theme) return;
    // 서버가 새로 그린 값이 오면 그 값이 기준이 되고, 액션이 실패하면 서버 값으로 돌아간다.
    startTransition(async () => {
      setOptimistic(next);
      await commit(next, value);
    });
  }
  return <ThemeContext value={{ theme, choose }}>{children}</ThemeContext>;
}

// [고른 값, 고르는 함수].
export function useThemeChoice(): [ThemeChoice, (value: string) => void] {
  const { theme, choose } = useContext(ThemeContext);
  return [theme, choose];
}

// 사용자 메뉴와 테마 아이콘 버튼 메뉴가 함께 쓰는 「테마」 머리와 세 항목이다.
export function ThemeMenuItems() {
  const [theme, choose] = useThemeChoice();
  return (
    <>
      <MenuLabel>테마</MenuLabel>
      <MenuRadioGroup value={theme} onValueChange={choose}>
        {themeChoices.map(({ value, label }) => (
          <MenuRadioItem key={value} value={value}>{label}</MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </>
  );
}

// 내비게이션이 없는 화면(로그인 ERP-S01, 조직 선택 ERP-S02)의 오른쪽 위 테마 버튼이다(Decisions 64, SB-09-5의 3번).
// ghost 아이콘 버튼이고 aria-label은 「테마: {현재 값}」, 같은 메뉴에서 테마 세 가지만 연다.
export function ThemeButton() {
  const [theme] = useThemeChoice();
  const current = themeChoices.find((choice) => choice.value === theme)?.label;
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`테마: ${current}`}>
          <Icon icon={Contrast} />
        </Button>
      </MenuTrigger>
      <MenuContent side="bottom" align="end">
        <ThemeMenuItems />
      </MenuContent>
    </Menu>
  );
}
