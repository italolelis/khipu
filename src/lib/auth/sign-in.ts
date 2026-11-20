import type { Identities } from "@/domain/identity";
import { globalScope, type UserId } from "@/lib/scope";
import { decideIdentity, normaliseEmail } from "@/lib/auth/identity-decision";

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
     3. A verified email that a user already holds, verified, JOINS that user.
     4. The one unclaimed self-hosted row is adopted (it has no email to match, which
        is why it cannot go through step 3).
     5. Otherwise a new user.

   UNDER OIDC (`resolveOidcSignIn`, ADR-0018) ONLY STEPS 1, 2 AND 5 RUN. The email is
   profile data there, so it never joins (3) or adopts (4), and there is no legacy
   column (0) for an identity this adapter introduced.
--------------------------------------------------------------------------- */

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

/** The identity store sign-in reaches before any scope exists. */
type IdentityStore = { identities: Identities };

const sharedOf = (identities?: Identities): IdentityStore => ({
  /* scope-audit: reaches the client directly because resolving a provider subject
     to our surrogate id is what a scope is built FROM, so there is none yet. */
  identities: identities ?? globalScope().shared.identities,
});

const claimsOf = (profile: SignInProfile) =>
  ({ email: profile.email?.trim() || null, emailVerified: profile.emailVerified === true });

/** Step 1 for a user we already hold: refresh the claims, record the visit. */
async function signInExisting(
  shared: IdentityStore, sub: string, existing: { id: UserId }, claims: ReturnType<typeof claimsOf>, seenAt: number,
): Promise<SignInResult> {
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
): Promise<SignInResult> {
  const seenAt = Math.floor(Date.now() / 1000);
  const shared = sharedOf(identities);
  const claims = claimsOf(profile);
  const existing = await shared.identities.bySub(key);
  if (existing) return signInExisting(shared, key, existing, claims, seenAt);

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
): Promise<SignInResult> {
  const seenAt = Math.floor(Date.now() / 1000);
  const shared = sharedOf(identities);
  const claims = claimsOf(profile);
  const { email, emailVerified } = claims;

  const existing = (await shared.identities.bySub(sub))
    ?? (await shared.identities.adoptLegacySub(sub, claims));
  if (existing) return signInExisting(shared, sub, existing, claims, seenAt);

  const incoming = { sub, email, emailVerified };
  const key = normaliseEmail(email);
  const owners = key === null || !emailVerified ? [] : await shared.identities.usersVerifiedFor(key);
  /* TWO USERS HOLDING ONE VERIFIED ADDRESS cannot arise through this function, and if
     it ever does the safe reading is that nobody is entitled to the join. */
  const candidate = owners.length === 1 ? owners[0]! : undefined;
  const decision = decideIdentity(
    candidate === undefined ? [] : await shared.identities.signInsOf(candidate), incoming);

  if (decision.kind === "wait") return { status: "waiting", email };

  if (decision.kind === "join" && candidate !== undefined) {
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
    const claimed = all[0]!.id;
    /* `all()` reports a legacy subject as a subject, so "null" here means unclaimed in
       both places, and `claim` re-checks that atomically: two first sign-ins racing for
       this row get one winner, and the loser falls through to a user of their own. */
    const won = await shared.identities.claim(claimed, sub, {
      email, emailVerified, name: profile.name ?? null, lastSeenAt: seenAt,
    });
    if (won) return { status: "signed-in", userId: claimed };
  }

  const created = await shared.identities.create({
    auth0Sub: sub, email, emailVerified, name: profile.name ?? null, lastSeenAt: seenAt,
  });
  return { status: "signed-in", userId: created.id };
}
