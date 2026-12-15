import { apiFetch, apiWrite, type ApiResult } from "./api.ts";

export type Role = "ADMIN" | "SALES" | "WAREHOUSE";

export type Organization = {
  id: string;
  name: string;
  role: Role;
};

export type SessionResult =
  // userId is the server's stable user identifier (user_id). It scopes the stored write requests.
  // displayName is user.display_name, the name the user menu shows.
  // mustChangePassword: 임시 비밀번호로 들어온 사용자다. 서버가 다른 API를 막으므로 화면은 /password로 보낸다(1.0 기능 5).
  // inactiveOrganizationIds: 이 사용자의 소속이 꺼진 조직의 id. organizations에는 없고, 그 조직 주소는 404가 아니라
  // 「이 조직에 접근할 수 없습니다」다.
  | {
    status: "active";
    userId: string;
    displayName: string;
    mustChangePassword: boolean;
    organizations: Organization[];
    inactiveOrganizationIds: string[];
  }
  | { status: "signed-out" }
  // requestId는 서버가 오류 본문에 담아 준 값이다. 연결 실패처럼 서버가 답하지 못한 경우에는 없다.
  | { status: "unavailable"; requestId?: string };

type AuthResult = "ok" | "signed-out" | "csrf" | "invalid" | "unavailable";
type AuthOptions = { origin?: string; cookie?: string };

export const roleLabels: Record<Role, string> = {
  ADMIN: "관리자",
  SALES: "영업 담당",
  WAREHOUSE: "창고 담당",
};

// 입고 등록은 관리자와 창고 담당만 한다(화면정의서, SB-09-3 403 ROLE_REQUIRED).
export function canRegisterReceipt(role: Role): boolean {
  return role === "ADMIN" || role === "WAREHOUSE";
}

// 상품 등록·수정·사용 안 함은 관리자만 한다(1.0 계획 2절, 화면정의서 ERP-S10).
// 1.0 기능 3: stock adjustment is for the same two roles as the receipt (the server checks again).
export function canAdjustStock(role: Role): boolean {
  return role === "ADMIN" || role === "WAREHOUSE";
}

export function canManageProducts(role: Role): boolean {
  return role === "ADMIN";
}

// 거래처 등록·수정·사용 안 함은 관리자와 영업 담당이 한다(1.0 계획 4절, 화면정의서 ERP-S11). 서버가 같은 역할로 한 번 더 막는다.
export function canManageCustomers(role: Role): boolean {
  return role === "ADMIN" || role === "SALES";
}

// 2.0 I-6: 공급처와 발주의 쓰기(공급처 등록·수정, 발주 작성·확정·취소·잔량 종료)는 입고 담당과 같은 관리자와 창고 담당이 한다(2.0 계획 1-H).
// 영업 담당은 읽기만 한다(항목은 보이고 쓰기 버튼이 없다). 서버가 같은 역할로 한 번 더 막는다.
export function canWritePurchasing(role: Role): boolean {
  return role === "ADMIN" || role === "WAREHOUSE";
}

// 발주 승인, 반려와 승인 기준 금액을 바꾸는 쓰기는 관리자만이다(2.0 I-8, 서버가 ROLE_REQUIRED로 막는다).
export function canApprovePurchasing(role: Role): boolean {
  return role === "ADMIN";
}

// 구성원 관리(구성원 추가, 역할 변경, 비활성, 비밀번호 재설정)는 관리자만 한다(1.0 계획 5절). 서버가 같은 역할로 한 번 더 막는다.
export function canManageMembers(role: Role): boolean {
  return role === "ADMIN";
}

export function membersPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/members`;
}

// 임시 비밀번호 사용자가 바꾸기 전까지 쓰는 유일한 화면(ERP-S13).
export const passwordPath = "/password";

export function customersPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/customers`;
}

export function suppliersPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/suppliers`;
}

export function purchaseOrdersPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/purchase-orders`;
}

export function productsPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/products`;
}

// 1.0 기능 6: 로그인과 조직 선택 뒤의 첫 화면은 모든 역할이 대시보드다(DESIGN Decisions 152, 역할별 착지를 대체).
export function dashboardPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/dashboard`;
}

export function ordersPath(organization: Organization): string {
  const path = `/o/${encodeURIComponent(organization.id)}/orders`;
  // WAREHOUSE opens on 출고 대기: confirmed and partly shipped orders (2.0 I-4, E2-10).
  return organization.role === "WAREHOUSE" ? `${path}?status=CONFIRMED,PARTIALLY_SHIPPED` : path;
}

export function entryPath(organizations: Organization[]): string {
  return organizations.length === 1 ? dashboardPath(organizations[0]) : "/organizations";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOrganization(value: unknown): value is Organization {
  return isRecord(value) &&
    typeof value.id === "string" && /^[\w-]+$/.test(value.id) &&
    typeof value.name === "string" &&
    typeof value.role === "string" && Object.hasOwn(roleLabels, value.role);
}

function authPath(endpoint: "session" | "login" | "logout" | "password") {
  return `/api/v1/auth/${endpoint}/`;
}

function authProblem(result: ApiResult): AuthResult {
  if (result.kind !== "problem") return "unavailable";
  const { code, status } = result.problem;
  if (status === 403 && code === "AUTH_REQUIRED") return "signed-out";
  if (status === 403 && code === "CSRF_FAILED") return "csrf";
  if (status === 400 && code === "INVALID_INPUT") return "invalid";
  return "unavailable";
}

export async function readSession({ origin, cookie }: AuthOptions = {}): Promise<SessionResult> {
  const result = await apiFetch(authPath("session"), {
    origin,
    headers: cookie ? { Cookie: cookie } : undefined,
  });
  if (result.kind === "success") {
    const { status, data } = result;
    // A session without a usable user_id cannot scope stored writes, and one without user.display_name
    // has no name for the user menu. Both count as unavailable.
    if (status === 200 && isRecord(data) && typeof data.user_id === "string" && data.user_id !== "" &&
        isRecord(data.user) && typeof data.user.display_name === "string" && data.user.display_name !== "" &&
        Array.isArray(data.organizations) && data.organizations.every(isOrganization)) {
      const organizations = data.organizations.map(({ id, name, role }) => ({ id, name, role }));
      // 두 필드가 없는 응답(옛 서버)은 평소 사용자로 본다. 있는데 모양이 틀리면 세션을 믿지 않는다.
      const flag = data.must_change_password;
      const inactive = data.inactive_organization_ids;
      if ((flag === undefined || typeof flag === "boolean") &&
          (inactive === undefined || (Array.isArray(inactive) && inactive.every((id) => typeof id === "string")))) {
        return {
          status: "active",
          userId: data.user_id,
          displayName: data.user.display_name,
          mustChangePassword: flag === true,
          organizations,
          inactiveOrganizationIds: inactive ?? [],
        };
      }
    }
  } else if (authProblem(result) === "signed-out") {
    return { status: "signed-out" };
  }
  // A disconnected or invalid session endpoint cannot establish membership.
  const requestId = result.kind === "problem" ? result.problem.requestId : undefined;
  return requestId ? { status: "unavailable", requestId } : { status: "unavailable" };
}

function authOutcome(endpoint: "login" | "logout", result: ApiResult): AuthResult {
  if (result.kind === "success") return result.status === (endpoint === "login" ? 200 : 204) ? "ok" : "unavailable";
  return authProblem(result);
}

// 게이트웨이가 로그인 경로의 요청 제한에서 내는 429(RATE_LIMITED)다. 비밀번호가 틀린 것이 아니므로 인증 실패와 따로 둔다.
// detail과 recovery는 서버가 사람이 읽도록 쓴 문구이고 화면이 그대로 보인다. 본문이 모양을 지키지 않으면 없다.
export type LoginRateLimited = { kind: "rate-limited"; title?: string; detail?: string; recovery?: string };

export async function login(username: string, password: string, origin?: string): Promise<AuthResult | LoginRateLimited> {
  const result = await apiWrite(authPath("login"), { origin, body: { username, password } });
  if (result.kind === "problem" && result.problem.status === 429 && result.problem.code === "RATE_LIMITED") {
    const { title, detail, recovery } = result.problem;
    return { kind: "rate-limited", ...(title ? { title } : {}), ...(detail ? { detail } : {}), ...(recovery ? { recovery } : {}) };
  }
  return authOutcome("login", result);
}

export async function logout(origin?: string): Promise<AuthResult> {
  return authOutcome("logout", await apiWrite(authPath("logout"), { origin }));
}

// ERP-S13: 현재 비밀번호와 새 비밀번호를 보낸다. 비밀번호는 쓰기 보관(useWrite, localStorage)에 넣지 않으므로 이 함수가 apiWrite를 직접 부른다.
export type PasswordChangeResult =
  | { kind: "ok" }
  // 서버가 현재 비밀번호를 거절했다(400 INVALID_CURRENT_PASSWORD).
  | { kind: "wrong-current"; requestId?: string }
  // 새 비밀번호가 규칙에 맞지 않는다(400 INVALID_INPUT). message는 서버의 문구다.
  | { kind: "invalid"; message: string; requestId?: string }
  | { kind: "signed-out" }
  // 공개 데모 계정은 비밀번호를 바꿀 수 없다(403 DEMO_ACCOUNT_PROTECTED). message는 서버의 문구다.
  | { kind: "protected"; message: string }
  | { kind: "csrf" }
  // 보내지 못했다(CSRF를 받지 못함). 바뀌지 않았다.
  | { kind: "not-sent" }
  // 응답이 없다. 바뀌었는지 모른다.
  | { kind: "unavailable"; requestId?: string };

export async function changePassword(currentPassword: string, newPassword: string): Promise<PasswordChangeResult> {
  const result = await apiWrite(authPath("password"), { body: { current_password: currentPassword, new_password: newPassword } });
  if (result.kind === "success") return result.status === 204 ? { kind: "ok" } : { kind: "unavailable" };
  if (result.kind === "not-sent" || result.kind === "aborted") return { kind: "not-sent" };
  if (result.kind === "unavailable") return { kind: "unavailable" };
  const { code, status, requestId } = result.problem;
  const meta = requestId ? { requestId } : {};
  if (status === 400 && code === "INVALID_CURRENT_PASSWORD") return { kind: "wrong-current", ...meta };
  if (status === 400 && result.problem.code === "INVALID_INPUT") {
    const message = result.problem.errors.find((error) => error.field === "/new_password")?.message;
    return message ? { kind: "invalid", message, ...meta } : { kind: "unavailable", ...meta };
  }
  if (status === 403 && code === "AUTH_REQUIRED") return { kind: "signed-out" };
  if (status === 403 && code === "CSRF_FAILED") return { kind: "csrf" };
  if (status === 403 && code === "DEMO_ACCOUNT_PROTECTED") {
    return { kind: "protected", message: result.problem.detail ?? "공개 데모 계정은 바꿀 수 없습니다." };
  }
  return { kind: "unavailable", ...meta };
}
