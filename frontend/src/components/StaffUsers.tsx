"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiClientError, errorMessage, fmt } from "@/lib/api-client";
import type { ManagedUser } from "@/lib/auth0-management";
import type { ApiError } from "@/lib/loan";
import { Icon } from "./Icon";
import { errorNotice, Notice, type NoticeValue } from "./Notice";
import { StaffSidebar } from "./StaffSidebar";

type RoleFilter = "ALL" | "STAFF" | "STUDENT";

async function staffUsersFetch<T>(url: string, method: "GET" | "POST" | "DELETE" = "GET"): Promise<T> {
  const res = await fetch(url, { method, cache: "no-store" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = data as Partial<ApiError> | null;
    const correlationId = res.headers.get("x-correlation-id") ?? err?.correlationId ?? null;
    const message = err?.error === "AuthUnavailable" && err.message ? err.message : errorMessage(res.status, err);
    throw new ApiClientError(message, res.status, err?.error, correlationId);
  }
  return data as T;
}

export function StaffUsers() {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [currentUserSub, setCurrentUserSub] = useState<string | null>(null);
  const [error, setError] = useState<NoticeValue>(null);
  const [notice, setNotice] = useState<NoticeValue>(null);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("ALL");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await staffUsersFetch<{ users: ManagedUser[]; currentUserSub: string | null }>("/api/staff/users");
      setUsers(data.users);
      setCurrentUserSub(data.currentUserSub);
      setError(null);
    } catch (e) {
      setError(errorNotice(e, "/staff/users"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    if (!users) return [];
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter === "STAFF" && !u.roles.includes("staff")) return false;
      if (roleFilter === "STUDENT" && !u.roles.includes("student")) return false;
      if (!q) return true;
      return u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q);
    });
  }, [users, query, roleFilter]);

  async function toggleStaff(user: ManagedUser, assign: boolean) {
    setBusyId(user.userId);
    setNotice(null);
    try {
      await staffUsersFetch(`/api/staff/users/${encodeURIComponent(user.userId)}/roles`, assign ? "POST" : "DELETE");
      setNotice({
        kind: "ok",
        text: assign
          ? `Assigned Staff role to ${user.email || user.name}. They will see staff access on their next sign-in.`
          : `Removed Staff role from ${user.email || user.name}.`,
      });
      await load();
    } catch (e) {
      setNotice(errorNotice(e, "/staff/users"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="admin-layout">
      <StaffSidebar activePage="users" userCount={users ? users.length : undefined} />
      <div className="admin-main">
        <section aria-labelledby="users-page-h" className="page-head">
          <div>
            <nav aria-label="Breadcrumbs" className="crumbs">
              <ol>
                <li><Link href="/"><Icon name="home" size={14} /> Catalog</Link></li>
                <li><Link href="/staff/dashboard">Staff Admin</Link></li>
                <li><Link href="/staff/users" aria-current="page" className="accent">Users &amp; roles</Link></li>
              </ol>
            </nav>
            <h1 id="users-page-h">Users &amp; roles</h1>
            <p className="muted">
              New sign-ups receive the Student role automatically. Assign or remove Staff access for registered users below.
              Role changes take effect on the user&apos;s next sign-in.
            </p>
          </div>
          <div className="row-start">
            <button type="button" className="btn" onClick={() => void load()}>
              <Icon name="refresh" /> Refresh
            </button>
          </div>
        </section>

        <Notice notice={notice} />
        <Notice notice={error} />

        <section aria-labelledby="users-table-h" className="glass panel-lg">
          <div className="row row-wrap">
            <div>
              <h2 id="users-table-h" className="h-sm"><Icon name="user" /> Registered users</h2>
              <p className="muted small">Assign or remove Staff privileges for accounts registered in Auth0.</p>
            </div>
            {users && <span className="pill pill-accent">{filtered.length} of {users.length} shown</span>}
          </div>

          <div className="filters">
            <div className="grow">
              <label htmlFor="users-find" className="field-label">Find user</label>
              <input
                id="users-find"
                type="search"
                placeholder="Search by name or email..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div>
              <span className="field-label" id="users-role-filter-label">Role</span>
              <div className="row-start" role="group" aria-labelledby="users-role-filter-label">
                {(["ALL", "STAFF", "STUDENT"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className="btn"
                    aria-pressed={roleFilter === f}
                    onClick={() => setRoleFilter(f)}
                  >
                    {f === "ALL" ? "All" : f === "STAFF" ? "Staff" : "Students"}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {!users && !error ? (
            <p className="muted" role="status">Loading registered users…</p>
          ) : users === null ? (
            <p className="muted small">Registered users could not be loaded. Use Refresh to try again.</p>
          ) : filtered.length === 0 ? (
            <p className="muted small">No registered users match your filter.</p>
          ) : (
            <div className="table-wrap">
              <table aria-label="Registered users">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Roles</th>
                    <th scope="col">Last sign-in</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((u) => {
                    const hasStaff = u.roles.includes("staff");
                    const isSelf = Boolean(currentUserSub && currentUserSub === u.userId);
                    const busy = busyId === u.userId;
                    return (
                      <tr key={u.userId}>
                        <td>
                          <strong>{u.name}</strong>
                          {u.email && u.email !== u.name && <div className="small muted">{u.email}</div>}
                        </td>
                        <td>
                          <div className="pills">
                            {u.roles.length > 0 ? (
                              u.roles.map((r) => (
                                <span
                                  key={r}
                                  className={`pill ${r === "staff" ? "pill-accent" : "pill-plain"}`}
                                >
                                  {r}
                                </span>
                              ))
                            ) : (
                              <span className="pill pill-out">no role</span>
                            )}
                          </div>
                        </td>
                        <td className="small muted">{fmt(u.lastLogin)}</td>
                        <td>
                          {hasStaff ? (
                            isSelf ? (
                              <button type="button" className="btn" disabled>
                                You
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn"
                                disabled={busy}
                                onClick={() => void toggleStaff(u, false)}
                              >
                                {busy ? "Updating..." : "Remove Staff"}
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busy}
                              onClick={() => void toggleStaff(u, true)}
                            >
                              {busy ? "Updating..." : "Assign Staff"}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
