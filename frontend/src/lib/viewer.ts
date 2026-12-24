import { cookies } from "next/headers";
import { auth0, auth0Configured } from "./auth0";
import { displayRoles, loanApiBaseUrl, type DeviceModelSummary } from "./loan";
import { resolveSignedInPolicyState } from "./privacy-server";
import type { Viewer } from "./roles";

export async function getViewer(): Promise<Viewer> {
  const session = auth0 ? await auth0.getSession() : null;
  const policy = session
    ? resolveSignedInPolicyState({
        sub: session.user.sub,
        user: session.user as Record<string, unknown>,
        accessToken: session.tokenSet.accessToken,
        cookies: await cookies(),
      })
    : { accepted: false, acceptedAt: null, hasPendingPreRegister: false };
  return {
    authConfigured: auth0Configured,
    signedIn: Boolean(session),
    email: session ? (session.user.email ?? session.user.name ?? null) : null,
    roles: displayRoles(session?.tokenSet.accessToken),
    sub: session?.user.sub ?? null,
    dataPolicyAccepted: session ? policy.accepted : false,
    dataPolicyAcceptedAt: session ? policy.acceptedAt : null,
    hasPendingPreRegisterConsent: session ? policy.hasPendingPreRegister : false,
  };
}

export async function fetchCatalogue(): Promise<{ items: DeviceModelSummary[]; error: string | null }> {
  const base = loanApiBaseUrl();
  if (!base) return { items: [], error: "LOAN_API_BASE_URL is not configured" };
  try {
    const res = await fetch(`${base}/api/v1/catalogue`, { cache: "no-store" });
    if (!res.ok) return { items: [], error: `Loan API returned HTTP ${res.status}` };
    return { items: ((await res.json()) as { items: DeviceModelSummary[] }).items, error: null };
  } catch {
    return { items: [], error: "Could not reach the Loan API" };
  }
}
