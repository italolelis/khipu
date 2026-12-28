import { decodeJwt } from "jose";

/* ---------------------------------------------------------------------------
   A RECENT SIGN-IN, FOR THE CHANGES THAT DECIDE WHO GETS IN (khipu-private#327).

   Any live session could change the sign-in email, add or remove a way of
   signing in, add or remove a second step, or mint an access token. Someone at an
   unlocked laptop with Khipu open could add their own passkey, remove the owner's,
   and keep the account. OWASP ASVS 5.0.0 7.5.1 (L2) asks for "full
   re-authentication before allowing modifications to sensitive account
   attributes"; GitHub's sudo mode is the comparable (docs/research/account-page-research.md
   § 6).

   THE PROOF IS WHEN THE PERSON LAST PROVED WHO THEY ARE, read from the session
   the SDK keeps in an encrypted cookie (`signedInAtOf`):

     - the ID token's `auth_time`, when it has one. Auth0 sends it after a `max_age`
       or `prompt=login` request and promises nothing otherwise
       (https://auth0.com/docs/authenticate/login/max-age-reauthentication);
     - otherwise the moment the session was created.

   THE FALLBACK IS SOUND ONLY BECAUSE NO SESSION CAN BE CREATED WITHOUT ASKING. A
   code or a passkey on Khipu's own sign-in page is always a proof. The redirect to
   Auth0's screen is the one path that can sign someone in silently, through the
   single sign-on session Auth0 keeps — so EVERY such redirect sends `max_age`
   (`SIGN_IN_MAX_AGE_SECONDS`, in `domains.ts`), and Auth0 then puts the ORIGINAL
   authentication time in `auth_time`. A session minted silently from a two-day-old
   sign-in reads as two days old, never as now. Without that, the fallback would be
   a way round this whole file; `domains.test.ts` pins that the redirect sends it.

   The fallback exists for the code and passkey sign-ins, whose tokens are not
   documented to carry `auth_time`: without it, the passkey offered right after
   signing up with an emailed code was refused seconds after the code proved who
   the person was. A session older than the window reads as stale either way.

   UNDER OIDC (ADR-0018) THE SESSION IS KHIPU'S OWN, and the fallback is narrower:
   `signedInAt` is the provider's `auth_time`, else the callback's time ONLY when that
   login was an explicit `prompt=login`, else null — never a stale proof. Ordinary
   redirects send the same `max_age`, so a silent SSO session carries its real age.

   SIGNING IN AGAIN IS `prompt=login&max_age=0`. Both, as Auth0 recommends: the
   prompt forces the screen, and `max_age=0` is what guarantees `auth_time` and
   resists a request that had its prompt stripped on the way.

   PURE, AND SAFE TO IMPORT IN THE BROWSER: the page builds the same link the
   Service's refusal carries.
--------------------------------------------------------------------------- */

/**
 * How long a sign-in counts as recent: 15 minutes. GitHub's sudo mode allows two
 * hours and OWASP names no figure; this is long enough to finish one sitting of
 * account changes and short enough that a session left open over lunch is not.
 */
export const REAUTH_WINDOW_SECONDS = 15 * 60;
const WINDOW_WORDS = `${REAUTH_WINDOW_SECONDS / 60} minutes`;

/**
 * `max_age` on every redirect to the sign-in provider's screen — Auth0's, or an OIDC
 * provider's from `lib/auth/oidc.ts`: 30 days. ANY value makes the provider return
 * `auth_time`, which is the point (see above); a long one means it
 * almost never forces a sign-in the person did not ask for — only when the single
 * sign-on session behind the redirect is itself older than a month.
 */
export const SIGN_IN_MAX_AGE_SECONDS = 30 * 86_400;

/**
 * What an adapter knows about the person's sign-in, handed to a Service. A union
 * rather than an optional number, so a caller cannot forget it and pass by
 * accident: "off" is an instance with no sign-in at all (nothing to repeat), and
 * "on" carries the time, or null when the session holds no proof of one.
 */
export type SignInProof = { auth: "off" } | { auth: "on"; signedInAt: number | null };

/** The parts of the SDK's session this reads, so a test can hand one over without the SDK. */
export type SessionLike = { tokenSet?: { idToken?: string }; internal?: { createdAt?: number } } | null | undefined;

/** When the person behind `session` last proved who they are; null when there is no session. */
export function signedInAtOf(session: SessionLike): number | null {
  if (!session) return null;
  const created = session.internal?.createdAt;
  return authTimeOf(session.tokenSet?.idToken) ?? (typeof created === "number" ? created : null);
}

/** `auth_time` from an ID token, or null when it is missing, malformed or not a token. */
export function authTimeOf(idToken: string | undefined): number | null {
  if (!idToken) return null;
  try {
    const at = decodeJwt(idToken).auth_time;
    return typeof at === "number" && Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/**
 * Clock drift tolerated between Auth0 and this server before a sign-in "from the
 * future" is refused: one minute, the same order as the leeway JWT libraries allow
 * for `iat` and `nbf`. Larger and a forged future `auth_time` buys more time; smaller
 * and a server running a little slow refuses a sign-in that just happened.
 */
const SKEW_SECONDS = 60;

export function isRecent(signedInAt: number | null, now: number = Math.floor(Date.now() / 1000)): boolean {
  if (signedInAt === null) return false;
  /* A sign-in from the future is a wrong clock or a forged token, not a proof. */
  if (signedInAt > now + SKEW_SECONDS) return false;
  return now - signedInAt <= REAUTH_WINDOW_SECONDS;
}

/** Where the account page returns to after signing in again, and the notice it shows there. */
export const REAUTH_RETURN = "/account?reauth=done";

/** The sign-in screen, forced, and back to the account page, or to `returnTo`, a path on this site. */
export function reauthUrl(returnTo: string = REAUTH_RETURN): string {
  const params = new URLSearchParams({ prompt: "login", max_age: "0", returnTo });
  return `/auth/login?${params}`;
}

/** What a refused change says. The link beside it is `reauthUrl()`. */
export const SIGN_IN_AGAIN =
  `For your security, sign in again before changing this. It takes a moment, and covers the next ${WINDOW_WORDS} of changes.`;

/** What the account page says once the browser is back, and only if the sign-in really is recent. */
export const REAUTH_DONE =
  `You signed in again. For the next ${WINDOW_WORDS} you can change your email, how you sign in and your access tokens.`;

/** The same, under OIDC (ADR-0018): the email and how you sign in are the provider's, so only tokens are named. */
export const REAUTH_DONE_MANAGED =
  `You signed in again. For the next ${WINDOW_WORDS} you can create and revoke your access tokens.`;

/**
 * The notice for a page reached back from signing in again: said only when the
 * query says that is where the browser came from AND the session says it is true.
 * A crafted `?reauth=done`, or the same page reloaded after the window, says nothing.
 */
export function returnNotice(query: string | undefined, proof: SignInProof | null, now?: number): string | null {
  if (query !== "done" || proof?.auth !== "on") return null;
  return isRecent(proof.signedInAt, now) ? REAUTH_DONE : null;
}
