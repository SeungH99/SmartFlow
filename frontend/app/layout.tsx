import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/theme-menu";
import { choiceFromCookie, themeCookieName, themeFromCookie } from "@/lib/theme";
import { familjenGrotesk, ibmPlexMono, pretendard } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "SmartFlow ERP", template: "%s · SmartFlow ERP" },
};

const fontVariables = [familjenGrotesk.variable, ibmPlexMono.variable, pretendard.variable].join(" ");

// 테마는 쿠키 theme(light, dark)를 서버에서 읽어 첫 바이트부터 <html data-theme>에 둔다(인라인 스크립트 없음, open-items T17 R2).
// 쿠키가 없거나 다른 값이면 속성이 없고, tokens.css의 prefers-color-scheme 규칙이 기기 설정을 따른다(시스템).
// 쿠키를 읽으므로 모든 화면이 요청마다 그려진다(이미 세션 쿠키를 읽는 화면이 대부분이다).
export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const stored = (await cookies()).get(themeCookieName)?.value;
  return (
    <html lang="ko" className={fontVariables} data-theme={themeFromCookie(stored)}>
      <body>
        <ThemeProvider value={choiceFromCookie(stored)}>{children}</ThemeProvider>
      </body>
    </html>
  );
}
