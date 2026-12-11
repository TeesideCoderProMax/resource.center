import { NextRequest, NextResponse } from "next/server";
import { auth0 } from "@/lib/auth0";
import { assignStaffRole, ManagementApiError, removeStaffRole } from "@/lib/auth0-management";
import { sameOrigin } from "@/lib/bff";
import { displayRoles } from "@/lib/loan";

export const dynamic = "force-dynamic";

async function authorizeStaff(req: NextRequest) {
  if (!sameOrigin(req.method, req.headers.get("origin"), process.env.APP_BASE_URL ?? "")) {
    return {
      error: NextResponse.json(
        { error: "CrossOriginRejected", message: "Request origin is not allowed." },
        { status: 403 },
      ),
    };
  }
  if (!auth0) {
    return {
      error: NextResponse.json(
        { error: "AuthNotConfigured", message: "Sign-in is not configured on this environment." },
        { status: 503 },
      ),
    };
  }
  const session = await auth0.getSession();
  if (!session) {
    return {
      error: NextResponse.json({ error: "Unauthorized", message: "Sign in to continue." }, { status: 401 }),
    };
  }
  let token: string;
  try {
    ({ token } = await auth0.getAccessToken());
  } catch {
    return {
      error: NextResponse.json({ error: "Unauthorized", message: "Sign in to continue." }, { status: 401 }),
    };
  }
  if (!displayRoles(token).includes("staff")) {
    return {
      error: NextResponse.json(
        { error: "ForbiddenRole", message: "Your role does not allow this action." },
        { status: 403 },
      ),
    };
  }
  return { session };
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const auth = await authorizeStaff(req);
  if ("error" in auth) return auth.error;

  const userId = decodeURIComponent((await ctx.params).userId);
  try {
    await assignStaffRole(userId);
    return NextResponse.json(
      { ok: true, userId, role: "staff", assigned: true },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    if (e instanceof ManagementApiError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "AuthUnavailable", message: "Could not assign the staff role." },
      { status: 502 },
    );
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  const auth = await authorizeStaff(req);
  if ("error" in auth) return auth.error;

  const userId = decodeURIComponent((await ctx.params).userId);
  if (auth.session.user.sub && auth.session.user.sub === userId) {
    return NextResponse.json(
      { error: "InvalidInput", message: "You cannot remove your own staff role." },
      { status: 400 },
    );
  }

  try {
    await removeStaffRole(userId);
    return NextResponse.json(
      { ok: true, userId, role: "staff", assigned: false },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    if (e instanceof ManagementApiError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "AuthUnavailable", message: "Could not remove the staff role." },
      { status: 502 },
    );
  }
}
