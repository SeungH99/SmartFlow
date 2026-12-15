// 화면 응답의 Content-Security-Policy를 만든다. proxy.ts가 요청마다 nonce를 만들어 이 함수에 넘긴다.
// CSP를 nginx가 아니라 Next.js가 붙이는 까닭: Next의 인라인 스크립트에 요청마다 다른 nonce가 필요하다(Next.js 문서 "Content Security Policy").
export function buildCsp(nonce: string, { development = false }: { development?: boolean } = {}): string {
  const directives = [
    "default-src 'self'",
    // 'strict-dynamic'은 nonce를 가진 스크립트가 불러오는 스크립트를 믿는다. 'self'는 이를 모르는 낡은 브라우저의 대비이고 strict-dynamic을 아는 브라우저는 무시한다.
    // 개발에서만 React가 서버 오류 스택을 되살리는 데 eval을 쓰므로 'unsafe-eval'을 더한다. 운영에는 없다.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    // style-src에는 nonce를 두지 않는다. nonce가 있으면 브라우저가 'unsafe-inline'을 무시한다. React의 style 속성(그래프 크기, 막대 너비 등)과
    // Radix가 넣는 <style>이 인라인 스타일이라 'unsafe-inline'이 필요하다. 스크립트가 아니므로 위험은 스크립트 실행보다 작다(deploy/README.md "알려진 한계").
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    // upgrade-insecure-requests는 두지 않는다. 로컬 스택과 E2E가 127.0.0.1에서 평문 http로 돈다.
  ];
  return directives.join("; ");
}

// 요청마다 새 nonce를 만든다. 추측할 수 없는 16바이트 난수를 base64로 쓴다.
export function createNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
