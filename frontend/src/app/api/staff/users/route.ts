import { NextResponse } from "next/server";
import { auth0 } from "@/lib/auth0";
import { listRegisteredUsers, ManagementApiError } from "@/lib/auth0-management";
import { displayRoles } from "@/lib/loan";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!auth0) {
    return NextResponse.json(
      { error: "AuthNotConfigured", message: "Sign-in is not configured on this environment." },
      { status: 503 },
    );
  }
  const session = await auth0.getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized", message: "Sign in to continue." }, { status: 401 });
  }
  let token: string;
  try {
    ({ token } = await auth0.getAccessToken());
  } catch {
    return NextResponse.json({ error: "Unauthorized", message: "Sign in to continue." }, { status: 401 });
  }
  if (!displayRoles(token).includes("staff")) {
    return NextResponse.json(
      { error: "ForbiddenRole", message: "Your role does not allow this action." },
      { status: 403 },
    );
  }

  try {
    const users = await listRegisteredUsers();
    return NextResponse.json(
      { users, currentUserSub: session.user.sub ?? null },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    if (e instanceof ManagementApiError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "AuthUnavailable", message: "Could not load registered users." },
      { status: 502 },
    );
  }
}
