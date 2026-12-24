import { NextRequest, NextResponse } from "next/server";
import { auth0 } from "@/lib/auth0";
import { sameOrigin } from "@/lib/bff";
import { POLICY_ACK_COOKIE, POLICY_UPDATED, PRE_REGISTER_COOKIE } from "@/lib/privacy";
import {
  createPolicyAckCookieValue,
  isSecureCookie,
  POLICY_ACK_MAX_AGE_SECONDS,
  signingSecret,
  verifyPreRegisterCookieValue,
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
  if (!auth0 || !secret) {
    return NextResponse.json(
      { error: "AuthNotConfigured", message: "Sign-in is not configured on this environment." },
      { status: 503 },
    );
  }

  const session = await auth0.getSession();
  const sub = session?.user.sub;
  if (!sub) {
    return NextResponse.json(
      { error: "Unauthorized", message: "Sign in to continue." },
      { status: 401 },
    );
  }

  const body = (await req.json().catch(() => null)) as {
    accepted?: unknown;
    mode?: unknown;
  } | null;

  if (body?.mode === "promote") {
    if (!verifyPreRegisterCookieValue(req.cookies.get(PRE_REGISTER_COOKIE)?.value, secret)) {
      return NextResponse.json(
        {
          error: "PreRegisterConsentMissing",
          message: "No valid pre-registration policy acceptance was found.",
        },
        { status: 400 },
      );
    }
  } else if (body?.accepted !== true) {
    return NextResponse.json(
      { error: "PolicyAcceptanceRequired", message: "Accept the Data Privacy Policy to continue." },
      { status: 400 },
    );
  }

  const acceptedAt = new Date().toISOString();
  const secure = isSecureCookie();
  const res = NextResponse.json(
    { ok: true, version: POLICY_UPDATED, acceptedAt },
    { headers: { "cache-control": "no-store" } },
  );
  res.cookies.set(POLICY_ACK_COOKIE, createPolicyAckCookieValue(sub, acceptedAt, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: POLICY_ACK_MAX_AGE_SECONDS,
  });
  res.cookies.set(PRE_REGISTER_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
  return res;
}
