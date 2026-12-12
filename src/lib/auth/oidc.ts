/* ---------------------------------------------------------------------------
   The OIDC sign-in adapter: `/auth/login`, `/auth/callback`, `/auth/logout`, and
   the session cookie behind every other page. ADR-0018.

   NOT THE AUTH0 SDK, AND NOT A SESSION LIBRARY. Reusing the Auth0 SDK would bind a
   generic provider to Auth0's routes and tenant; a session library would store the
   provider's tokens, and Khipu needs identity only. So openid-client speaks the
   protocol (PKCE S256, state, nonce, the ID token checked against the issuer's
   keys) and Khipu owns one encrypted cookie holding CLAIMS: the provider's tokens
   die with the callback.

   Discovery and the issuer's signing keys are cached per process by openid-client;
   a failed discovery is dropped from the cache so the next request retries it.
--------------------------------------------------------------------------- */
import { nowSeconds } from "@/lib/clock";
import * as oidc from "openid-client";
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { isLoopback, type OidcConfig } from "./config";
import { safeReturnTo } from "./passwordless-flow";
import { SIGN_IN_MAX_AGE_SECONDS } from "./recent-sign-in";
import { credentialEnded } from "./access";

type Config = OidcConfig;

export const OIDC_COOKIE = "__Host-khipu-oidc";
/* WHEN THIS BROWSER LAST SIGNED OUT (X-243fdca6c8). A request already in flight at logout can
   still roll the session cookie, and its Set-Cookie, landing after logout's, put the session
   back. The marker outlives that: a session created before it is no session, whichever order
   the browser applied the two. Per browser, which is what logout means; ending every device
   is the reader's cutoff (ADR-0040). Lives as long as any session it could outlive. */
export const OIDC_SIGNED_OUT_COOKIE = "__Host-khipu-signed-out";
/* ONE TRANSACTION COOKIE PER LOGIN, named by its state, as the Auth0 SDK's `__txn_<state>` is.
   When a session expires, a second tab or an RSC prefetch starts a login of its own; with one
   shared cookie the last to start overwrote the rest, their callbacks failed the state check,
   and the failure page cleared the survivor's cookie too. */
const TRANSACTION_PREFIX = "__Host-khipu-oidc-login-";
const transactionCookie = (state: string) => `${TRANSACTION_PREFIX}${state}`;
// openid-client's states are base64url; anything else in the query names no cookie of ours.
const STATE_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/* AND A CAP ON HOW MANY ARE LIVE. Each lives ten minutes in the browser, and a burst of
   tabs each starts one; past this many, starting another clears the older ones rather
   than letting the Cookie header grow towards the server's limit (a 431 for every page).
   Four covers a few tabs racing an expiry; a fifth costs the oldest a fresh redirect. */
const MAX_LIVE_TRANSACTIONS = 4;

/** The callback's `state`, when it is shaped like one we issued. */
function callbackState(request: NextRequest): string | null {
  const state = request.nextUrl.searchParams.get("state");
  return state && STATE_SHAPE.test(state) ? state : null;
}

// The Auth0 SDK's defaults (abstract-session-store), which is what Khipu's Auth0
// sessions get today: the spec asks for the same lifetimes under either provider.
const ROLLING_SECONDS = 86_400;
const ABSOLUTE_SECONDS = 3 * ROLLING_SECONDS;
// How long a reader has between leaving for the provider and coming back. Ten
// minutes covers a password, a second step and a passkey prompt; past it, the
// abandoned login transaction (verifier, state, nonce) is no longer accepted.
const LOGIN_TRANSACTION_SECONDS = 600;
// Per request to the provider (discovery, keys, the code exchange). openid-client
// waits 30s by default; a sign-in stalled that long reads as a hang, so the error
// page arrives after ten.
const PROVIDER_TIMEOUT_SECONDS = 10;

/* How old a session cookie must be before a request re-issues it. Re-sealed on every request,
   one tab's slow response could put back a cookie another tab had just replaced (a fresh
   step-up, or another reader's sign-in); hourly keeps the one-day rolling limit within an
   hour and leaves that race only at the moment a roll is due. */
const RESEAL_AFTER_SECONDS = 3_600;

const COOKIE = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };

export type OidcSession = {
  sub: string;
  issuer: string;
  email?: string;
  name?: string;
  email_verified: boolean;
  createdAt: number;
  /** The provider's `auth_time`, or null when it cannot prove when the reader last signed in. */
  signedInAt: number | null;
};

type LoginTransaction = {
  verifier: string;
  state: string;
  nonce: string;
  /** The redirect forced a fresh login (`prompt=login`), so a missing `auth_time` means "now". */
  explicit: boolean;
  returnTo: string;
};

/* What a cookie is FOR is bound into its audience, so a login transaction cannot
   be replayed as a session even though both are sealed with the same key. */
type Purpose = "session" | "login";


const discoveries = new Map<string, Promise<oidc.Configuration>>();

function discover(config: Config): Promise<oidc.Configuration> {
  const key = JSON.stringify([config.issuer, config.clientId, config.clientSecret]);
  const cached = discoveries.get(key);
  if (cached) return cached;

  const url = new URL(config.issuer);
  // Plain HTTP only for an issuer on this machine (`resolveAuthConfig` refused any other).
  const loopback = isLoopback(url);
  // Basic is OIDC discovery's default; some providers advertise post only.
  const authenticate: oidc.ClientAuth = (server, client, body, headers) => {
    const methods = server.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
    const method = methods.includes("client_secret_basic") ? oidc.ClientSecretBasic : oidc.ClientSecretPost;
    method(config.clientSecret)(server, client, body, headers);
  };
  const pending = oidc.discovery(url, config.clientId, config.clientSecret, authenticate, {
    execute: [oidc.enableNonRepudiationChecks, ...(loopback ? [oidc.allowInsecureRequests] : [])],
    timeout: PROVIDER_TIMEOUT_SECONDS,
  }).catch((error: unknown) => {
    discoveries.delete(key);
    throw error;
  });
  discoveries.set(key, pending);
  return pending;
}

const keyOf = (config: Config) => createHash("sha256").update(config.sessionSecret).digest();
const audienceOf = (config: Config, purpose: Purpose) => `${config.clientId}:${purpose}`;

function encryptClaims(config: Config, claims: JWTPayload, purpose: Purpose, expiresAt: number): Promise<string> {
  return new EncryptJWT(claims)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer(config.issuer)
    .setAudience(audienceOf(config, purpose))
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .encrypt(keyOf(config));
}

async function decryptClaims(config: Config, value: string, purpose: Purpose): Promise<JWTPayload> {
  const { payload } = await jwtDecrypt(value, keyOf(config), {
    issuer: config.issuer,
    audience: audienceOf(config, purpose),
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  return payload;
}

const optionalString = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The session claims, or null for anything a session cookie we wrote could not contain. */
function parseSession(payload: JWTPayload): OidcSession | null {
  const { sub, issuer, createdAt, signedInAt, email_verified } = payload;
  if (typeof sub !== "string" || typeof issuer !== "string" || typeof createdAt !== "number") return null;
  if (typeof email_verified !== "boolean") return null;
  if (signedInAt !== null && typeof signedInAt !== "number") return null;
  return {
    sub, issuer, createdAt, signedInAt, email_verified,
    email: optionalString(payload.email), name: optionalString(payload.name),
  };
}

function parseTransaction(payload: JWTPayload): LoginTransaction {
  const { verifier, state, nonce, explicit, returnTo } = payload;
  if (typeof verifier !== "string" || typeof state !== "string" || typeof nonce !== "string" ||
    typeof explicit !== "boolean" || typeof returnTo !== "string") {
    throw new Error("Malformed login transaction");
  }
  return { verifier, state, nonce, explicit, returnTo };
}

/** The marker is Unix seconds written by `nowSeconds()`: 10 digits until the year 2286. Twelve digits is
 *  the most that is still a safe integer with room to spare (a 16-digit value could lose precision in
 *  `Number`), and a longer or non-numeric cookie is somebody else's value, read as no marker. */
const MAX_MARKER_DIGITS = 12;
const SIGNED_OUT_MARKER = new RegExp(`^\\d{1,${MAX_MARKER_DIGITS}}$`);

/** The marker's time, or null for none or anything that is not one. */
const signedOutAtOf = (value: string | undefined): number | null =>
  value && SIGNED_OUT_MARKER.test(value) ? Number(value) : null;

/** The session in a cookie and when that cookie was sealed, or null for anything else. */
async function readSealedSession(
  config: Config, value: string | undefined, signedOut?: string,
): Promise<{ session: OidcSession; sealedAt: number } | null> {
  if (!value) return null;
  try {
    const payload = await decryptClaims(config, value, "session");
    const session = parseSession(payload);
    // The cookie's own expiry rolls; the absolute limit is counted from sign-in.
    if (!session || session.createdAt + ABSOLUTE_SECONDS <= nowSeconds()) return null;
    // Created before this browser signed out: a roll that landed late (X-243fdca6c8).
    const signedOutAt = signedOutAtOf(signedOut);
    if (signedOutAt !== null && session.createdAt <= signedOutAt) return null;
    return { session, sealedAt: typeof payload.iat === "number" ? payload.iat : 0 };
  } catch {
    return null;
  }
}

export async function readOidcSession(
  config: Config, value: string | undefined, signedOut?: string,
): Promise<OidcSession | null> {
  return (await readSealedSession(config, value, signedOut))?.session ?? null;
}

/** Email and subject alone cannot identify a user across independent issuers. */
export function oidcIdentityKey(issuer: string, sub: string): string {
  return `oidc:${issuer}#${sub}`;
}

async function setSession(response: NextResponse, config: Config, session: OidcSession) {
  const expiresAt = Math.min(nowSeconds() + ROLLING_SECONDS, session.createdAt + ABSOLUTE_SECONDS);
  response.cookies.set(OIDC_COOKIE, await encryptClaims(config, session, "session", expiresAt), {
    ...COOKIE, expires: new Date(expiresAt * 1000),
  });
}

function clearCookie(response: NextResponse, name: string): NextResponse {
  response.cookies.set(name, "", { ...COOKIE, maxAge: 0 });
  return response;
}

/** `returnTo` from the query, cut to a path on this site. */
const requestedReturnTo = (request: NextRequest) =>
  safeReturnTo(request.nextUrl.searchParams.get("returnTo") ?? undefined);

/** Off to `/auth/login`, which hands the reader to the provider and brings them back to `returnTo`. */
function redirectToLogin(config: Config, returnTo: string): NextResponse {
  const url = new URL("/auth/login", config.appBaseUrl);
  url.searchParams.set("returnTo", returnTo);
  return NextResponse.redirect(url);
}

async function logout(request: NextRequest, config: Config): Promise<NextResponse> {
  const signInPage = new URL("/login", config.appBaseUrl).href;
  let destination = config.logoutUrl ?? signInPage;
  try {
    const endpoint = (await discover(config)).serverMetadata().end_session_endpoint;
    if (endpoint) {
      // No ID token is kept, so no `id_token_hint`; RP-Initiated Logout then requires `client_id`.
      const url = new URL(endpoint);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("post_logout_redirect_uri", signInPage);
      destination = url.href;
    }
  } catch { /* An unreachable issuer must never prevent local sign-out. */ }
  const response = clearCookie(NextResponse.redirect(destination), OIDC_COOKIE);
  response.cookies.set(OIDC_SIGNED_OUT_COOKIE, String(nowSeconds()), { ...COOKIE, maxAge: ABSOLUTE_SECONDS });
  // Any login still in flight ends with the session it would have created.
  for (const { name } of request.cookies.getAll()) {
    if (name.startsWith(TRANSACTION_PREFIX)) clearCookie(response, name);
  }
  return response;
}

/**
 * A page the reader navigated to, as opposed to a fetch the page made: the jobs poll, the
 * refresh triggers, an RSC payload or a server action. Only a navigation can follow the
 * provider's login screen, so only a navigation is sent there. No `Sec-Fetch-Mode` at all
 * (an older browser, curl) counts as a navigation: it is the case that loses nothing.
 */
function isNavigation(request: NextRequest): boolean {
  const mode = request.headers.get("sec-fetch-mode");
  if (request.headers.has("rsc") || request.headers.has("next-action")) return false;
  return mode === null || mode === "navigate";
}

async function login(request: NextRequest, config: Config): Promise<NextResponse> {
  const client = await discover(config);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  // The step-up redirect (khipu-private#327) forces a real login; an ordinary one carries Auth0's max_age.
  const explicit = request.nextUrl.searchParams.get("prompt") === "login";
  const response = NextResponse.redirect(oidc.buildAuthorizationUrl(client, {
    redirect_uri: new URL("/auth/callback", config.appBaseUrl).href,
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    max_age: String(explicit ? 0 : SIGN_IN_MAX_AGE_SECONDS),
    ...(explicit ? { prompt: "login" } : {}),
  }));
  const transaction: LoginTransaction = { verifier, state, nonce, explicit, returnTo: requestedReturnTo(request) };
  const sealed = await encryptClaims(config, transaction, "login", nowSeconds() + LOGIN_TRANSACTION_SECONDS);
  const live = request.cookies.getAll().filter(({ name }) => name.startsWith(TRANSACTION_PREFIX));
  if (live.length >= MAX_LIVE_TRANSACTIONS) for (const { name } of live) clearCookie(response, name);
  response.cookies.set(transactionCookie(state), sealed, { ...COOKIE, maxAge: LOGIN_TRANSACTION_SECONDS });
  return response;
}

type ProfileClaims = Pick<OidcSession, "email" | "name" | "email_verified">;

/**
 * Email, its verification and name: from the ID token, or from userinfo when it omits them.
 *
 * SOME PROVIDERS KEEP THE ID TOKEN MINIMAL. Authelia 4.39 by default puts these claims only in
 * userinfo, and read from the ID token alone, every first sign-in there was "check your inbox"
 * (absent `email_verified` is false, khipu-private#304). So when the ID token has no `email_verified`,
 * userinfo is asked once, with the access token that is then dropped; openid-client refuses
 * a userinfo response for any other subject.
 *
 * THE EMAIL AND ITS FLAG COME FROM ONE SOURCE. Userinfo's `email_verified` vouches for
 * userinfo's address; laid over the ID token's, it would confirm an address nobody confirmed.
 *
 * A FAILED USERINFO READ IS "THE PROVIDER DID NOT SAY", which is false, not a failed sign-in:
 * a known reader still gets in and a new one waits at the unconfirmed state (khipu-private#304), with the
 * failure in the log for the operator.
 */
async function profileClaims(
  client: oidc.Configuration, tokens: oidc.TokenEndpointResponse, claims: oidc.IDToken,
): Promise<ProfileClaims> {
  const name = optionalString(claims.name);
  const email = optionalString(claims.email);
  if (typeof claims.email_verified === "boolean") return { email, name, email_verified: claims.email_verified };
  if (!client.serverMetadata().userinfo_endpoint) return { email, name, email_verified: false };
  try {
    const info = await oidc.fetchUserInfo(client, tokens.access_token, claims.sub);
    const fromUserinfo = optionalString(info.email);
    return fromUserinfo
      ? { email: fromUserinfo, name: name ?? optionalString(info.name), email_verified: info.email_verified === true }
      : { email, name: name ?? optionalString(info.name), email_verified: false };
  } catch (error) {
    console.error("OIDC userinfo could not be read; the email counts as unconfirmed:", describeFailure(error));
    return { email, name, email_verified: false };
  }
}

async function callback(request: NextRequest, config: Config): Promise<NextResponse> {
  const client = await discover(config);
  const state = callbackState(request);
  const value = state ? request.cookies.get(transactionCookie(state))?.value : undefined;
  if (!state || !value) throw new Error("Missing login transaction");
  const transaction = parseTransaction(await decryptClaims(config, value, "login"));
  const tokens = await oidc.authorizationCodeGrant(
    client, new URL(request.nextUrl.pathname + request.nextUrl.search, config.appBaseUrl),
    {
      pkceCodeVerifier: transaction.verifier, expectedState: transaction.state,
      expectedNonce: transaction.nonce, idTokenExpected: true,
    },
  );
  const claims = tokens.claims();
  if (!claims) throw new Error("No ID token in the token response");
  const now = nowSeconds();
  /* AN OMITTED auth_time PROVES NOTHING, whatever the request asked for (X-cf56ff1970). This used
     to read `now` after an explicit prompt=login, but `explicit` is the REQUEST's own parameter: a
     provider that ignores prompt=login and max_age=0 silently signs a live single-sign-on session
     back in and sends no auth_time, so a borrowed session could press "sign in again" and mint
     tokens without a credential. Null is "no proof of a sign-in", which the step-up gate refuses
     and the provider's own login screen fixes. An old one still signs in; the sensitive
     Operations are what enforce recency. */
  const signedInAt = typeof claims.auth_time === "number" ? claims.auth_time : null;
  const response = NextResponse.redirect(new URL(transaction.returnTo, config.appBaseUrl));
  await setSession(response, config, {
    /* The issuer the provider SIGNED, which openid-client has already checked against
       discovery, rather than `OIDC_ISSUER` as typed. For an issuer that is a bare origin,
       "https://h" and "https://h/" both pass discovery (openid-client compares URL forms),
       and keyed on the typed one, editing that slash gave every reader a new, empty Khipu. */
    sub: claims.sub, issuer: claims.iss, createdAt: now, signedInAt,
    ...await profileClaims(client, tokens, claims),
  });
  /* A sign-in ends any sign-out marker: this session postdates it. Cleared whether or not
     the request carried one, which costs a header and needs no read of it. */
  clearCookie(response, OIDC_SIGNED_OUT_COOKIE);
  return clearCookie(response, transactionCookie(state));
}

/**
 * A sign-in failure for the operator's log. Never the error object: openid-client's
 * causes can carry provider tokens. A provider's own refusal (a client registered for
 * another authentication method, a wrong secret) is its OAuth `error` and
 * `error_description`, which carry no token and are the only part that says WHY;
 * openid-client's message for it is generic.
 */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown error";
  const summary = `${error.name}: ${error.message}`;
  // The two shapes of an OAuth error: the token endpoint's body, and the callback's own query.
  if (!(error instanceof oidc.ResponseBodyError) && !(error instanceof oidc.AuthorizationResponseError)) return summary;
  return `${summary} (${error.error}${error.error_description ? `: ${error.error_description}` : ""})`;
}

/** The provider refused this reader at the authorization step (its client policy), not a fault. */
const isRefusal = (error: unknown) =>
  error instanceof oidc.AuthorizationResponseError && error.error === "access_denied";

/* THE TWO PAGES BELOW ARE PLAIN HTML, NOT REACT VIEWS, on purpose: they are answered by the
   proxy before any page renders, for a reader who has no session yet, so there is no frame or
   design-system page to put them in. The head makes them readable on a phone and in either
   colour scheme. */
/* The look of the app's sign-in card (`AuthCard`), in a few lines of CSS: a centred card,
   the system font, and the same two colour schemes, so a refusal does not read as a crash. */
const PAGE_STYLE = "body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.5 system-ui,sans-serif;" +
  "background:#fbfbf9;color:#111}main{width:min(360px,calc(100vw - 32px));padding:28px;border:1px solid #e4e4e0;" +
  "border-radius:14px;background:#fff}h1{font-size:22px;line-height:1.2;margin:0 0 10px}p{margin:0 0 20px;color:#555}" +
  "a{display:block;text-align:center;padding:9px;border-radius:8px;background:#111;color:#fff;text-decoration:none}" +
  "@media (prefers-color-scheme:dark){body{background:#111;color:#eee}main{background:#1a1a1a;border-color:#333}" +
  "p{color:#aaa}a{background:#eee;color:#111}}";

/** A page the proxy answers itself, with one way on. */
const standalonePage = (title: string, heading: string, text: string, link: { href: string; label: string }) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">' +
  `<title>${title}</title><style>${PAGE_STYLE}</style></head><body><main><h1>${heading}</h1><p>${text}</p>` +
  `<a href="${link.href}">${link.label}</a></main></body></html>`;

/* NO "SIGN IN" LINK HERE ON PURPOSE: it would go straight back to the provider, which would
   refuse the same identity again. Signing out (of Khipu and, where it can, the provider) is
   how a reader tries another account; admission itself is the provider's (khipu-private#394 story 13). */
const SIGN_IN_REFUSED_PAGE = standalonePage("Sign-in refused", "Your sign-in provider did not let you in",
  "The account you signed in with is not allowed into this Khipu. Ask whoever runs it to let that " +
  "account in, or sign out and use another.", { href: "/auth/logout", label: "Sign out" });

const SIGN_IN_FAILED_PAGE = standalonePage("Sign-in unavailable", "Sign-in could not be completed",
  "Your sign-in provider may be unreachable, or the sign-in response could not be verified. Try signing in again.",
  { href: "/auth/login", label: "Sign in" });

/**
 * Every request outside the probes, the API and the public pages, under OIDC.
 * `proxy.ts` decides which requests those are, for both providers.
 */
export async function oidcProxy(
  request: NextRequest, config: Config,
  /** Whether the reader ended this session (ADR-0040); a seam for tests of the cookie alone. */
  ended: (key: string, createdAt: number) => Promise<boolean> = credentialEnded,
): Promise<NextResponse> {
  const path = request.nextUrl.pathname.replace(/\/$/, "");
  if (path === "/signup") {
    // There is no registration form under OIDC: the provider decides who may enter.
    return redirectToLogin(config, requestedReturnTo(request));
  }
  if (path === "/auth/logout") return logout(request, config);
  if (path === "/auth/login" || path === "/auth/callback") {
    try {
      return path === "/auth/login" ? await login(request, config) : await callback(request, config);
    } catch (error) {
      console.error("OIDC sign-in failed:", describeFailure(error));
      const refused = isRefusal(error);
      const response = new NextResponse(refused ? SIGN_IN_REFUSED_PAGE : SIGN_IN_FAILED_PAGE, {
        status: refused ? 403 : 502,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
      // Only THIS login's transaction: another tab's may still be on its way back.
      const state = path === "/auth/callback" ? callbackState(request) : null;
      return state ? clearCookie(response, transactionCookie(state)) : response;
    }
  }
  // The Auth0 SDK's other routes (and its /me, /my-org proxies) are not mounted here.
  if (path.startsWith("/auth/")) return new NextResponse(null, { status: 404 });

  const cookie = request.cookies.get(OIDC_COOKIE)?.value;
  let sealed = await readSealedSession(config, cookie, request.cookies.get(OIDC_SIGNED_OUT_COOKIE)?.value);
  /* A SESSION THE READER ENDED IS NO SESSION (ADR-0040): created before their cutoff, it is
     handled exactly as a missing one below, and its cookie cleared. One indexed read per
     signed-in request: the cookie is stateless, and this is what lets one be ended. */
  if (sealed && await ended(oidcIdentityKey(sealed.session.issuer, sealed.session.sub), sealed.session.createdAt)) {
    sealed = null;
  }
  if (!sealed) {
    const returnTo = safeReturnTo(request.nextUrl.pathname + request.nextUrl.search);
    // A navigation goes straight to the provider, so an expired session is renewed by its SSO
    // without a password (khipu-private#394 story 20).
    /* A cookie that was presented and refused (expired, tampered, ended) is cleared, so the
       browser stops offering it; one that was never there sets nothing. */
    const withoutSession = (r: NextResponse) => (cookie ? clearCookie(r, OIDC_COOKIE) : r);
    if (isNavigation(request)) return withoutSession(redirectToLogin(config, returnTo));
    /* A background request goes to Khipu's own /login, as under Auth0, and starts nothing: sent
       to /auth/login, each poll minted a transaction cookie it could never complete. */
    const url = new URL("/login", config.appBaseUrl);
    url.searchParams.set("returnTo", returnTo);
    return withoutSession(NextResponse.redirect(url));
  }
  const response = NextResponse.next();
  if (nowSeconds() - sealed.sealedAt >= RESEAL_AFTER_SECONDS) await setSession(response, config, sealed.session);
  return response;
}
