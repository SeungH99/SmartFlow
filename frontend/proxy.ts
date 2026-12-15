import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, createNonce } from "@/lib/csp";

// 화면 응답마다 새 nonce를 만들어 CSP를 요청 헤더와 응답 헤더에 둔다(Next.js 문서 "Content Security Policy").
// Next는 렌더링할 때 요청 헤더의 CSP에서 nonce를 읽어 프레임워크와 페이지 스크립트에 붙인다.
// 앱의 화면은 모두 쿠키를 읽어 요청마다 그려지므로(app/layout.tsx) nonce가 붙는다. 정적으로 미리 그린 화면은 nonce를 받지 못한다.
// Next가 빌드할 때 만들어 두는 500 화면(_global-error)이 그렇다. 고정 문구만 보이고 스크립트는 막힌다.
export function proxy(request: NextRequest) {
  const csp = buildCsp(createNonce(), { development: process.env.NODE_ENV === "development" });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // API(/api), 정적 파일, 이미지 최적화, favicon과 상태 검사(/healthz)는 화면이 아니라 CSP가 필요 없다.
      source: "/((?!api|healthz|_next/static|_next/image|favicon.ico).*)",
      // next/link의 미리 가져오기 요청에는 붙이지 않는다.
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
