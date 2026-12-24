import { expect, test } from "vitest";
import { DATA_POLICY_CLAIM, POLICY_ACK_COOKIE, POLICY_UPDATED, PRE_REGISTER_COOKIE } from "./privacy";
import {
  createPolicyAckCookieValue,
  createPreRegisterCookieValue,
  hasAuth0PolicyClaim,
  PRE_REGISTER_MAX_AGE_SECONDS,
  resolveSignedInPolicyState,
  verifyPolicyAckCookieValue,
  verifyPreRegisterCookieValue,
} from "./privacy-server";

const SECRET = "test-secret-0123456789abcdef0123456789";

function cookieReader(map: Record<string, string | undefined>) {
  return {
    get: (name: string) => {
      const value = map[name];
      return value === undefined ? undefined : { value };
    },
  };
}

function makeJwt(payload: object): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(payload)}.sig`;
}

test("pre-register cookie validates while unexpired and rejects tampering, wrong secret, or expiry", () => {
  const now = Date.UTC(2026, 11, 24, 15, 0, 0);
  const value = createPreRegisterCookieValue(SECRET, now);

  expect(verifyPreRegisterCookieValue(value, SECRET, now + 60_000)).toBe(true);
  expect(
    verifyPreRegisterCookieValue(value, SECRET, now + (PRE_REGISTER_MAX_AGE_SECONDS + 1) * 1000),
  ).toBe(false);
  expect(verifyPreRegisterCookieValue(value, "different-secret", now)).toBe(false);
  expect(verifyPreRegisterCookieValue(`${value}x`, SECRET, now)).toBe(false);
  expect(verifyPreRegisterCookieValue(undefined, SECRET, now)).toBe(false);
});

test("policy ack cookie binds acceptance to sub and rejects cross-user or tampered values", () => {
  const acceptedAt = "2026-12-24T15:05:00.000Z";
  const value = createPolicyAckCookieValue("auth0|student-1", acceptedAt, SECRET);

  expect(verifyPolicyAckCookieValue(value, "auth0|student-1", SECRET)).toEqual({
    version: POLICY_UPDATED,
    acceptedAt,
  });
  expect(verifyPolicyAckCookieValue(value, "auth0|student-2", SECRET)).toBeNull();
  expect(verifyPolicyAckCookieValue(value, "auth0|student-1", "wrong-secret")).toBeNull();
  expect(verifyPolicyAckCookieValue(value.replace("ack|", "pre|"), "auth0|student-1", SECRET)).toBeNull();
});

test("hasAuth0PolicyClaim accepts current version in user object or access token and rejects outdated versions", () => {
  expect(hasAuth0PolicyClaim({ [DATA_POLICY_CLAIM]: POLICY_UPDATED }, undefined)).toBe(true);
  expect(hasAuth0PolicyClaim({ [DATA_POLICY_CLAIM]: "2020-01-01" }, undefined)).toBe(false);
  expect(
    hasAuth0PolicyClaim({}, makeJwt({ sub: "auth0|1", [DATA_POLICY_CLAIM]: POLICY_UPDATED })),
  ).toBe(true);
  expect(
    hasAuth0PolicyClaim({}, makeJwt({ sub: "auth0|1", [DATA_POLICY_CLAIM]: "2020-01-01" })),
  ).toBe(false);
  expect(hasAuth0PolicyClaim({}, "not-a-jwt")).toBe(false);
});

test("resolveSignedInPolicyState distinguishes Auth0 claim, ack cookie, pending pre-register, and unaccepted", () => {
  const sub = "auth0|student-1";
  const acceptedAt = "2026-12-24T15:10:00.000Z";

  expect(
    resolveSignedInPolicyState({
      sub,
      user: { [DATA_POLICY_CLAIM]: POLICY_UPDATED },
      accessToken: undefined,
      cookies: cookieReader({}),
      secret: SECRET,
    }),
  ).toEqual({ accepted: true, acceptedAt: null, hasPendingPreRegister: false });

  expect(
    resolveSignedInPolicyState({
      sub,
      user: {},
      accessToken: undefined,
      cookies: cookieReader({
        [POLICY_ACK_COOKIE]: createPolicyAckCookieValue(sub, acceptedAt, SECRET),
      }),
      secret: SECRET,
    }),
  ).toEqual({ accepted: true, acceptedAt, hasPendingPreRegister: false });

  expect(
    resolveSignedInPolicyState({
      sub,
      user: {},
      accessToken: undefined,
      cookies: cookieReader({
        [PRE_REGISTER_COOKIE]: createPreRegisterCookieValue(SECRET),
      }),
      secret: SECRET,
    }),
  ).toEqual({ accepted: false, acceptedAt: null, hasPendingPreRegister: true });

  expect(
    resolveSignedInPolicyState({
      sub,
      user: {},
      accessToken: undefined,
      cookies: cookieReader({}),
      secret: SECRET,
    }),
  ).toEqual({ accepted: false, acceptedAt: null, hasPendingPreRegister: false });
});
