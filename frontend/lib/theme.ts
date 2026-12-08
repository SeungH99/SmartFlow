// 테마 저장(open-items T17 R2, 외부 검토 9번). 고른 테마는 쿠키 `theme`에 1년 동안 두고 Next 서버의 응답(Set-Cookie)이 쓰고 지운다.
// 브라우저 스크립트(document.cookie)가 쓴 쿠키는 Safari가 7일로 줄이기 때문이다.
// 이 파일은 순수한 값과 함수만 둔다(node --test와 서버, 브라우저가 모두 가져다 쓴다).

export const themeCookieName = "theme";
export const themeCookieMaxAge = 60 * 60 * 24 * 365;
// 쿠키 이전의 저장소 키(localStorage). 사용자 메뉴가 한 번 옮기고 지운다.
export const legacyThemeStorageKey = "smartflow-theme";

// 메뉴의 선택지다(Decisions 64, 112, 132). "system"은 쿠키가 없는 상태다.
export const themeChoices = [
  { value: "system", label: "시스템" },
  { value: "dark", label: "다크" },
  { value: "light", label: "라이트" },
] as const;

export type ThemeChoice = (typeof themeChoices)[number]["value"];
// 쿠키에 저장하는 값이자 <html data-theme>의 값이다.
export type StoredTheme = Exclude<ThemeChoice, "system">;

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return themeChoices.some((choice) => choice.value === value);
}

// 쿠키 값에서 <html>에 붙일 data-theme 값을 구한다. light와 dark만 인정하고, 없거나 다른 값이면 undefined(속성 없음 = 시스템)다.
export function themeFromCookie(value: string | undefined): StoredTheme | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}

export function choiceFromCookie(value: string | undefined): ThemeChoice {
  return themeFromCookie(value) ?? "system";
}

// 쿠키의 속성이다. HttpOnly는 서버만 읽으므로 둔다. Secure는 운영(HTTPS)에서만 둔다:
// 로컬 Compose도 NODE_ENV=production이지만 http로 열므로, 게이트웨이가 X-Forwarded-Proto: http로 알려 주면 뺀다.
// 헤더가 없으면(직접 접속) 운영에서는 Secure다.
export function themeCookieOptions({ production, forwardedProto }: { production: boolean; forwardedProto: string | null }) {
  return {
    maxAge: themeCookieMaxAge,
    path: "/",
    sameSite: "lax" as const,
    httpOnly: true,
    secure: production && forwardedProto?.split(",")[0].trim().toLowerCase() !== "http",
  };
}
