import { createHmac, timingSafeEqual } from "node:crypto";
import {
  DATA_POLICY_CLAIM,
  POLICY_ACK_COOKIE,
  POLICY_UPDATED,
  PRE_REGISTER_COOKIE,
  type ConsentRecord,
} from "./privacy";

export const PRE_REGISTER_MAX_AGE_SECONDS = 1800;
export const POLICY_ACK_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

export interface SignedInPolicyState {
  accepted: boolean;
  acceptedAt: string | null;
  hasPendingPreRegister: boolean;
}

export function signingSecret(): string {
  return (process.env.AUTH0_SECRET ?? "").trim();
}

export function isSecureCookie(): boolean {
  return (process.env.APP_BASE_URL ?? "").trim().startsWith("https://");
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function verifyToken(value: string | undefined, secret: string): string | null {
  if (!value || !secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0 || dot === value.length - 1) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  const expected = sign(payload, secret);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return payload;
}

export function createPreRegisterCookieValue(
  secret = signingSecret(),
  nowMs = Date.now(),
): string {
  const expSeconds = Math.floor(nowMs / 1000) + PRE_REGISTER_MAX_AGE_SECONDS;
  const payload = `pre|${POLICY_UPDATED}|${expSeconds}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyPreRegisterCookieValue(
  value: string | undefined,
  secret = signingSecret(),
  nowMs = Date.now(),
): boolean {
  const payload = verifyToken(value, secret);
  if (!payload) return false;
  const parts = payload.split("|");
  if (parts.length !== 3) return false;
  const [kind, version, expRaw] = parts;
  if (kind !== "pre" || version !== POLICY_UPDATED) return false;
  const exp = Number(expRaw);
  return Number.isFinite(exp) && exp * 1000 > nowMs;
}

export function createPolicyAckCookieValue(
  sub: string,
  acceptedAt = new Date().toISOString(),
  secret = signingSecret(),
): string {
  const subEncoded = Buffer.from(sub, "utf8").toString("base64url");
  const payload = `ack|${POLICY_UPDATED}|${subEncoded}|${acceptedAt}`;
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyPolicyAckCookieValue(
  value: string | undefined,
  sub: string,
  secret = signingSecret(),
): ConsentRecord | null {
  if (!sub) return null;
  const payload = verifyToken(value, secret);
  if (!payload) return null;
  const parts = payload.split("|");
  if (parts.length !== 4) return null;
  const [kind, version, subEncoded, acceptedAt] = parts;
  if (kind !== "ack" || version !== POLICY_UPDATED || !acceptedAt.trim()) return null;
  try {
    if (Buffer.from(subEncoded, "base64url").toString("utf8") !== sub) return null;
  } catch {
    return null;
  }
  return { version, acceptedAt };
}

export function hasAuth0PolicyClaim(
  user: Record<string, unknown> | undefined,
  accessToken: string | undefined,
): boolean {
  const claim = process.env.AUTH0_DATA_POLICY_CLAIM || DATA_POLICY_CLAIM;
  if (user?.[claim] === POLICY_UPDATED) return true;
  if (!accessToken) return false;
  const parts = accessToken.split(".");
  if (parts.length < 2) return false;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    return payload[claim] === POLICY_UPDATED;
  } catch {
    return false;
  }
}

export function resolveSignedInPolicyState({
  sub,
  user,
  accessToken,
  cookies,
  secret = signingSecret(),
}: {
  sub: string | undefined;
  user: Record<string, unknown> | undefined;
  accessToken: string | undefined;
  cookies: CookieReader;
  secret?: string;
}): SignedInPolicyState {
  if (!sub) {
    return { accepted: false, acceptedAt: null, hasPendingPreRegister: false };
  }
  if (hasAuth0PolicyClaim(user, accessToken)) {
    return { accepted: true, acceptedAt: null, hasPendingPreRegister: false };
  }
  const ack = verifyPolicyAckCookieValue(cookies.get(POLICY_ACK_COOKIE)?.value, sub, secret);
  if (ack) {
    return { accepted: true, acceptedAt: ack.acceptedAt, hasPendingPreRegister: false };
  }
  const pending = verifyPreRegisterCookieValue(cookies.get(PRE_REGISTER_COOKIE)?.value, secret);
  return { accepted: false, acceptedAt: null, hasPendingPreRegister: pending };
}
