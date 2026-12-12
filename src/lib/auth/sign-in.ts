import type { Identities } from "@/domain/identity";
import { globalScope, type UserId } from "@/lib/scope";
import { decideIdentity, normaliseEmail, type SignInIdentity } from "@/lib/auth/identity-decision";
import { ManagementError, managementEnabled } from "@/lib/auth/management-core";
import { isEnded } from "@/lib/auth/access";
import { resolveOwner, type OwnerClaim } from "@/lib/auth/config";

/* ---------------------------------------------------------------------------
   Resolve a provider sign-in to one of our users (khipu-private#304).

   Kept out of `current.ts` because that file builds the Auth0 client at import,
   and this decision has to be testable against a real store without one.

   THE ORDER IS THE POLICY, and each step exists to refuse something:

     0. A subject held in the LEGACY `users.auth0_sub` column moves into
        `user_identities` and signs in as that user. `npm run db:push` is how a
        real SQLite database is migrated, and it applies the schema only:
        migration 000014's backfill never runs, so that user's subject is still in
        the old column and the new table is empty. Without this step they miss step 1,
        skip adoption (the row's subject is not null) and get a NEW EMPTY USER — their
        data looks gone. It is the same known subject as step 1, so it precedes the
        verified-email gate.
     1. A subject we already know signs in as its user. Its email and verified flag
        are refreshed from the claims first, because verification can happen after
        the first sign-in and a stale `false` would refuse a join the owner is
        entitled to.
     2. An unverified (or missing) email WAITS: nobody is signed in, and nothing is
        created or adopted. This sits BEFORE the self-hosted adoption on purpose —
        adoption hands over every row of data, and Auth0's database connection lets
        anyone register an address they do not own.
     3. A verified email that a user already holds, verified, JOINS that user, once the
        provider confirms it still asserts that address as verified for the subject that
        vouched (`confirmEmail`; see below).
     4. The one unclaimed self-hosted row is adopted (it has no email to match, which
        is why it cannot go through step 3), but ONLY by the owner the operator named
        (`KHIPU_OWNER_EMAIL` / `KHIPU_OWNER_SUB`, `resolveOwner`). A verified email alone
        proves an address, not that the person is the one whose data this is.
     5. Otherwise a new user.

   TWO REFUSALS ARE NOT STEPS BUT CONDITIONS ON THEM (ADR-0040):

     ended    step 1 for a session issued before the user's cutoff. The cutoff rides
              on the `bySub` read step 1 already makes, so it costs nothing, and this
              is the backstop: the proxy signs such a session out before a page runs.
     removed  step 3 for a subject the candidate user removed. Without it, detaching a
              Google login deleted one row, and the same login's next sign-in matched
              the user's password Identity by email and re-attached itself. It is
              refused rather than made a new user: a fresh empty Khipu would hold the
              same verified address, and would then hold the subject itself, so the
              owner could never link it back. Linking it on purpose (the Google link,
              `services/sign-in-methods.ts`) attaches it and forgets the removal.

   UNDER OIDC (`resolveOidcSignIn`, ADR-0018) ONLY STEPS 1, 2 AND 5 RUN. The email is
   profile data there, so it never joins (3) or adopts (4), and there is no legacy
   column (0) for an identity this adapter introduced.
--------------------------------------------------------------------------- */

/**
 * When an Auth0 SDK session was created (seconds): `internal.createdAt`, which the SDK
 * writes at sign-in and carries unchanged through every roll. Null when it is missing,
 * which the cutoff reads as "cannot show it is newer" (`access.ts`).
 */
export function auth0SessionCreatedAt(session: { internal?: { createdAt?: unknown } } | null | undefined): number | null {
  const at = session?.internal?.createdAt;
  return typeof at === "number" ? at : null;
}

export type SignInProfile = {
  email?: string;
  name?: string;
  /** The provider's `email_verified` (Auth0's, or an OIDC provider's). Absent is NOT verified. */
  emailVerified?: boolean;
};

export type SignInResult =
  | { status: "signed-in"; userId: UserId }
  /** The provider has not confirmed this email. No user exists for it. */
  | { status: "waiting"; email: string | null };

/** What a door that refuses says (ADR-0040): signed out, never an error page. */
export type SignInRefusal =
  /** The session was issued before the user ended access: sign it out. */
  | { status: "ended" }
  /** The user removed this sign-in, and only linking it on purpose brings it back. */
  | { status: "removed" };

/** What the provider asserts about a subject NOW, or null when it has no such subject. */
export type LiveEmail = { email: string | null; verified: boolean };
/** Asks the provider; a failure THROWS, so that an outage signs nobody in and creates nobody. */
export type EmailConfirmer = (sub: string) => Promise<LiveEmail | null>;

export type SignInOptions = {
  /** Who the operator says owns the unclaimed row; a seam for tests, the environment otherwise. */
  owner?: OwnerClaim;
  /** The live read behind step 3; a seam for tests, the Management API otherwise (`liveEmailConfirmer`). */
  confirmEmail?: EmailConfirmer | null;
};

/* ---------------------------------------------------------------------------
   THE JOIN DOES NOT TRUST A STORED EMAIL (X-3b886df833).

   `user_identities` keeps the email and verified flag each subject last signed in with, and
   only that subject's next sign-in rewrites them, from the claims in its session cookie. So an
   address the owner has since replaced (`changeEmail` touches no Khipu row), or let go of on a
   linked provider, kept vouching for them, and whoever later registered it, verified, under a
   new subject joined the owner's Khipu. The join now asks the provider what it asserts for the
   vouching subject NOW, and only a live "this address, verified" counts.

   Clearing the stored flag in `changeEmail` would not have done it: the next request rewrites
   the row from the cookie's claims, which still carry the old address until a full sign-in.
   WHAT THIS CANNOT SEE is an address the provider itself still asserts as verified, such as a
   recycled workplace address on a social login; that needs a per-identity timestamp the table
   does not have. WITHOUT THE MANAGEMENT API CONFIGURED there is nothing to ask, so
   `liveEmailConfirmer` returns undefined and the stored claims decide, as they did before
   this check existed: an install without it keeps the old trust in the stored address.
--------------------------------------------------------------------------- */

/**
 * The Auth0 Management API's answer, when it is configured. Loaded on first use because
 * `management.ts` is `server-only` and a test must not import it. A subject Auth0 does not
 * hold (404, or an OIDC key) is null: it vouches for nothing. WITHOUT THE MANAGEMENT API
 * CONFIGURED this is undefined and the stored claims decide, as before.
 */
export function liveEmailConfirmer(): EmailConfirmer | undefined {
  if (!managementEnabled) return undefined;
  return async (sub) => {
    if (sub.startsWith("oidc:")) return null;
    try {
      const user = await (await import("@/lib/auth/management")).getAuth0User(sub);
      return { email: user.email ?? null, verified: user.email_verified === true };
    } catch (e) {
      if (e instanceof ManagementError && e.status === 404) return null;
      throw e;
    }
  };
}

/** Whether some identity that stored `key` as verified is still asserted that way by the provider. */
async function vouchedNow(
  identities: readonly SignInIdentity[], key: string, confirm: EmailConfirmer,
): Promise<boolean> {
  for (const held of identities) {
    if (!held.emailVerified || normaliseEmail(held.email) !== key) continue;
    const live = await confirm(held.sub);
    if (live !== null && live.verified && normaliseEmail(live.email) === key) return true;
  }
  return false;
}

/** The identity store sign-in reaches before any scope exists. */
type IdentityStore = { identities: Identities };

const sharedOf = (identities?: Identities): IdentityStore => ({
  /* scope-audit: reaches the client directly because resolving a provider subject
     to our surrogate id is what a scope is built FROM, so there is none yet. */
  identities: identities ?? globalScope().shared.identities,
});

/** The sign-in is the owner the operator named: their subject, or a VERIFIED email equal to theirs. */
function isNamedOwner(owner: OwnerClaim, sub: string, claims: ReturnType<typeof claimsOf>): boolean {
  if (owner.sub !== null && owner.sub === sub) return true;
  return owner.email !== null && claims.emailVerified && normaliseEmail(claims.email) === owner.email;
}

const claimsOf = (profile: SignInProfile) =>
  ({ email: profile.email?.trim() || null, emailVerified: profile.emailVerified === true });

/**
 * Step 1 for a user we already hold: refresh the claims, record the visit. A session
 * issued before the user's cutoff is refused first, and nothing is written for it.
 * `issuedAt` undefined means the caller has no session to check (a test, the backfill).
 */
async function signInExisting(
  shared: IdentityStore, sub: string, existing: { id: UserId; sessionsValidAfter?: number | null },
  claims: ReturnType<typeof claimsOf>, seenAt: number, issuedAt: number | null | undefined,
): Promise<SignInResult | SignInRefusal> {
  if (issuedAt !== undefined && isEnded(existing.sessionsValidAfter, issuedAt)) return { status: "ended" };
  await shared.identities.refresh(sub, claims);
  await shared.identities.touch(existing.id, seenAt);
  return { status: "signed-in", userId: existing.id };
}

/**
 * An OIDC sign-in (ADR-0018). Steps 1, 2 and 5 only: the email is profile data,
 * so neither joining by email (3) nor adopting the self-hosted row (4) may hand
 * another provider's subject an existing user's financial history — and there is
 * no legacy column (0) for an identity that did not exist before this adapter.
 */
export async function resolveOidcSignIn(
  key: string, profile: SignInProfile = {},
  /** A seam for tests that need a store of their own. */
  identities?: Identities,
  /** When the session cookie was created (seconds), for the cutoff (ADR-0040). */
  issuedAt?: number | null,
): Promise<SignInResult | SignInRefusal> {
  const seenAt = Math.floor(Date.now() / 1000);
  const shared = sharedOf(identities);
  const claims = claimsOf(profile);
  const existing = await shared.identities.bySub(key);
  if (existing) return signInExisting(shared, key, existing, claims, seenAt, issuedAt);

  if (!claims.emailVerified) return { status: "waiting", email: claims.email };
  const created = await shared.identities.create({
    auth0Sub: key, ...claims, name: profile.name ?? null, lastSeenAt: seenAt,
  });
  return { status: "signed-in", userId: created.id };
}

export async function resolveSignIn(
  sub: string, profile: SignInProfile = {},
  /** A seam for tests that need a store of their own, e.g. the one-row adoption case. */
  identities?: Identities,
  /** When the session was created (seconds), for the cutoff (ADR-0040). */
  issuedAt?: number | null,
  { owner = resolveOwner(), confirmEmail = liveEmailConfirmer() }: SignInOptions = {},
): Promise<SignInResult | SignInRefusal> {
  const seenAt = Math.floor(Date.now() / 1000);
  const shared = sharedOf(identities);
  const claims = claimsOf(profile);
  const { email, emailVerified } = claims;

  const existing = (await shared.identities.bySub(sub))
    ?? (await shared.identities.adoptLegacySub(sub, claims));
  if (existing) return signInExisting(shared, sub, existing, claims, seenAt, issuedAt);

  const incoming = { sub, email, emailVerified };
  const key = normaliseEmail(email);
  const owners = key === null || !emailVerified ? [] : await shared.identities.usersVerifiedFor(key);
  /* TWO USERS HOLDING ONE VERIFIED ADDRESS is possible only when the provider has stopped
     vouching for the first (below), and the safe reading is that nobody is entitled to a join. */
  const candidate = owners.length === 1 ? owners[0]! : undefined;
  const held = candidate === undefined ? [] : await shared.identities.signInsOf(candidate);
  const decision = decideIdentity(held, incoming);

  if (decision.kind === "wait") return { status: "waiting", email };

  /* THE STORED CLAIMS SAY JOIN; THE PROVIDER HAS THE LAST WORD (X-3b886df833). Not vouched now
     means a user of their own below, exactly as for an address nobody holds. */
  const join = decision.kind === "join" && candidate !== undefined
    && (!confirmEmail || await vouchedNow(held, key!, confirmEmail));
  if (join && candidate !== undefined) {
    /* REMOVED, SO NOT JOINED (ADR-0040): the header says why it is not a new user either. */
    if (await shared.identities.wasRemoved(candidate, sub)) return { status: "removed" };
    await shared.identities.attach(candidate, incoming);
    await shared.identities.touch(candidate, seenAt);
    return { status: "signed-in", userId: candidate };
  }

  /* Adopting the self-hosted row.
   *
   * A database created before Auth0 was switched on holds one user with no Identity
   * and all of the data. Without this, signing in would mint a second user and
   * present an empty app — the data still there, unreachable, which reads as data
   * loss.
   *
   * DELIBERATELY NARROW: it fires only when that row is the ONLY row. With two
   * users, "first to sign in wins" would hand one person's finances to whoever
   * authenticated first. */
  const all = await shared.identities.all();
  if (all.length === 1 && all[0]!.auth0Sub === null) {
    if (!isNamedOwner(owner, sub, claims)) {
      /* FAIL CLOSED, AND SAY SO: a user of their own, never the row (F-d3924c79d8). The line
         names the remedy because the person it hurts is the real owner who forgot the variable. */
      console.warn(owner.email === null && owner.sub === null
        ? "Khipu holds one user that no sign-in has claimed, and neither KHIPU_OWNER_EMAIL nor KHIPU_OWNER_SUB is set, so a first sign-in was NOT handed that data."
        : "Khipu holds one user that no sign-in has claimed, and a first sign-in that is not KHIPU_OWNER_EMAIL / KHIPU_OWNER_SUB was NOT handed that data.");
    } else {
      const claimed = all[0]!.id;
      /* `all()` reports a legacy subject as a subject, so "null" here means unclaimed in
         both places, and `claim` re-checks that atomically: two first sign-ins racing for
         this row get one winner, and the loser falls through to a user of their own. */
      const won = await shared.identities.claim(claimed, sub, {
        email, emailVerified, name: profile.name ?? null, lastSeenAt: seenAt,
      });
      if (won) return { status: "signed-in", userId: claimed };
    }
  }

  const created = await shared.identities.create({
    auth0Sub: sub, email, emailVerified, name: profile.name ?? null, lastSeenAt: seenAt,
  });
  return { status: "signed-in", userId: created.id };
}
