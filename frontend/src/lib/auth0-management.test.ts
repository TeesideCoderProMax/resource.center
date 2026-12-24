import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  assignStaffRole,
  listRegisteredUsers,
  ManagementApiError,
  removeStaffRole,
  resetManagementCache,
} from "./auth0-management";

const envBackup = {
  AUTH0_DOMAIN: process.env.AUTH0_DOMAIN,
  AUTH0_CLIENT_ID: process.env.AUTH0_CLIENT_ID,
  AUTH0_CLIENT_SECRET: process.env.AUTH0_CLIENT_SECRET,
};

beforeEach(() => {
  resetManagementCache();
  process.env.AUTH0_DOMAIN = "tenant.example.auth0.com";
  process.env.AUTH0_CLIENT_ID = "client-123";
  process.env.AUTH0_CLIENT_SECRET = "secret-456";
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env.AUTH0_DOMAIN = envBackup.AUTH0_DOMAIN;
  process.env.AUTH0_CLIENT_ID = envBackup.AUTH0_CLIENT_ID;
  process.env.AUTH0_CLIENT_SECRET = envBackup.AUTH0_CLIENT_SECRET;
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("lists registered users, merges roles, paginates without fields on role members, and caches M2M token + role IDs", async () => {
  let tokenCalls = 0;
  let rolesCalls = 0;
  const requestedUrls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url === "https://tenant.example.auth0.com/oauth/token") {
      tokenCalls += 1;
      return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
    }
    if (url === "https://tenant.example.auth0.com/api/v2/roles?per_page=50") {
      rolesCalls += 1;
      return jsonResponse([
        { id: "rol_staff", name: "Staff" },
        { id: "rol_student", name: "Student" },
      ]);
    }
    if (url.startsWith("https://tenant.example.auth0.com/api/v2/users?")) {
      return jsonResponse([
        { user_id: "auth0|1", email: "staff@campus.test", name: "Staff User", logins_count: 5 },
        { user_id: "google-oauth2|2", email: "student@campus.test", name: "Student User", logins_count: 1 },
      ]);
    }
    if (url.startsWith("https://tenant.example.auth0.com/api/v2/roles/rol_staff/users")) {
      return jsonResponse([{ user_id: "auth0|1" }]);
    }
    if (url.startsWith("https://tenant.example.auth0.com/api/v2/roles/rol_student/users")) {
      return jsonResponse([{ user_id: "google-oauth2|2" }]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  const users = await listRegisteredUsers();
  expect(users).toEqual([
    {
      userId: "auth0|1",
      email: "staff@campus.test",
      name: "Staff User",
      roles: ["staff"],
      createdAt: null,
      lastLogin: null,
      loginsCount: 5,
    },
    {
      userId: "google-oauth2|2",
      email: "student@campus.test",
      name: "Student User",
      roles: ["student"],
      createdAt: null,
      lastLogin: null,
      loginsCount: 1,
    },
  ]);

  const usersUrl = requestedUrls.find((u) => u.includes("/api/v2/users?"))!;
  expect(usersUrl).toContain("per_page=50");
  expect(usersUrl).toContain("page=0");
  expect(usersUrl).toContain("search_engine=v3");

  const staffRoleUsersUrl = requestedUrls.find((u) => u.includes("/api/v2/roles/rol_staff/users"))!;
  expect(staffRoleUsersUrl).toContain("per_page=50");
  expect(staffRoleUsersUrl).toContain("page=0");
  expect(staffRoleUsersUrl).not.toContain("fields=");

  const studentRoleUsersUrl = requestedUrls.find((u) => u.includes("/api/v2/roles/rol_student/users"))!;
  expect(studentRoleUsersUrl).toContain("per_page=50");
  expect(studentRoleUsersUrl).toContain("page=0");
  expect(studentRoleUsersUrl).not.toContain("fields=");

  await listRegisteredUsers();
  expect(tokenCalls).toBe(1);
  expect(rolesCalls).toBe(1);
});

test("paginates users and role members across multiple pages of 50", async () => {
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url.endsWith("/oauth/token")) {
      return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
    }
    if (url.endsWith("/api/v2/roles?per_page=50")) {
      return jsonResponse([{ id: "rol_staff", name: "Staff" }]);
    }
    if (url.includes("/api/v2/users?") && url.includes("page=0")) {
      return jsonResponse(
        Array.from({ length: 50 }, (_, i) => ({ user_id: `auth0|u-${i}`, email: `u${i}@campus.test`, name: `U ${i}` })),
      );
    }
    if (url.includes("/api/v2/users?") && url.includes("page=1")) {
      return jsonResponse([{ user_id: "auth0|u-50", email: "u50@campus.test", name: "U 50" }]);
    }
    if (url.includes("/api/v2/roles/rol_staff/users") && url.includes("page=0")) {
      return jsonResponse(Array.from({ length: 50 }, (_, i) => ({ user_id: `auth0|u-${i}` })));
    }
    if (url.includes("/api/v2/roles/rol_staff/users") && url.includes("page=1")) {
      return jsonResponse([{ user_id: "auth0|u-50" }]);
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  const users = await listRegisteredUsers();
  expect(users).toHaveLength(51);
  expect(users[50]).toMatchObject({ userId: "auth0|u-50", roles: ["staff"] });
});

test("assigns and removes Staff role via /users/{id}/roles and rejects invalid user IDs", async () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.endsWith("/oauth/token")) {
      return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
    }
    if (url.endsWith("/api/v2/roles?per_page=50")) {
      return jsonResponse([{ id: "rol_staff", name: "Staff" }]);
    }
    if (url.endsWith("/api/v2/users/google-oauth2%7C2/roles")) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  await assignStaffRole("google-oauth2|2");
  await removeStaffRole("google-oauth2|2");

  const roleMutations = calls.filter((c) => c.url.includes("/api/v2/users/"));
  expect(roleMutations).toEqual([
    {
      url: "https://tenant.example.auth0.com/api/v2/users/google-oauth2%7C2/roles",
      method: "POST",
      body: JSON.stringify({ roles: ["rol_staff"] }),
    },
    {
      url: "https://tenant.example.auth0.com/api/v2/users/google-oauth2%7C2/roles",
      method: "DELETE",
      body: JSON.stringify({ roles: ["rol_staff"] }),
    },
  ]);

  await expect(assignStaffRole("   ")).rejects.toBeInstanceOf(ManagementApiError);
});

test("maps upstream Auth0 400 and 401 errors to 502 AuthUnavailable with safe detail", async () => {
  const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const status of [400, 401]) {
      resetManagementCache();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          if (url.endsWith("/oauth/token")) {
            return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
          }
          return jsonResponse(
            {
              errorCode: status === 400 ? "invalid_query_string" : "invalid_token",
              message: status === 400 ? "Additional properties not allowed: fields" : "Bad credentials",
            },
            status,
          );
        }),
      );

      const err = (await listRegisteredUsers().catch((e) => e)) as ManagementApiError;
      expect(err).toBeInstanceOf(ManagementApiError);
      expect(err.status).toBe(502);
      expect(err.code).toBe("AuthUnavailable");
      expect(err.message).toContain(`HTTP ${status}`);
    }
    expect(consoleSpy).toHaveBeenCalled();
  } finally {
    consoleSpy.mockRestore();
  }
});
