import type { Auth0ClientOptions } from "@auth0/nextjs-auth0/types";
import { SIGN_IN_MAX_AGE_SECONDS } from "./recent-sign-in";

/* ---------------------------------------------------------------------------
   ONE AUTH0 TENANT GOES BY TWO NAMES, AND EACH CALLER NEEDS A PARTICULAR ONE (khipu-private#323).

   `AUTH0_DOMAIN` is the tenant's own domain (`<tenant>.eu.auth0.com`).
   `AUTH0_CUSTOM_DOMAIN`, when set, is the domain people sign in on.

   SIGN-IN NEEDS THE CUSTOM DOMAIN. The passkey relying party is configured on it
   and nowhere else (ADR-0014): pointed at the tenant's domain, the SDK's passkey
   challenge names the wrong relying party and the browser refuses it.

   THE MANAGEMENT API NEEDS THE TENANT'S DOMAIN. Asked for a token with the
   audience `https://<custom>/api/v2/`, Auth0 answers `403 access_denied: Service
   not enabled within domain`, so the Account page went dark the day production
   pointed `AUTH0_DOMAIN` at the custom domain to make passkeys work. One variable
   could not be both, and production had to pick which half to break.

   So `AUTH0_DOMAIN` is the tenant everywhere — Management API, the API's signing
   keys, the tenant script — and only the session client reads the custom one.
   Unset, both are `AUTH0_DOMAIN` and nothing changes. `desired.ts` already uses
   `AUTH0_CUSTOM_DOMAIN` with this meaning for the tenant it configures.
--------------------------------------------------------------------------- */

/** The environment, or a test's stand-in for it. */
export type Env = Record<string, string | undefined>;

const read = (v: string | undefined): string | null => v?.trim() || null;

/** The tenant's own domain: Management API, signing keys, the tenant script. */
export function tenantDomain(env: Env = process.env): string | null {
  return read(env.AUTH0_DOMAIN);
}

/**
 * Where a person signs in: the custom domain when one is set, the tenant's
 * otherwise. Null without a tenant, because a custom domain alone is not an
 * Auth0 configuration — nothing else here could reach the tenant.
 */
export function signInDomain(env: Env = process.env): string | null {
  if (!tenantDomain(env)) return null;
  return read(env.AUTH0_CUSTOM_DOMAIN) ?? tenantDomain(env);
}

/**
 * What `new Auth0Client()` is given in `src/lib/auth0.ts`.
 *
 * THE DOMAIN IS A RESOLVER, READ PER REQUEST. Built with no `domain`, the SDK
 * installs exactly such a resolver over `AUTH0_DOMAIN`, because a standalone
 * build evaluates the module with no environment and a static domain would throw
 * there. Passing a string read at module evaluation would also switch the SDK
 * from that mode to its static one, which keeps sessions differently; a resolver
 * is the mode it already runs in.
 *
 * EVERY REDIRECT TO AUTH0 SENDS `max_age` (khipu-private#327), so its ID token carries the
 * original authentication time and a session minted silently from Auth0's single
 * sign-on session reads as old. `lib/auth/recent-sign-in.ts` rests on that. No
 * scope is given: the SDK fills in its own four when the object has none
 * (`ensureDefaultScope`), and `domains.test.ts` checks the redirect still asks for
 * all of them — measured, after a first version restated them on the belief that
 * they would otherwise be dropped.
 *
 * AND THE SDK ROUTES KHIPU NEVER CALLS ARE OFF. `/auth/access-token` would hand a
 * borrowed session a bearer token for any audience the app is granted — the
 * account API among them, which adds a passkey with no recent sign-in. Its
 * `/me/*` and `/my-org/*` proxies have no switch, so `proxy.ts` refuses them.
 */
export function sessionClientOptions(env: Env = process.env):
  Pick<Auth0ClientOptions, "domain" | "authorizationParameters" | "enableAccessTokenEndpoint"> {
  return {
    domain: () => {
      const domain = signInDomain(env);
      // The SDK's own message for the same condition, so nothing an operator searches for moves.
      if (!domain) throw new Error("Missing: domain: Set AUTH0_DOMAIN env var or pass domain in options.");
      return domain;
    },
    authorizationParameters: { max_age: SIGN_IN_MAX_AGE_SECONDS },
    enableAccessTokenEndpoint: false,
  };
}

/** The Management API on the tenant's domain, or null without one. */
export function managementEndpoints(env: Env = process.env):
  { tokenUrl: string; audience: string; apiBase: string } | null {
  const domain = tenantDomain(env);
  if (!domain) return null;
  return {
    tokenUrl: `https://${domain}/oauth/token`,
    audience: `https://${domain}/api/v2/`,
    apiBase: `https://${domain}/api/v2`,
  };
}

/**
 * Every `iss` an access token from this tenant may carry: the tenant's own, and
 * the custom domain's for a token minted through it. Both name the same tenant
 * and are signed with the same keys, which are fetched from the tenant's domain.
 */
export function tokenIssuers(env: Env = process.env): string[] {
  const tenant = tenantDomain(env);
  if (!tenant) return [];
  const custom = read(env.AUTH0_CUSTOM_DOMAIN);
  return [...new Set([tenant, ...(custom ? [custom] : [])])].map((d) => `https://${d}/`);
}
