import { cookies } from "next/headers";
import { hasSignInProvider, resolveAuthConfig, type OidcConfig } from "./config";
import { readOidcSession, OIDC_COOKIE, OIDC_SIGNED_OUT_COOKIE, oidcIdentityKey } from "./oidc";
import { auth0, authEnabled } from "@/lib/auth0";
import { signedInAtOf, type SignInProof } from "@/lib/auth/recent-sign-in";
import { nowSeconds } from "@/lib/clock";
import { globalScope, scopeFor, type Scope, type UserId } from "@/lib/scope";
import {
  auth0SessionCreatedAt, resolveOidcSignIn, resolveSignIn, type SignInProfile, type SignInRefusal, type SignInResult,
} from "@/lib/auth/sign-in";

/* ---------------------------------------------------------------------------
   Who is making this request.

   Three modes, one seam. All produce a Scope, and everything downstream is
   identical — which is the entire reason the Scope was introduced before the
   authentication was.

     OIDC         Verified cookie claims resolve by issuer and subject, never email.

     HOSTED       Auth0 is configured. The session's `sub` resolves to our
                  surrogate id, creating the user row on first sight.

     SELF-HOSTED  No sign-in provider configured. Exactly one user may exist, and that
                  is who you are.

   EACH QUESTION BRANCHES ON THE MODE ONCE, HERE, and nowhere downstream. A session
   object per provider was considered and not built: the three modes answer different
   questions (OIDC has no Auth0 subject, single-user no session at all), so a shared
   interface would be a set of methods each mode half-refuses, and these five
   functions are the whole of what would sit behind it. `authEnabled` means Auth0 ONLY;
   "does anyone sign in" is `hasSignInProvider()` (ADR-0018).

   The refusal branches matter more than the happy path. With no session, or
   with several users and no way to tell them apart, this THROWS rather than
   picking someone. Silently answering as whoever happens to be first is
   precisely the failure the multi-tenancy work exists to prevent, and it would
   look like a perfectly working page.
--------------------------------------------------------------------------- */

export class NoUserError extends Error {}
export class AmbiguousUserError extends Error {}
export class NotAuthenticatedError extends Error {}
/** Signed in with the provider, but its email is unconfirmed, so there is no Khipu user (khipu-private#304).
 *  A page that can say so catches this; anything else treats it as not signed in. */
export class EmailUnconfirmedError extends NotAuthenticatedError {
  constructor(readonly email: string | null) {
    super("The sign-in's email is not confirmed yet.");
  }
}

/**
 * The session is one the user ended, or a sign-in they removed (ADR-0040). The proxy
 * signs an ended one out before a page runs; this is the backstop for whatever reaches
 * here anyway, so it is a refusal to sign in and never a figure for someone it no longer is.
 */
export class SignedOutError extends NotAuthenticatedError {
  constructor(readonly why: SignInRefusal["status"]) {
    super(why === "ended" ? "This session was signed out." : "This sign-in was removed from its Khipu.");
  }
}

/** A refusal is a throw from here on: every caller below wants a user or the wait. */
function admitted(result: SignInResult | SignInRefusal): SignInResult {
  if (result.status === "ended" || result.status === "removed") throw new SignedOutError(result.status);
  return result;
}

/** The session's claims as a sign-in profile. `email_verified` is the provider's, and absent is false. */
function profileOf(user: Record<string, unknown>): SignInProfile {
  return {
    email: typeof user.email === "string" ? user.email : undefined,
    name: typeof user.name === "string" ? user.name : undefined,
    emailVerified: user.email_verified === true,
  };
}

async function currentOidcSession(config: OidcConfig) {
  const jar = await cookies();
  return readOidcSession(config, jar.get(OIDC_COOKIE)?.value, jar.get(OIDC_SIGNED_OUT_COOKIE)?.value);
}

/**
 * Signed in, or waiting for the provider to confirm the email (khipu-private#304).
 * `currentUserId` collapses the second into a throw; the dashboard asks this instead so it
 * can say "check your inbox" rather than fail.
 */
export async function currentSignIn(): Promise<SignInResult> {
  const config = resolveAuthConfig();
  if (config.mode === "oidc") {
    const session = await currentOidcSession(config);
    if (!session) throw new NotAuthenticatedError("Not signed in.");
    return admitted(await resolveOidcSignIn(
      oidcIdentityKey(session.issuer, session.sub), profileOf(session), undefined, session.createdAt));
  }
  if (authEnabled) {
    const session = await auth0.getSession();
    const sub = session?.user?.sub;
    if (!sub) throw new NotAuthenticatedError("Not signed in.");
    return admitted(await resolveSignIn(sub, profileOf(session.user), undefined, auth0SessionCreatedAt(session)));
  }
  return { status: "signed-in", userId: await soleUserId() };
}

/**
 * The scope for the request, or the email still waiting on confirmation (khipu-private#304). The
 * dashboard layout asks this so a waiting reader gets a holding page and not an error.
 */
export async function currentScopeOrWaiting(): Promise<
  { scope: Scope } | { waiting: { email: string | null } } | { signedOut: SignInRefusal["status"] }
> {
  let result: SignInResult;
  try {
    result = await currentSignIn();
  } catch (e) {
    /* Ended or removed (ADR-0040): the layout signs it out, so the reader meets the sign-in
       page and not an error. A removed sign-in has a live session the proxy cannot judge,
       because its subject belongs to nobody now; this is where it is caught. */
    if (e instanceof SignedOutError) return { signedOut: e.why };
    throw e;
  }
  if (result.status === "waiting") return { waiting: { email: result.email } };
  return { scope: scopeFor(result.userId) };
}

/**
 * Who is looking at /login or /signup (khipu-private#306).
 *
 *   self-hosted   no sign-in provider, so there is nothing to sign in to: the pages do not exist
 *   signed-in     already has a session, waiting for an email or not: sent home, where
 *                 the dashboard says which
 *   anonymous     the only visitor the pages are for
 */
export async function signInVisitor(): Promise<"self-hosted" | "signed-in" | "anonymous"> {
  const config = resolveAuthConfig();
  if (config.mode === "oidc") {
    return await currentOidcSession(config) ? "signed-in" : "anonymous";
  }
  if (!authEnabled) return "self-hosted";
  const session = await auth0.getSession();
  return session?.user?.sub ? "signed-in" : "anonymous";
}

/**
 * Whether people sign up here at all: true when a sign-in provider (Auth0 or OIDC)
 * is configured, false in self-hosted mode, which has one user and no sign-in. The dashboard asks first-run
 * questions only where there is a sign-up (khipu-private#307); an adapter may not read the auth
 * client itself, so the answer is offered here, beside the rest of the session.
 */
export function hasSignUps(): boolean {
  return hasSignInProvider();
}

/** Resolve the current user, or refuse. */
export async function currentUserId(): Promise<UserId> {
  const result = await currentSignIn();
  if (result.status === "waiting") throw new EmailUnconfirmedError(result.email);
  return result.userId;
}

async function soleUserId(): Promise<UserId> {
  /* scope-audit: reaches the client directly because this is the read that
   * PRODUCES a scope — asking "who is this" before anyone is known.
   *
   * This is the one read in the app that CANNOT take a Scope, because it is
   * what produces one. A GlobalScope is the honest shape for it — the
   * repositories that need no identity, and deliberately no identity.
   *
   * khipu-private#149 MOVED WHAT IS BEHIND THIS CALL AND NOT THE CALL ITSELF. Until then the
   * three reads below went through `globalScope().db`, the SQLite query builder,
   * which is what made this module the last one in the app that could not run
   * against Postgres — and the exemption above used to end "because there was no
   * port for it to reach instead". `src/domain/identity.ts` is that port. */
  const { shared } = globalScope();

  /* A FRESH SELF-HOSTED INSTALL IS NOT AN ERROR, it is the first run.
   *
   * This used to refuse and point at a seed script, which meant clone, push the
   * schema, start the app, and get a 500 — with the getting-started page that
   * exists for exactly this moment sitting one row away, unseen.
   *
   * Creating the row is safe here and only here. Sole-user mode means no sign-in
   * provider and therefore no question about who is asking; the row is created
   * WITHOUT an email, which is what `userIdForAuth0Sub` already recognises as
   * unclaimed and adopts if Auth0 is switched on later. So under Auth0 this does
   * not strand anyone: today's data belongs to the account they sign in with
   * tomorrow. OIDC does NOT adopt it (ADR-0018): an OIDC reader starts a new user.
   *
   * Auth is a different matter and is handled above: with a provider configured,
   * the session decides, and a missing session is still a refusal.
   *
   * THE READ, THE RACE AND THE CREATE ARE ONE CALL because they have to be one
   * TRANSACTION: two requests arriving together on a cold start would otherwise
   * each see an empty table and each insert, and two users with no Auth0 is the
   * ambiguous case below — the app would break permanently on a race at the only
   * moment it has no data to lose. `src/domain/identity.ts` § ensureSole. */
  const sole = await shared.identities.ensureSole();
  if ("id" in sole) return sole.id;

  throw new AmbiguousUserError(
    `${sole.ambiguous} users exist but no sign-in provider is configured, so there is no way ` +
    `to tell which one is asking. Refusing to guess — configure Auth0 (AUTH0_DOMAIN, ` +
    `AUTH0_CLIENT_ID, AUTH0_CLIENT_SECRET) or an OIDC provider (OIDC_ISSUER and the rest, ` +
    `docs/self-hosting/deploy.md), or run with a single user.`,
  );
}

/** The scope for the current request. */
export async function currentScope(): Promise<Scope> {
  return scopeFor(await currentUserId());
}

/**
 * Resolve an Auth0 subject to our surrogate id, creating the user on first
 * sight, or joining an existing one by a verified email (khipu-private#304).
 *
 * A user owns one or more Identities; everything downstream keys on the
 * surrogate, because Auth0 only guarantees `sub` is unique within a tenant and
 * explicitly does not guarantee it is stable across account linking, a change
 * of login provider, or a tenant migration. The decision is `resolveSignIn`;
 * this throws `EmailUnconfirmedError` where that says to wait.
 */
export async function userIdForAuth0Sub(
  auth0Sub: string, profile: SignInProfile = {},
): Promise<UserId> {
  const result = admitted(await resolveSignIn(auth0Sub, profile));
  if (result.status === "waiting") throw new EmailUnconfirmedError(result.email);
  return result.userId;
}

/** How many rows are still waiting to be claimed. Used by the bootstrap check. */
export async function unclaimedUserCount(): Promise<number> {
  /* scope-audit: reaches the client directly because the bootstrap check runs
     before anyone has signed in, which is the condition it exists to report. */
  const { shared } = globalScope();
  return shared.identities.unclaimed();
}

/**
 * The session's own claims, WITHOUT resolving them to a Khipu user (khipu-private#310).
 *
 * `currentSignIn` would create or join a user for a subject it had not seen, which is
 * exactly what the Google link's return trip must not do before the intent is redeemed:
 * the session is Google's, and resolving it first would mint an empty Khipu for it.
 */
export async function currentSessionClaims(): Promise<
  { sub: string; email: string | null; emailVerified: boolean } | null
> {
  if (!authEnabled) return null;
  const user = (await auth0.getSession())?.user;
  if (!user?.sub) return null;
  return {
    sub: user.sub,
    email: typeof user.email === "string" ? user.email : null,
    emailVerified: user.email_verified === true,
  };
}

/**
 * The signed-in session's Auth0 subject, or null when Auth0 is not the configured
 * provider. Under OIDC it is null too: the Operations it feeds manage Auth0 sign-in
 * methods, which ADR-0018 leaves to the OIDC provider, so there is no subject for them.
 *
 * It lives beside `currentUserId` and not in a Service because a Service takes
 * what it acts on as input: the account-security Operations (khipu-private#257) are handed
 * the subject by the adapter that holds the session, so they never reach for a
 * request of their own, and a token (which has no subject) cannot be made to
 * look like one.
 */
export async function currentAuth0Sub(): Promise<string | null> {
  if (!authEnabled) return null;
  return (await auth0.getSession())?.user?.sub ?? null;
}

/**
 * When the signed-in person last proved who they are, for the account changes that
 * ask for a recent sign-in (khipu-private#327). Read here, from the session, and handed to the
 * Service by the adapter, for the reason `currentAuth0Sub` is: a Service takes what
 * it acts on as input, and a browser never gets to say how recently it signed in.
 * `lib/auth/recent-sign-in.ts` says what the proof is, and why its fallback is sound.
 */
export async function currentSignInProof(): Promise<SignInProof> {
  const config = resolveAuthConfig();
  if (config.mode === "oidc") {
    const session = await currentOidcSession(config);
    return { auth: "on", signedInAt: session?.signedInAt ?? null };
  }
  if (!authEnabled) return { auth: "off" };
  return { auth: "on", signedInAt: signedInAtOf(await auth0.getSession()) };
}

/**
 * When the web session behind this request was created, by Khipu's own clock: the time
 * ADR-0040's cutoff compares, which an App Session copies and keeps (ADR-0045). Now, in
 * single-user mode, which has no session to be older. Null when there is none, or when it
 * does not say.
 */
export async function currentSessionCreatedAt(): Promise<number | null> {
  const config = resolveAuthConfig();
  if (config.mode === "oidc") return (await currentOidcSession(config))?.createdAt ?? null;
  if (!authEnabled) return nowSeconds();
  return auth0SessionCreatedAt(await auth0.getSession());
}

/** What the OIDC provider currently says about the signed-in reader (ADR-0018). */
export type ProviderProfile = { email: string | null; emailVerified: boolean };

/**
 * The session's email claims under OIDC. Ask only in that mode: anywhere else, or with
 * no session, there is no provider profile and this refuses rather than inventing one.
 * The SESSION's, not the user row's: the row is written at the first sign-in and never
 * refreshed, so after a change at the provider it is the stale one.
 */
export async function currentProviderProfile(): Promise<ProviderProfile> {
  const config = resolveAuthConfig();
  if (config.mode !== "oidc") throw new NotAuthenticatedError("No OIDC provider is configured.");
  const session = await currentOidcSession(config);
  if (!session) throw new NotAuthenticatedError("Not signed in.");
  return { email: session.email ?? null, emailVerified: session.email_verified };
}

/** Which provider signs readers in, without the secrets: what a page needs to word itself. */
export type SignInProvider =
  | { mode: "auth0" | "single-user" }
  /** `home`: the provider's own site, where a reader manages their sign-in. */
  | { mode: "oidc"; home: string };

/**
 * Credential screens are provider-owned in OIDC mode; adapters need no secret config.
 * The link is the issuer's ORIGIN, not the issuer: the issuer is a protocol identifier,
 * and Keycloak's (`…/realms/<realm>`) answers a browser with JSON.
 */
export function signInProvider(): SignInProvider {
  const config = resolveAuthConfig();
  return config.mode === "oidc" ? { mode: "oidc", home: `${new URL(config.issuer).origin}/` } : { mode: config.mode };
}
