import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// E2E 공통 설정. 값은 환경 변수로 바꾸고, 없으면 로컬 Compose의 가상 데이터 기본값을 쓴다.

// 게이트웨이(Nginx) 주소. 브라우저와 API 헬퍼가 같은 오리진을 쓴다.
export const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";

// seed_demo가 고정 UUID로 만드는 가상 조직 "새봄유통"(조직 A).
export const orgAId = "a1000000-0000-4000-8000-000000000001";
// 조직 선택 화면의 두 번째 가상 조직 "한빛유통"(조직 B). 상품 CUP-200-WH는 조직 A에 없다.
export const orgBId = "b1000000-0000-4000-8000-000000000002";

// .env.example의 예제 값. CI는 .env.example을 .env로 복사하므로 같은 값이다.
const exampleDemoPassword = "SmartFlow-Local-Demo-2026";

// 가상 계정 비밀번호: E2E_DEMO_PASSWORD, DEMO_PASSWORD, 저장소 루트 .env의 DEMO_PASSWORD, 예제 값 순서로 읽는다.
// 테스트는 프런트엔드 폴더(frontend/)에서 실행하므로 루트 .env는 한 단계 위다.
function readDemoPassword(): string {
  const fromEnv = process.env.E2E_DEMO_PASSWORD ?? process.env.DEMO_PASSWORD;
  if (fromEnv) return fromEnv;
  const envFile = path.resolve(process.cwd(), "..", ".env");
  if (existsSync(envFile)) {
    // CRLF 파일도 읽도록 줄바꿈을 먼저 통일한다.
    for (const line of readFileSync(envFile, "utf8").replace(/\r\n/g, "\n").split("\n")) {
      const match = /^DEMO_PASSWORD=(.*)$/.exec(line);
      if (match?.[1]) return match[1].trim();
    }
  }
  return exampleDemoPassword;
}

export const demoPassword = readDemoPassword();

// 역할별 시드 계정(조직 A). 이름과 역할은 backend seed_demo의 DEMO_ACCOUNTS와 같다.
// multi는 두 조직에 속한 계정이다(A는 영업 담당, B는 창고 담당). 조직 전환 검증에만 쓴다.
export const accounts = {
  admin: { username: "admin-a", label: "관리자" },
  sales: { username: "sales-a", label: "영업 담당" },
  warehouse: { username: "warehouse-a", label: "창고 담당" },
  multi: { username: "multi", label: "영업 담당(A) · 창고 담당(B)" },
} as const;

export type Role = keyof typeof accounts;
