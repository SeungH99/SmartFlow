/**
 * 서체 세 개를 next/font/local로 싣는다. 파일 출처와 라이선스는 ./fonts/README.md에 있다.
 * next/font는 컴파일러가 이 호출을 처리하므로 모듈 최상위에서만 부르고,
 * vitest 컴포넌트 테스트에서는 이 파일을 import하지 않는다.
 *
 * variable 이름은 tokens.css의 --font-sans, --font-mono가 읽는 이름과 같아야 한다.
 */
import localFont from "next/font/local";

// 라틴 본문. 가변 서체(wght 400..700)라 파일 하나로 굵기 400과 500을 모두 그린다.
export const familjenGrotesk = localFont({
  src: "./fonts/FamiljenGrotesk-Variable.woff2",
  weight: "400 700",
  variable: "--font-familjen-grotesk",
});

// 라틴 고정폭(수량, ID, 코드). 굵기 400과 500 두 파일이다.
// adjustFontFallback을 끈다. 기본값(Arial)은 비례폭 대체 서체를 스택 맨 앞에 끼워 넣어, 서체가 로드되기 전에
// 고정폭 글자가 비례폭으로 그려진다. 끄면 --font-mono 스택의 고정폭 대체(ui-monospace 등)가 먼저 쓰인다.
export const ibmPlexMono = localFont({
  src: [
    { path: "./fonts/IBMPlexMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/IBMPlexMono-Medium.woff2", weight: "500", style: "normal" },
  ],
  adjustFontFallback: false,
  variable: "--font-ibm-plex-mono",
});

// 한글 담당. 2MB 가변 서체라 preload하지 않는다(로그인 첫 로드를 막지 않기 위해).
// 처음 방문에서는 한글이 시스템 서체로 먼저 그려졌다가 바뀐다(display: swap).
export const pretendard = localFont({
  src: "./fonts/PretendardVariable.woff2",
  weight: "45 920",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  variable: "--font-pretendard",
});
