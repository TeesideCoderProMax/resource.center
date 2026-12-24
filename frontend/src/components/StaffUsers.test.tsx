import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { StaffUsers } from "./StaffUsers";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("renders users, filters, assigns and removes Staff role, and protects self", async () => {
  let users = [
    {
      userId: "auth0|staff-1",
      email: "staff@campus.test",
      name: "Campus Staff",
      roles: ["staff"],
      createdAt: "2026-11-01T10:00:00Z",
      lastLogin: "2026-12-11T10:00:00Z",
      loginsCount: 8,
    },
    {
      userId: "google-oauth2|student-1",
      email: "afonso.caboz@gmail.com",
      name: "Afonso Caboz",
      roles: ["student"],
      createdAt: "2026-12-11T14:04:00Z",
      lastLogin: "2026-12-11T14:04:00Z",
      loginsCount: 1,
    },
  ];

  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/staff/users" && method === "GET") {
      return new Response(JSON.stringify({ users, currentUserSub: "auth0|staff-1" }), { status: 200 });
    }
    if (url === `/api/staff/users/${encodeURIComponent("google-oauth2|student-1")}/roles` && method === "POST") {
      users = users.map((u) => (u.userId === "google-oauth2|student-1" ? { ...u, roles: ["staff", "student"] } : u));
      return new Response(JSON.stringify({ ok: true, assigned: true }), { status: 200 });
    }
    if (url === `/api/staff/users/${encodeURIComponent("google-oauth2|student-1")}/roles` && method === "DELETE") {
      users = users.map((u) => (u.userId === "google-oauth2|student-1" ? { ...u, roles: ["student"] } : u));
      return new Response(JSON.stringify({ ok: true, assigned: false }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "NotFound", message: "not found" }), { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);

  const { container } = render(<StaffUsers />);

  expect(await screen.findByText("Afonso Caboz")).toBeInTheDocument();
  expect(container.querySelector(".wrap")).toBeNull();
  expect(container.querySelector("nav.crumbs")).not.toBeNull();
  expect(screen.getByRole("button", { name: "You" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Assign Staff" }));
  expect(await screen.findByText(/Assigned Staff role to afonso.caboz@gmail.com/)).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Remove Staff" })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Remove Staff" }));
  expect(await screen.findByText(/Removed Staff role from afonso.caboz@gmail.com/)).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Assign Staff" })).toBeInTheDocument();
});

test("shows upstream Management API error banner and distinct load-failure state", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: "AuthUnavailable",
          message: "Auth0 Management API request failed (HTTP 400: invalid_query_string).",
        }),
        { status: 502, headers: { "content-type": "application/json" } },
      ),
    ),
  );

  render(<StaffUsers />);

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Auth0 Management API request failed (HTTP 400: invalid_query_string).",
  );
  expect(screen.getByText("Registered users could not be loaded. Use Refresh to try again.")).toBeInTheDocument();
  expect(screen.queryByText("No registered users match your filter.")).toBeNull();
});
