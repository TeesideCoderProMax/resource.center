/**
 * Server-only Auth0 Management API v2 client for listing registered users and
 * managing the Staff role from the Staff Panel.
 */
export interface ManagedUser {
  userId: string;
  email: string;
  name: string;
  roles: string[];
  createdAt: string | null;
  lastLogin: string | null;
  loginsCount: number;
}

interface RawAuth0User {
  user_id?: string;
  email?: string;
  name?: string;
  created_at?: string;
  last_login?: string;
  logins_count?: number;
}

interface RawAuth0Role {
  id: string;
  name: string;
}

interface RoleIds {
  staff: string;
  student: string | null;
}

let tokenCache: { token: string; expiresAt: number } | null = null;
let roleIdsCache: RoleIds | null = null;

export function resetManagementCache() {
  tokenCache = null;
  roleIdsCache = null;
}

function managementConfig() {
  const domain = (process.env.AUTH0_DOMAIN ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const clientId = (process.env.AUTH0_CLIENT_ID ?? "").trim();
  const clientSecret = (process.env.AUTH0_CLIENT_SECRET ?? "").trim();
  return { domain, clientId, clientSecret };
}

export function isManagementConfigured(): boolean {
  const { domain, clientId, clientSecret } = managementConfig();
  return Boolean(domain && clientId && clientSecret);
}

export class ManagementApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export function validateUserId(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed || trimmed.length > 128 || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    throw new ManagementApiError("Invalid user identifier.", 400, "InvalidInput");
  }
  return trimmed;
}

async function extractAuth0ErrorDetail(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  if (!raw) return "";
  let detail = raw;
  try {
    const parsed = JSON.parse(raw) as {
      errorCode?: string;
      error?: string;
      error_description?: string;
      message?: string;
    };
    const parts = [parsed.errorCode, parsed.error, parsed.error_description ?? parsed.message].filter(
      (p): p is string => typeof p === "string" && p.trim().length > 0,
    );
    if (parts.length > 0) detail = parts.join(": ");
  } catch {
    // Non-JSON upstream response; keep sanitized snippet below.
  }
  return detail.replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ").trim().slice(0, 180);
}

async function getManagementToken(): Promise<{ domain: string; token: string }> {
  const { domain, clientId, clientSecret } = managementConfig();
  if (!domain || !clientId || !clientSecret) {
    throw new ManagementApiError("Auth0 Management API is not configured.", 503, "AuthNotConfigured");
  }
  const now = Date.now();
  if (tokenCache && tokenCache.expiresAt > now) {
    return { domain, token: tokenCache.token };
  }

  const res = await fetch(`https://${domain}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      audience: `https://${domain}/api/v2/`,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await extractAuth0ErrorDetail(res);
    console.error("[auth0-management] /oauth/token failed", { status: res.status, detail });
    throw new ManagementApiError(
      detail
        ? `Could not authenticate with Auth0 Management API (HTTP ${res.status}: ${detail}).`
        : `Could not authenticate with Auth0 Management API (HTTP ${res.status}).`,
      502,
      "AuthUnavailable",
    );
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new ManagementApiError("Auth0 Management API returned no access token.", 502, "AuthUnavailable");
  }
  const ttlMs = Math.max(30, (data.expires_in ?? 3600) - 60) * 1000;
  tokenCache = { token: data.access_token, expiresAt: now + ttlMs };
  return { domain, token: data.access_token };
}

async function mgmtFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { domain, token } = await getManagementToken();
  const res = await fetch(`https://${domain}/api/v2/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await extractAuth0ErrorDetail(res);
    console.error("[auth0-management] API request failed", {
      method: init?.method ?? "GET",
      path,
      status: res.status,
      detail,
    });
    const isNotFound = res.status === 404;
    throw new ManagementApiError(
      detail
        ? `Auth0 Management API request failed (HTTP ${res.status}: ${detail}).`
        : `Auth0 Management API request failed (HTTP ${res.status}).`,
      isNotFound ? 404 : 502,
      isNotFound ? "NotFound" : "AuthUnavailable",
    );
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

async function fetchAllPages<T>(basePath: string, perPage = 50, maxPages = 4): Promise<T[]> {
  const items: T[] = [];
  const sep = basePath.includes("?") ? "&" : "?";
  for (let page = 0; page < maxPages; page += 1) {
    const pageItems = await mgmtFetch<T[]>(`${basePath}${sep}per_page=${perPage}&page=${page}`);
    items.push(...pageItems);
    if (pageItems.length < perPage) break;
  }
  return items;
}

async function getRoleIds(): Promise<RoleIds> {
  if (roleIdsCache) return roleIdsCache;
  const roles = await mgmtFetch<RawAuth0Role[]>("roles?per_page=50");
  const staff = roles.find((r) => r.name.toLowerCase() === "staff")?.id ?? null;
  const student = roles.find((r) => r.name.toLowerCase() === "student")?.id ?? null;
  if (!staff) {
    throw new ManagementApiError("Auth0 Staff role is not configured.", 500, "AuthUnavailable");
  }
  roleIdsCache = { staff, student };
  return roleIdsCache;
}

export async function listRegisteredUsers(): Promise<ManagedUser[]> {
  const roleIds = await getRoleIds();
  const [users, staffMembers, studentMembers] = await Promise.all([
    fetchAllPages<RawAuth0User>(
      "users?sort=created_at:-1&fields=user_id,email,name,created_at,last_login,logins_count&include_fields=true&search_engine=v3",
    ),
    fetchAllPages<{ user_id: string }>(`roles/${encodeURIComponent(roleIds.staff)}/users`),
    roleIds.student
      ? fetchAllPages<{ user_id: string }>(`roles/${encodeURIComponent(roleIds.student)}/users`)
      : Promise.resolve([]),
  ]);

  const staffSet = new Set(staffMembers.map((u) => u.user_id));
  const studentSet = new Set(studentMembers.map((u) => u.user_id));

  return users
    .filter((u): u is RawAuth0User & { user_id: string } => Boolean(u.user_id))
    .map((u) => {
      const roles: string[] = [];
      if (staffSet.has(u.user_id)) roles.push("staff");
      if (studentSet.has(u.user_id)) roles.push("student");
      return {
        userId: u.user_id,
        email: u.email ?? "",
        name: u.name ?? u.email ?? u.user_id,
        roles,
        createdAt: u.created_at ?? null,
        lastLogin: u.last_login ?? null,
        loginsCount: u.logins_count ?? 0,
      };
    });
}

export async function assignStaffRole(userId: string): Promise<void> {
  const validId = validateUserId(userId);
  const roleIds = await getRoleIds();
  await mgmtFetch<void>(`users/${encodeURIComponent(validId)}/roles`, {
    method: "POST",
    body: JSON.stringify({ roles: [roleIds.staff] }),
  });
}

export async function removeStaffRole(userId: string): Promise<void> {
  const validId = validateUserId(userId);
  const roleIds = await getRoleIds();
  await mgmtFetch<void>(`users/${encodeURIComponent(validId)}/roles`, {
    method: "DELETE",
    body: JSON.stringify({ roles: [roleIds.staff] }),
  });
}
