import "server-only";

/* ---------------------------------------------------------------------------
   The Auth0 Management API, for the few things the session cannot do.

   Reading the session tells you who someone is. Changing their email or
   password is a write against the identity provider, and that needs a
   machine-to-machine token.

   THE SCOPES ARE DELIBERATELY TINY: read:users and update:users. The client
   that applied the login-page branding is a SEPARATE application which is
   deleted once it has run, because a long-lived secret that can restyle the
   tenant — or create connections, or read every user — has no business sitting
   in a web app's environment. If this credential leaks, the blast radius is
   user profiles on one tenant and nothing else.

   Optional, like Auth0 itself. Self-hosted with no M2M configured, the account
   screen degrades to read-only rather than erroring: `managementEnabled` is
   false and the UI says why.
--------------------------------------------------------------------------- */

/* THE TENANT'S OWN DOMAIN, never the custom one sign-in uses: through the custom
   domain Auth0 refuses this audience with a 403 (khipu-private#323, `domains.ts`). */
const DOMAIN = tenantDomain();
const ENDPOINTS = managementEndpoints();

const NOT_SET_UP = "Changing your sign-in settings is not available on this Khipu.";

function endpoints(): NonNullable<typeof ENDPOINTS> {
  if (!ENDPOINTS) throw new ManagementError(NOT_SET_UP);
  return ENDPOINTS;
}

/* THE PROVIDER'S DETAIL IS FOR WHOEVER RUNS THE INSTANCE, so it goes to the server
   log, and the reader is told about their own change (`providerRefusal`). */
const refused = (what: string, status: number, body: string) => providerRefusal(what, status, body);

/* The database connection an email/password lives in. Auth0's default is
   "Username-Password-Authentication"; a tenant that renamed it, or that
   signs people in through a different connection, needs this set or the
   email change and the reset both fail with a confusing 400. */
const DB_CONNECTION = process.env.AUTH0_DB_CONNECTION ?? "Username-Password-Authentication";
const CLIENT_ID = process.env.AUTH0_M2M_CLIENT_ID;
const CLIENT_SECRET = process.env.AUTH0_M2M_CLIENT_SECRET;

/* `managementEnabled` and `ManagementError` are in `management-core.ts`, which a
   test can import; they are re-exported so nothing that imports them from here moves. */
export { managementEnabled, ManagementError } from "./management-core";
import { managementEnabled, ManagementError, providerRefusal } from "./management-core";
import { managementEndpoints, tenantDomain } from "./domains";

/* A client-credentials token lasts 24h. Re-minting one per request would be a
   round trip on every profile read and would burn the tenant's M2M quota, so
   it is cached in module scope with a minute of slack. Module scope is right
   here and wrong for user data: this token belongs to the SERVER, not to
   whoever is asking, so there is nothing to leak between users. */
let cached: { token: string; expiresAt: number } | null = null;

async function token(): Promise<string> {
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  const { tokenUrl, audience } = endpoints();
  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: CLIENT_ID, client_secret: CLIENT_SECRET,
      audience,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw refused(
      "a Management API token; check that the machine client is authorised for the Management API",
      res.status, await res.text(),
    );
  }
  const body = await res.json() as { access_token: string; expires_in: number };
  cached = { token: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
  return body.access_token;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!managementEnabled) throw new ManagementError(NOT_SET_UP);
  const res = await fetch(`${endpoints().apiBase}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      authorization: `Bearer ${await token()}`,
      "content-type": "application/json",
    },
    cache: "no-store",
  });
  if (!res.ok) {
    // The body is parsed in `providerRefusal`, the same way for every path; a
    // refusal about the reader's own change ("that email already exists") is
    // said in Khipu's words, anything else in a plain sentence of its own.
    throw refused(`${init.method ?? "GET"} ${path}`, res.status, await res.text());
  }
  return res.status === 204 ? (undefined as T) : await res.json() as T;
}

export type Auth0User = {
  user_id: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  nickname?: string;
  picture?: string;
  identities?: Array<{ provider: string; connection: string; isSocial: boolean }>;
  last_login?: string;
};

export function getAuth0User(sub: string) {
  return call<Auth0User>(`/users/${encodeURIComponent(sub)}`);
}

/**
 * Change the email, and REQUIRE re-verification.
 *
 * `verify_email: true` sends the confirmation and leaves `email_verified`
 * false until they click it. Setting the address without it would let anyone
 * with a live session claim an address they do not control — which matters
 * here because the address is also how account recovery works.
 */
export function updateAuth0Email(sub: string, email: string) {
  return call<Auth0User>(`/users/${encodeURIComponent(sub)}`, {
    method: "PATCH",
    body: JSON.stringify({ email, verify_email: true, connection: DB_CONNECTION }),
  });
}

export function updateAuth0Name(sub: string, name: string) {
  return call<Auth0User>(`/users/${encodeURIComponent(sub)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

/**
 * Send a password-reset email.
 *
 * Deliberately NOT a PATCH with a new password. That would mean the new
 * password travelling through our server, and it skips the possession check
 * on the mailbox — so a hijacked session could lock the real owner out. The
 * reset link proves control of the address and Auth0 enforces its own strength
 * policy on the far side.
 *
 * This endpoint needs no M2M token: it is authenticated by the app's own
 * client id, so it keeps working on an instance with no Management API.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const res = await fetch(`https://${DOMAIN}/dbconnections/change_password`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.AUTH0_CLIENT_ID,
      email,
      connection: DB_CONNECTION,
    }),
    cache: "no-store",
  });
  if (!res.ok) throw refused("a password reset email", res.status, await res.text());
}

/* --------------------------- two-factor auth ---------------------------- */

export type AuthMethod = {
  id: string;
  type: string;            // "totp" | "webauthn-platform" | "recovery-code" | …
  name?: string;
  confirmed?: boolean;
  created_at?: string;
  last_auth_at?: string;
  /** Passkeys: true when the provider has backed it up, i.e. it syncs to the person's other devices. */
  credential_backed_up?: boolean;
  /** Passkeys: `multi_device` when it may sync, `single_device` when it never leaves the device. */
  credential_device_type?: "single_device" | "multi_device";
  /** Passkeys: the authenticator model's id, which names the app that holds it (`passkey-providers.ts`). */
  aaguid?: string;
};

/** Factors this user has actually enrolled. */
export function listAuthMethods(sub: string) {
  return call<AuthMethod[]>(`/users/${encodeURIComponent(sub)}/authentication-methods`);
}

/**
 * Remove one enrolled factor.
 *
 * The caller must refuse to remove the LAST one while MFA is required, or the
 * user locks themselves out of their own account with a single click and no
 * warning. That check lives in the action, not here, because this function has
 * no idea what the tenant policy is.
 */
export function deleteAuthMethod(sub: string, id: string) {
  return call<void>(
    `/users/${encodeURIComponent(sub)}/authentication-methods/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

/**
 * A one-time URL that walks the user through enrolling a new factor.
 *
 * Auth0 hosts the enrolment screens, which is the right call: they handle QR
 * generation, WebAuthn ceremonies and recovery-code display, and none of that
 * should be reimplemented against a moving spec. `send_mail: false` because we
 * are about to redirect them there — a second copy by email is just a live
 * enrolment link sitting in an inbox.
 */
export function createEnrollmentTicket(sub: string) {
  return call<{ ticket_id: string; ticket_url: string }>(`/guardian/enrollments/ticket`, {
    method: "POST",
    body: JSON.stringify({ user_id: sub, send_mail: false }),
  });
}
