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
  | { status: "active"; userId: string; displayName: string; organizations: Organization[] }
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

export function customersPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/customers`;
}

export function productsPath(organization: Pick<Organization, "id">): string {
  return `/o/${encodeURIComponent(organization.id)}/products`;
}

export function ordersPath(organization: Organization): string {
  const path = `/o/${encodeURIComponent(organization.id)}/orders`;
  return organization.role === "WAREHOUSE" ? `${path}?status=CONFIRMED` : path;
}

export function entryPath(organizations: Organization[]): string {
  return organizations.length === 1 ? ordersPath(organizations[0]) : "/organizations";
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

function authPath(endpoint: "session" | "login" | "logout") {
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
      return { status: "active", userId: data.user_id, displayName: data.user.display_name, organizations };
    }
  } else if (authProblem(result) === "signed-out") {
    return { status: "signed-out" };
  }
  // A disconnected or invalid session endpoint cannot establish membership.
  const requestId = result.kind === "problem" ? result.problem.requestId : undefined;
  return requestId ? { status: "unavailable", requestId } : { status: "unavailable" };
}

async function writeAuth(endpoint: "login" | "logout", origin?: string, body?: unknown): Promise<AuthResult> {
  const result = await apiWrite(authPath(endpoint), { origin, body });
  if (result.kind === "success") return result.status === (endpoint === "login" ? 200 : 204) ? "ok" : "unavailable";
  return authProblem(result);
}

export function login(username: string, password: string, origin?: string) {
  return writeAuth("login", origin, { username, password });
}

export function logout(origin?: string) {
  return writeAuth("logout", origin);
}
