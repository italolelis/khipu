/* ---------------------------------------------------------------------------
   AUTHENTICATION: A BEARER TOKEN IN, A SCOPE AND AN ACTOR OUT. ADR-0010, khipu-private#240.

   `authenticate(request, route)` is the one function between "this request
   matched an operation" and "that operation's handler runs". The dispatcher
   calls it for every operation that is not explicitly public and passes the
   Context it returns to the handler.

   PUBLIC IS SPELLED OUT, NEVER INFERRED. An operation is public only when the
   spec says `security: []` on it. A missing `security` key means "authenticate",
   because a spec edit that forgets the key must fail closed.

   THREE CREDENTIALS, ONE FUNCTION (khipu-private#259): `khipu_pat_…` is looked up as before; a
   JWT is verified by `auth0-token.ts` and its `sub` must already be a user; and
   `khipu_app_…` is a native app's App Session (ADR-0045), decided by its Service.

   NO COOKIES, EVER. ADR-0010: the UI does not call the API, so a session cookie
   on `/api` would buy only a forgery problem. This file never reads the `Cookie`
   header, and a request carrying only a session is exactly as anonymous as one
   carrying nothing.

   THE SCOPE COMES FROM THE TOKEN ROW'S `userId` AND FROM NOWHERE ELSE. No
   header, query parameter or body is consulted for who the caller is; the only
   input read is `Authorization`. `scopeFor` is called with the row's value and
   nothing the request said. `auth.test.ts` mutation-tests it.

   EVERY FAILURE IS THE SAME 401, WORD FOR WORD. Missing, malformed, unknown,
   expired and revoked all answer one `detail`: telling a caller "expired" tells
   anybody who guessed a real secret that it was real, and "unknown" tells a
   scanner it can stop. The owner sees which in /account.

   TIMING. The secret is hashed (SHA-256) and the row is found by equality on
   the indexed hash, inside the database. This file never compares a secret or
   a hash itself, so there is no comparison here whose duration depends on how
   many leading characters matched. A malformed header is refused by shape
   before any lookup, which reveals only that the shape was wrong.
--------------------------------------------------------------------------- */
import { isEnded } from "@/lib/auth/access";
import { resolveAuthConfig } from "@/lib/auth/config";
import { globalScope, scopeFor } from "@/lib/scope";
import { APP_ACCESS_PREFIX, findAppSession, type SignInMode } from "@/services/app-sessions";
import type { Ctx, Permission } from "@/services/operation";
import { hashToken, TOKEN_PREFIX } from "@/services/tokens";
import { ApiProblem } from "./problem";
import { auth0Config, looksLikeJwt, verifyAuth0Token, type Auth0Verifier } from "./auth0-token";
import type { Route } from "./router";

export type { Auth0Verifier };
export type Authenticate =(request: Request, route: Route) => Promise<Ctx>;

/** `security: []` — the only spelling of "public". */
export const isPublic = (route: Route): boolean =>
  Array.isArray(route.operation.security) && route.operation.security.length === 0;

/* One sentence for every failure; see the header. */
const REFUSED = "A valid bearer token is required: Authorization: Bearer khipu_pat_...";
const unauthenticated = () =>
  new ApiProblem("unauthenticated", REFUSED, { headers: { "www-authenticate": 'Bearer realm="khipu"' } });

/* The scheme is case-insensitive (RFC 9110); the secret is the prefix plus 43
   base64url characters (32 bytes), which `createToken` produces. Anything else
   cannot be a token this app minted, so it is refused before touching the store. */
const bearerOf = (prefix: string) => new RegExp(`^bearer +(${prefix}[A-Za-z0-9_-]{43})$`, "i");
const PAT = bearerOf(TOKEN_PREFIX);
const APP = bearerOf(APP_ACCESS_PREFIX);

/**
 * HOW OFTEN `lastUsedAt` IS WRITTEN, PER TOKEN: once a minute.
 *
 * An agent run is a burst — dozens of calls in a few seconds — and a write per
 * request would turn every read into a write on the one table every request
 * touches. The screen that shows the time reads "last used", which is only
 * useful to the minute: it answers "is this token still in use, and roughly
 * when", not "which request". A minute keeps a busy token at one write per
 * minute however many calls it makes, and loses at most a minute of precision.
 * The memory is per process, so several processes write a little more often,
 * never less; and a restart writes once more. It is a throttle, not a record.
 */
export const TOUCH_INTERVAL_SECONDS = 60;
const touched = new Map<string, number>();

/** `id` is a PAT's or an App Session's, both random UUIDs, so one map serves both. */
async function touch(
  id: string, now: number, stamp: (id: string, at: number) => Promise<void>,
): Promise<void> {
  const last = touched.get(id);
  if (last !== undefined && now - last < TOUCH_INTERVAL_SECONDS) return;
  touched.set(id, now);
  try {
    await stamp(id, now);
  } catch (e) {
    /* A failed stamp must not fail a request that was authenticated. */
    touched.delete(id);
    console.error("api: could not record a token's last use", e);
  }
}

/* A bearer of any shape: the scheme, then one token with no whitespace. */
const ANY_BEARER = /^bearer +(\S+)$/i;

export type AuthenticateOptions = {
  /** The Auth0 verifier, or null when Auth0 tokens are off. Read per request. */
  auth0?: () => Auth0Verifier | null;
  /** The sign-in mode an App Session must have been made in. Read per request. */
  mode?: () => SignInMode;
};

/**
 * ONE FUNCTION, THREE CREDENTIALS, CHOSEN BY THE TOKEN'S OWN PREFIX. `khipu_pat_`
 * is a PAT and `khipu_app_` an App Session, each held to its shape: a malformed one is
 * refused, never retried as a JWT. Anything else is tried as an Auth0 access
 * token only if it has a JWT's three segments. The subject must already be a
 * user: an API call never creates one (that is what signing in is for), so this
 * reads `identities.bySub` and not `userIdForAuth0Sub`, which would.
 */
export function createAuthenticate(options: AuthenticateOptions = {}): Authenticate {
  const auth0 = options.auth0 ?? (() => auth0Config());
  const mode = options.mode ?? (() => resolveAuthConfig().mode);

  return async (request) => {
    const header = request.headers.get("authorization") ?? "";

    const pat = PAT.exec(header);
    if (pat) return authenticatePat(pat[1]);
    const app = APP.exec(header);
    if (app) return authenticateApp(app[1], mode());

    const bearer = ANY_BEARER.exec(header)?.[1];
    if (!bearer || bearer.startsWith(TOKEN_PREFIX) || bearer.startsWith(APP_ACCESS_PREFIX) || !looksLikeJwt(bearer)) {
      throw unauthenticated();
    }

    const verifier = auth0();
    if (!verifier) throw unauthenticated();
    const claims = await verifyAuth0Token(bearer, verifier);
    if (!claims) throw unauthenticated();

    /* scope-audit: reaches the client directly because the token's subject is how the
       user is found, and there is no scope until it has been. Read-only by design. */
    const identity = await globalScope().shared.identities.bySub(claims.sub);
    if (!identity) throw unauthenticated();
    /* ISSUED BEFORE THE OWNER ENDED ACCESS (ADR-0040): the same 401 as any dead token.
       The cutoff rides on the read above, so this costs no query. Before it, a copied
       access token outlived every recovery step the owner took, until its own `exp`. */
    if (isEnded(identity.sessionsValidAfter, claims.issuedAt)) throw unauthenticated();

    return {
      scope: scopeFor(identity.id),
      actor: {
        kind: "AUTH0_TOKEN", clientId: claims.clientId, permissions: claims.permissions, expiresAt: claims.expiresAt,
      },
    };
  };
}

export const authenticate: Authenticate = createAuthenticate();

async function authenticatePat(secret: string): Promise<Ctx> {
  /* scope-audit: reaches the client directly because the secret is how the user is
     found; this is the one cross-user read, by indexed hash equality (ADR-0010). */
  const credential = await globalScope().shared.tokenAuth.byHash(hashToken(secret));
  if (!credential) throw unauthenticated();

  const now = Math.floor(Date.now() / 1000);
  if (credential.revokedAt !== null) throw unauthenticated();
  if (credential.expiresAt <= now) throw unauthenticated();

  /* scope-audit: reaches the client directly because stamping a token's use is keyed on
     the token id the lookup above found, not on anything the request said. */
  await touch(credential.id, now, (id, at) => globalScope().shared.tokenAuth.touch(id, at));

  return {
    scope: scopeFor(credential.userId),
    actor: { kind: "PAT", id: credential.id, permissions: credential.permissions as Permission[] },
  };
}

/**
 * An App Session's access token (ADR-0045). Whether it is good is the Service's answer,
 * the same one the token endpoint gives; ended, lapsed and unknown are one 401 here.
 */
async function authenticateApp(secret: string, mode: SignInMode): Promise<Ctx> {
  const found = await findAppSession(secret, mode);
  if (!found) throw unauthenticated();
  /* scope-audit: reaches the client directly because stamping a use is keyed on the App
     Session's id, which the lookup above found, not on anything the request said. */
  await touch(found.id, Math.floor(Date.now() / 1000), (id, at) => globalScope().shared.appSessionAuth.touch(id, at));
  return { scope: found.scope, actor: { kind: "APP_SESSION", id: found.id, expiresAt: found.expiresAt } };
}
