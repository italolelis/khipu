import { NextResponse, type NextRequest } from "next/server";
import { APP_TOKEN_PATH } from "@/lib/auth/app-handoff";
import { resolveAuthConfig } from "@/lib/auth/config";
import { hostRefusal } from "@/lib/auth/hosts";
import { oidcProxy } from "@/lib/auth/oidc";
import { auth0, authEnabled } from "@/lib/auth0";
import { safeReturnTo } from "@/lib/auth/passwordless-flow";
import { isRecent, SIGN_IN_AGAIN, signedInAtOf } from "@/lib/auth/recent-sign-in";
import { credentialEnded } from "@/lib/auth/access";
import { recordPasskeyAddedFor } from "@/services/sign-in-methods";
import { appConsentReturn } from "@/services/bank-consent-return";
import { auth0SessionCreatedAt } from "@/lib/auth/sign-in";

/* ---------------------------------------------------------------------------
   Next.js 16 renamed `middleware` to `proxy`. Same hook, new name.

   This mounts the Auth0 routes — /auth/login, /auth/logout, /auth/callback,
   /auth/profile — and refreshes the session cookie. /auth/access-token is turned
   off in `lib/auth/domains.ts`, and the SDK's /me and /my-org proxies are refused
   below (khipu-private#327). UNDER OIDC (ADR-0018) none of that runs: every request past the
   probes, the API and the public pages goes to `oidcProxy` in `lib/auth/oidc.ts`,
   which serves the same three /auth paths and refreshes its own session cookie.

   IT IS NOT THE AUTHORISATION BOUNDARY FOR KHIPU'S OWN CODE. Deciding what a
   request may read happens where the data is read, via the Scope threaded through
   every query (see lib/scope.ts). A proxy that gates by path would leave a server
   action reachable the moment someone adds a route and forgets to list it, and
   would fail silently. Here the type checker is the reviewer.

   THE EXCEPTION IS THE SDK'S OWN ROUTES (khipu-private#327), because no Service sits behind
   them to check anything: the passkey enrolment pair is refused without a recent
   sign-in, and the account-API proxies Khipu never calls are refused outright.
   Both are written as "refuse what is not ours to allow", not as a list of what
   is allowed, and both are below with their reasons.
--------------------------------------------------------------------------- */

/**
 * The orchestrator's probes, which must answer as themselves or not at all.
 *
 * WITHOUT THIS THEY ARE A HEALTH CHECK ON AUTH0. Everything below redirects a
 * session-less request to `/auth/login`, and a probe has no session: a client
 * that does not follow redirects sees a 307 and marks the container down
 * forever, and one that DOES follow it gets a cheerful 200 from a login page
 * — rendered happily by an app whose database is unreachable. The second is
 * far worse than the first, because it reports healthy under exactly the
 * conditions `/ready` exists to catch.
 *
 * EXEMPTING THEM LEAKS NOTHING, and both routes argue it where they are
 * defined: `/live` performs no work and answers `{status:"live"}`, and
 * `/ready` returns two small integers, a boolean and a sentence about
 * migration files. No host, no database name, no user, no figure.
 *
 * A LITERAL SET, NOT A PREFIX. `startsWith("/live")` would exempt any future
 * route beginning with those five characters, which is the kind of
 * authorisation hole that is invisible in a diff — and this file already says
 * it is not the authorisation boundary, so the one thing it must not do is
 * quietly widen.
 */
const PROBES = new Set(["/live", "/ready"]);

/**
 * PAGES READABLE WITH NO SESSION. khipu-private#308.
 *
 * A privacy page behind the login cannot be read by the person deciding whether
 * to sign up. `/privacy` reads no database and no session (`app/privacy`), so
 * exempting it exposes a document and nothing else. A LITERAL SET for the
 * reason PROBES is one: `/privacy/x` and `/privacy-policy` still redirect, and
 * `__tests__/proxy-privacy.test.ts` pins both. Auth0's middleware is skipped as
 * well, since an anonymous reader has no cookie to refresh.
 *
 * `/login` AND `/signup` (khipu-private#306) ARE THE SIGN-IN FORMS, which a visitor with no
 * session has to be able to reach or nobody could ever get one. They are pages
 * and not Auth0's routes: the SDK's own `/auth/*` (the code steps post to
 * `/auth/passwordless/start|verify`) still go through the middleware below,
 * because only the exact paths are listed. Each page decides for itself what a
 * visitor with a session or a self-hosted install sees, and redirects.
 */
const PUBLIC_PAGES = new Set(["/privacy", "/login", "/signup"]);

/**
 * THE PUBLIC API, `/api` AND EVERYTHING UNDER IT. ADR-0009, ADR-0010.
 *
 * WITHOUT THIS AN AGENT GETS A LOGIN PAGE. It holds a bearer token and no
 * cookie, so the redirect below would answer every call with a 307 to `/auth/
 * login`; the reference and the spec, which exist so a client can learn how to
 * authenticate, would be behind the very login they describe.
 *
 * A PREFIX, AND THE ONE PLACE THIS FILE USES ONE, so the warning above PROBES
 * applies and is answered here rather than ignored. What makes it safe is what
 * lives under `/api`: the catch-all calls `authenticate()` before any operation
 * that is not marked `security: []` in the spec (src/api/dispatch.ts), the
 * reference and the spec carry no data, and every route that used to sit under
 * `/api` and trusted this file to log the caller in moved to `/internal` first.
 * A route added under `/api` is therefore public until it authenticates itself,
 * which is why `src/api/__tests__/public-surface.test.ts` lists every file under
 * `src/app/api` and fails on one it does not know.
 *
 * The match is on a SEGMENT BOUNDARY: `/api` and `/api/...`, never `/apiary`.
 */
export const isApiPath =(pathname: string): boolean =>
  pathname === "/api" || pathname.startsWith("/api/");

/** The path as the SDK matches it: one trailing slash dropped, so `/x/` is `/x` here too. */
const sdkPath = (pathname: string) => (pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname);

/**
 * THE SDK'S ACCOUNT-API PROXIES, WHICH KHIPU NEVER CALLS, ARE REFUSED. khipu-private#327.
 *
 * The SDK mounts `/me/*` and `/my-org/*` unconditionally and forwards them to
 * Auth0's account APIs with the session's own token. Nothing here uses them, and
 * one of the things they do is add a passkey — so a borrowed session could have
 * gone round the recent-sign-in check below by calling `/me/v1/authentication-
 * methods` directly, as review demonstrated. The SDK offers no switch for these
 * (the access-token endpoint has one, and `domains.ts` turns it off), so they end
 * here, for every method.
 */
const isUnusedSdkProxy = (path: string) =>
  path === "/me" || path.startsWith("/me/") || path === "/my-org" || path.startsWith("/my-org/");

/**
 * ADDING A PASSKEY ASKS FOR A RECENT SIGN-IN, AND THIS IS THE ONE PLACE THAT CAN ASK. khipu-private#327.
 *
 * Every other change that decides who gets in is an Operation, and the Service
 * checks there (`services/recent-sign-in.ts`). A passkey is enrolled through the
 * SDK's own route handlers, which offer no hook and never reach a Service, so the
 * request is refused here, before the SDK acts. Without it, someone at an unlocked
 * laptop could add a passkey of their own and keep the account.
 *
 * BOTH STEPS, POST ONLY. The challenge and the verify, so neither half can be
 * driven alone; signing IN with a passkey stays open, because it is how someone
 * signs in again. No session is left to the SDK, whose 401 is the right answer for
 * a request that is not signed in at all. The paths are the SDK's, read from the
 * variables its own client reads, and compared after the same trailing-slash
 * normalisation the SDK applies.
 */
const PASSKEY_VERIFY = sdkPath(process.env.NEXT_PUBLIC_PASSKEY_ENROLLMENT_VERIFY_ROUTE || "/auth/passkey/enrollment-verify");
const PASSKEY_ENROLMENT = new Set([
  sdkPath(process.env.NEXT_PUBLIC_PASSKEY_ENROLLMENT_CHALLENGE_ROUTE || "/auth/passkey/enrollment-challenge"),
  PASSKEY_VERIFY,
]);

/**
 * A PASSKEY THE SDK ENROLLED IS AUDITED HERE, WHERE THE ENROLMENT PASSES (X-2189e3ed8c).
 *
 * The SDK's routes reach no Service, so the "sign-in method added" row used to come from a
 * server action the account page called after its own enrolment: a borrowed session that
 * posted to the routes directly left nothing in the log the owner reads, and any session
 * could write a false row. Now it is written after the SDK answers the verify step with a
 * success, for the session's own user, through the Operation that writes every such row.
 * The challenge alone enrols nothing, and a refused verify records nothing.
 */
async function auditPasskeyEnrolment(request: NextRequest, response: Response): Promise<void> {
  if (request.method !== "POST" || sdkPath(request.nextUrl.pathname) !== PASSKEY_VERIFY || !response.ok) return;
  const sub = (await auth0.getSession(request))?.user?.sub;
  if (sub) await recordPasskeyAddedFor(sub);
}

/**
 * THE SDK ROUTES AN ENDED SESSION MAY STILL REACH: the ones that get out or start over. ADR-0040.
 *
 * The ended-session check used to run only for paths outside `/auth/`, so a cookie the owner had
 * ended could still drive the SDK's own routes, and the passkey enrolment pair (open to a session
 * that signed in a moment ago) enrolled a passkey and wrote its audit row for it. Every `/auth/`
 * path now runs the check, EXCEPT these, each read from the SDK's route table and none of which
 * acts on the session already held: sign out (how the cookie is cleared), sign in, the callback,
 * the back-channel logout (a server call, no cookie), the passwordless code steps and the passkey
 * SIGN-IN steps (register, challenge, get-token), which mint a new session. Everything else under
 * `/auth/` (profile, the MFA routes, passkey ENROLMENT, federated-domain, connect) uses the held
 * session and ends with it. A route moved by an environment variable falls out of this list and
 * fails safe: the ended session is signed out first, then signs in with none.
 */
const SIGN_IN_AGAIN_PATHS = new Set([
  "/auth/login", "/auth/logout", "/auth/callback", "/auth/backchannel-logout",
  "/auth/passwordless/start", "/auth/passwordless/verify",
  "/auth/passwordless/otp/challenge", "/auth/passwordless/otp/token",
  "/auth/passkey/register", "/auth/passkey/challenge", "/auth/passkey/get-token",
]);

/**
 * THE BANK'S ANSWER TO A CONSENT THE NATIVE APP STARTED GOES TO THE APP (#192, ADR-0045), from here
 * and not from the route, because the phone's browser may hold no session and would be sent to sign
 * in first. `services/bank-consent-return.ts` decides; null is every other address
 * and every other state, known or not, and the request then goes on as if this had not been asked. A code is in the address, so neither the
 * browser's cache nor a Referer may keep it.
 */
async function forwardToApp(request: NextRequest): Promise<NextResponse | null> {
  const to = await appConsentReturn(request.nextUrl);
  if (!to) return null;
  return NextResponse.redirect(to, {
    status: 302, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

async function endedSdkSession(request: NextRequest): Promise<boolean> {
  const path = sdkPath(request.nextUrl.pathname);
  if (!path.startsWith("/auth/") || SIGN_IN_AGAIN_PATHS.has(path)) return false;
  const session = await auth0.getSession(request);
  return !!session && (await credentialEnded(session.user.sub, auth0SessionCreatedAt(session)));
}

async function refuseSdkRoute(request: NextRequest): Promise<NextResponse | null> {
  const path = sdkPath(request.nextUrl.pathname);
  if (isUnusedSdkProxy(path)) return new NextResponse(null, { status: 404 });
  if (request.method !== "POST" || !PASSKEY_ENROLMENT.has(path)) return null;
  const session = await auth0.getSession(request);
  if (!session || isRecent(signedInAtOf(session))) return null;
  return NextResponse.json({ error: "reauth_required", error_description: SIGN_IN_AGAIN }, { status: 403 });
}

export async function proxy(request: NextRequest) {
  if (PROBES.has(request.nextUrl.pathname)) return NextResponse.next();
  if (isApiPath(request.nextUrl.pathname)) return NextResponse.next();
  const authConfig = resolveAuthConfig();
  /* THE SECURITY TAB IS REDIRECTED HERE, NOT BY ITS PAGE, WHEN KHIPU HOLDS NO
     CREDENTIALS (OIDC or no sign-in). The page used to `redirect("/account")`, but
     it is async under the dashboard's `loading.tsx`, so by then the loading shell
     had been flushed and the redirect reached the browser as a client navigation
     after `DOMContentLoaded`: a document replaced under whoever was already asking
     it a question ("Execution context was destroyed", intermittently, in the smoke
     suite). A proxy redirect is an HTTP 307 before any byte of the page. The mode
     is the whole condition (`securityApplies`), the page keeps its own check as the
     backstop, and like the rest of this file this is convenience, not enforcement. */
  if (request.nextUrl.pathname === "/account/security" && authConfig.mode !== "auth0") {
    return NextResponse.redirect(new URL("/account", request.nextUrl.origin));
  }
  /* THE NATIVE APP'S TOKEN ENDPOINT, WHICH HAS NO COOKIE TO SHOW (ADR-0045). A redirect to
     sign in would answer an app's refresh with a login page. One exact path: it takes a code
     or a refresh token and decides on that alone. ONLY WHERE THERE IS A SIGN-IN: in
     single-user mode it falls through to the host check below, or a page that rebinds its own
     name could turn a code into an App Session. `/oauth/authorize` is not exempt anywhere: it
     needs the session this file sends a visitor to get. */
  const signsIn = authConfig.mode === "oidc" || authEnabled;
  if (signsIn && request.nextUrl.pathname === APP_TOKEN_PATH) return NextResponse.next();
  if (signsIn) {
    const forwarded = await forwardToApp(request);
    if (forwarded) return forwarded;
  }
  /* One list of public pages for both providers. `/signup` is the exception under
     OIDC: it has no form there, so the adapter sends it on to the provider. */
  const isPublic = PUBLIC_PAGES.has(request.nextUrl.pathname);
  if (authConfig.mode === "oidc" && (!isPublic || request.nextUrl.pathname === "/signup")) {
    return oidcProxy(request, authConfig);
  }
  if (isPublic) return NextResponse.next();

  /* SINGLE-USER MODE HAS NO LOGIN, SO THE NAME THE BROWSER USED IS CHECKED (X-b0ab212816). A page
     that re-points its own hostname at a loopback Khipu (DNS rebinding) is otherwise same-origin
     with it and reads the whole dashboard as the sole user. `lib/auth/hosts.ts` has the policy. */
  if (!authEnabled) {
    const refusal = hostRefusal({
      /* nextUrl is built from the same header; the fallback is for a transport that carries the
         authority another way (HTTP/2's :authority), where `host` can be absent. */
      host: request.headers.get("host") ?? request.nextUrl.host,
      forwardedHost: request.headers.get("x-forwarded-host"),
      origin: request.headers.get("origin"),
    }, process.env);
    if (refusal) return new NextResponse(refusal, { status: 421, headers: { "content-type": "text/plain; charset=utf-8" } });
    return (await forwardToApp(request)) ?? NextResponse.next();
  }

  if (await endedSdkSession(request)) return NextResponse.redirect(new URL("/auth/logout", request.nextUrl.origin));
  const refused = await refuseSdkRoute(request);
  if (refused) return refused;

  const authResponse = await auth0.middleware(request);
  await auditPasskeyEnrolment(request, authResponse);

  // Send an anonymous visitor to the login page instead of letting the page
  // render and throw. This is CONVENIENCE, not enforcement: skipping it would
  // produce a 500 from currentScope(), never a data leak, which is the right
  // way round for a redirect to fail.
  const { pathname } = request.nextUrl;
  if (!pathname.startsWith("/auth/")) {
    const session = await auth0.getSession(request);
    if (!session) {
      /* KHIPU'S OWN PAGE, NOT AUTH0'S (khipu-private#306). `returnTo` is cut to a path on this
         site: the value is built from the request, but `safeReturnTo` is what
         guarantees an absolute URL or `//host` can never ride along. A direct
         `/auth/login` still hands off to Universal Login, since `/auth/*` is
         skipped by this branch. Signing out returns to `/`, which lands here. */
      const login = new URL("/login", request.nextUrl.origin);
      login.searchParams.set("returnTo", safeReturnTo(pathname + request.nextUrl.search));
      return NextResponse.redirect(login);
    }
    /* A SESSION THE OWNER ENDED IS SIGNED OUT HERE (ADR-0040), and this one IS
       enforcement's partner rather than convenience: the cookie is the whole
       session, so the SDK's own logout is the only thing that clears it, and a page
       can only refuse. `current.ts` refuses too, for whatever gets past. One indexed
       read per signed-in request, the price of a stateless cookie that can be ended. */
    if (await credentialEnded(session.user.sub, auth0SessionCreatedAt(session))) {
      return NextResponse.redirect(new URL("/auth/logout", request.nextUrl.origin));
    }
  }

  return authResponse;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)"],
};
