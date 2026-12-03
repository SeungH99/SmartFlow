export type Role = "ADMIN" | "SALES" | "WAREHOUSE";

export type Organization = {
  id: string;
  name: string;
  role: Role;
};

export type SessionResult =
  | { status: "active"; organizations: Organization[] }
  | { status: "signed-out" | "unavailable" };

type AuthResult = "ok" | "signed-out" | "csrf" | "invalid" | "unavailable";
type AuthOptions = { origin?: string; cookie?: string };
type Endpoint = "session" | "csrf" | "login" | "logout";

export const roleLabels: Record<Role, string> = {
  ADMIN: "관리자",
  SALES: "영업",
  WAREHOUSE: "창고",
};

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

function authFetch(endpoint: Endpoint, origin?: string, request: RequestInit = {}) {
  const path = `/api/v1/auth/${endpoint}/`;
  return fetch(origin ? new URL(path, origin) : path, {
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    ...request,
  });
}

async function authProblem(response: Response): Promise<AuthResult> {
  const problem: unknown = await response.json().catch(() => null);
  if (!isRecord(problem)) return "unavailable";
  if (response.status === 403 && problem.code === "AUTH_REQUIRED") return "signed-out";
  if (response.status === 403 && problem.code === "CSRF_FAILED") return "csrf";
  if (response.status === 400 && problem.code === "INVALID_INPUT") return "invalid";
  return "unavailable";
}

export async function readSession({ origin, cookie }: AuthOptions = {}): Promise<SessionResult> {
  try {
    const response = await authFetch("session", origin, {
      headers: cookie ? { Cookie: cookie } : undefined,
    });
    if (response.status === 200) {
      const data: unknown = await response.json();
      if (isRecord(data) && Array.isArray(data.organizations) && data.organizations.every(isOrganization)) {
        const organizations = data.organizations.map(({ id, name, role }) => ({ id, name, role }));
        return { status: "active", organizations };
      }
    } else if (await authProblem(response) === "signed-out") {
      return { status: "signed-out" };
    }
  } catch {
    // A disconnected or invalid session endpoint cannot establish membership.
  }
  return { status: "unavailable" };
}

async function writeAuth(endpoint: "login" | "logout", origin?: string, body?: string): Promise<AuthResult> {
  try {
    const csrf = await authFetch("csrf", origin);
    if (!csrf.ok) return "unavailable";

    const data: unknown = await csrf.json();
    if (!isRecord(data) || typeof data.csrf_token !== "string" || !data.csrf_token) return "unavailable";

    const headers = new Headers({ "X-CSRFToken": data.csrf_token });
    if (body) headers.set("Content-Type", "application/json");

    const response = await authFetch(endpoint, origin, { method: "POST", headers, body });
    if (response.status === (endpoint === "login" ? 200 : 204)) return "ok";
    return await authProblem(response);
  } catch {
    return "unavailable";
  }
}

export function login(username: string, password: string, origin?: string) {
  return writeAuth("login", origin, JSON.stringify({ username, password }));
}

export function logout(origin?: string) {
  return writeAuth("logout", origin);
}
