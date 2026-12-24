import { NextRequest, NextResponse } from "next/server";
import { sameOrigin } from "@/lib/bff";
import { POLICY_UPDATED, PRE_REGISTER_COOKIE } from "@/lib/privacy";
import {
  createPreRegisterCookieValue,
  isSecureCookie,
  PRE_REGISTER_MAX_AGE_SECONDS,
  signingSecret,
} from "@/lib/privacy-server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!sameOrigin("POST", req.headers.get("origin"), process.env.APP_BASE_URL ?? "")) {
    return NextResponse.json(
      { error: "CrossOriginRejected", message: "Request origin is not allowed." },
      { status: 403 },
    );
  }
  const secret = signingSecret();
  if (!secret) {
    return NextResponse.json(
      { error: "AuthNotConfigured", message: "Sign-in is not configured on this environment." },
      { status: 503 },
    );
  }

  const body = (await req.json().catch(() => null)) as { accepted?: unknown } | null;
  if (body?.accepted !== true) {
    return NextResponse.json(
      { error: "PolicyAcceptanceRequired", message: "Accept the Data Privacy Policy to continue." },
      { status: 400 },
    );
  }

  const res = NextResponse.json(
    { ok: true, version: POLICY_UPDATED },
    { headers: { "cache-control": "no-store" } },
  );
  res.cookies.set(PRE_REGISTER_COOKIE, createPreRegisterCookieValue(secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookie(),
    path: "/",
    maxAge: PRE_REGISTER_MAX_AGE_SECONDS,
  });
  return res;
}
