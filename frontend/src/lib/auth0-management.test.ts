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

test("lists registered users, merges roles, and caches M2M token + role IDs", async () => {
  let tokenCalls = 0;
  let rolesCalls = 0;
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (url === "https://tenant.example.auth0.com/oauth/token") {
      tokenCalls += 1;
      return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
    }
    if (url === "https://tenant.example.auth0.com/api/v2/roles") {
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

  await listRegisteredUsers();
  expect(tokenCalls).toBe(1);
  expect(rolesCalls).toBe(1);
});

test("assigns and removes Staff role and rejects invalid user IDs", async () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.endsWith("/oauth/token")) {
      return jsonResponse({ access_token: "mgmt-token", expires_in: 3600 });
    }
    if (url.endsWith("/api/v2/roles")) {
      return jsonResponse([{ id: "rol_staff", name: "Staff" }]);
    }
    if (url.endsWith("/api/v2/roles/rol_staff/users")) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  await assignStaffRole("google-oauth2|2");
  await removeStaffRole("google-oauth2|2");

  const roleMutations = calls.filter((c) => c.url.endsWith("/roles/rol_staff/users"));
  expect(roleMutations).toEqual([
    {
      url: "https://tenant.example.auth0.com/api/v2/roles/rol_staff/users",
      method: "POST",
      body: JSON.stringify({ users: ["google-oauth2|2"] }),
    },
    {
      url: "https://tenant.example.auth0.com/api/v2/roles/rol_staff/users",
      method: "DELETE",
      body: JSON.stringify({ users: ["google-oauth2|2"] }),
    },
  ]);

  await expect(assignStaffRole("   ")).rejects.toBeInstanceOf(ManagementApiError);
});
