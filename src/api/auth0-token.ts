/* ---------------------------------------------------------------------------
   AUTH0 ACCESS TOKENS: VERIFY THE JWT, RETURN WHO AND WHAT. ADR-0010 § 2, khipu-private#259.

   Called from `authenticate` for a bearer that is not `khipu_pat_…` and has the
   shape of a JWT. This file decides only "is this a token Auth0 issued, for
   this API, for a person, and what scopes does it carry"; resolving the person
   is `authenticate`'s job, because it is the same lookup either way.

   EVERY CHECK IS JOSE'S, WITH THE ALGORITHM PINNED. `algorithms: ["RS256"]` is
   the line that stops the two classic forgeries: `alg: none`, and HS256 signed
   with the tenant's PUBLIC key as the HMAC secret. Issuer and audience are
   exact matches — the issuer against either name the tenant goes by, its own
   domain or `AUTH0_CUSTOM_DOMAIN`, because a token minted through the custom
   domain carries that one and is signed with the same keys (khipu-private#323). `exp` and
   `sub` are REQUIRED, because an access token with no expiry is a credential
   that never dies and jose treats a missing `exp` as fine unless told otherwise.

   KEYS: `createRemoteJWKSet` fetches `/.well-known/jwks.json`, caches it, and
   re-fetches when a token names a `kid` it does not hold (rotation), with a
   cooldown so a stream of forged `kid`s cannot turn into a stream of fetches
   to the tenant. One set per domain, kept for the life of the process.

   CLIENT CREDENTIALS ARE REFUSED TWICE. A machine-to-machine token has no user,
   and "no user" would have to be filled in with one. Auth0 marks such a token
   `gty: client-credentials` and gives it a `sub` of `<client_id>@clients`; either
   alone is enough, because a tenant rule can drop the claim and a sub cannot
   be anything but the client's.

   THE PERMISSIONS ARE THE `scope` CLAIM INTERSECTED WITH THE PERMISSIONS THAT
   EXIST. Nothing else grants one: not Auth0's RBAC `permissions` array, not a
   user's role, not `openid`. An unknown scope is simply not a Permission.

   DISABLED UNLESS CONFIGURED. Auth0 variables absent, or no audience set, and
   `auth0Config()` is null: every JWT is then an ordinary 401, which is what a
   self-hosted install with no identity provider should say. Null under OIDC too
   (ADR-0018), whatever else is set: there, only Personal Access Tokens are bearers.
--------------------------------------------------------------------------- */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Permission } from "@/services/operation";
import { ALL_PERMISSIONS } from "@/services/tokens";
import { resolveAuthConfig } from "@/lib/auth/config";
import { tenantDomain, tokenIssuers, type Env } from "@/lib/auth/domains";

/** What verification needs, and nothing that is read from the request. */
export type Auth0Verifier = {
  /** Any one of these, exactly. */
  issuer: string | string[];
  audience: string;
  keys: JWTVerifyGetKey;
};

/** A verified token's claims that matter. `clientId` is `azp`. */
export type Auth0Claims = {
  sub: string; clientId: string | null; permissions: Permission[]; expiresAt: number;
  /** `iat`, or null when the token has none: compared with the user's cutoff (ADR-0040). */
  issuedAt: number | null;
};

/* Seconds jose waits before re-fetching a JWKS because of an unknown `kid`, and
   how long a fetch may take. jose's own defaults are 30s and 5s; they are
   restated so a library upgrade cannot move them silently. */
const JWKS_COOLDOWN_MS = 30_000;
const JWKS_TIMEOUT_MS = 5_000;

const remoteKeys = new Map<string, JWTVerifyGetKey>();

/**
 * The verifier for this process's environment, or null when Auth0 tokens are not
 * enabled, including whenever the configured provider is OIDC. The provider is
 * resolved once per process (`resolveAuthConfig`); the domain and audience are
 * read on each call. A test passes its own `env`, which is resolved afresh.
 */
export function auth0Config(env?: Env): Auth0Verifier | null {
  const source = env ?? process.env;
  const domain = tenantDomain(source);
  const audience = source.AUTH0_API_AUDIENCE?.trim();
  /* The mode, without constructing the Auth0 session client. Only an environment a
     caller SUPPLIED is passed on: `resolveAuthConfig(process.env)` is the pure test
     seam and skips the per-process memo, so every JWT-shaped bearer re-read the
     OIDC `_FILE` secrets and a vanished mount threw where a 401 belonged (khipu-private#394). */
  if (resolveAuthConfig(env).mode !== "auth0" || !domain || !audience) return null;

  /* Keys from the tenant's own domain, whichever name a token's issuer uses. */
  let keys = remoteKeys.get(domain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${domain}/.well-known/jwks.json`), {
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: JWKS_TIMEOUT_MS,
    });
    remoteKeys.set(domain, keys);
  }
  return { issuer: tokenIssuers(source), audience, keys };
}

/** Three non-empty base64url segments: the shape of a compact JWS, nothing more. */
export const looksLikeJwt = (token: string): boolean =>
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token);

const KNOWN = new Set<string>(ALL_PERMISSIONS);

/** Claims of a token that verifies, or null for anything else, whatever the reason. */
export async function verifyAuth0Token(token: string, v: Auth0Verifier): Promise<Auth0Claims | null> {
  try {
    const { payload } = await jwtVerify(token, v.keys, {
      issuer: v.issuer,
      audience: v.audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub"],
    });
    const sub = payload.sub;
    if (typeof sub !== "string" || !sub || sub.endsWith("@clients")) return null;
    const gty = payload.gty;
    if (gty === "client-credentials" || (Array.isArray(gty) && gty.includes("client-credentials"))) return null;

    const scope = typeof payload.scope === "string" ? payload.scope.split(" ") : [];
    return {
      sub,
      clientId: typeof payload.azp === "string" ? payload.azp : null,
      permissions: [...new Set(scope.filter((s) => KNOWN.has(s)))] as Permission[],
      /* `exp` is a required claim, so a verified token always has it (khipu-private#270). */
      expiresAt: payload.exp as number,
      issuedAt: typeof payload.iat === "number" ? payload.iat : null,
    };
  } catch {
    /* Expired, wrong audience, bad signature, unknown kid, JWKS unreachable: one
       answer, so a caller learns nothing about which. */
    return null;
  }
}
