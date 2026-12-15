/**
 * Who is asking, answered before anybody is known.
 *
 * THIS IS THE ONE PORT THAT CANNOT TAKE A SCOPE, because it is what a scope is
 * built FROM. `src/lib/auth/current.ts` resolves an Auth0 subject — or, in
 * self-hosted mode, the single user that exists — into the surrogate id every
 * other repository is keyed on. There is no identity to check the read against
 * yet; that is the question being asked.
 *
 * SO IT HANGS OFF `GlobalStore`, WHICH IS THE HONEST SHAPE AND NOT A
 * CONVENIENCE. `./store.ts` is built FOR a user id, which is what makes every
 * method on it take none and therefore makes passing the wrong one unwritable.
 * A repository whose whole job is to ANSWER "which user id" cannot live there
 * without inventing the answer it was asked for. `./global.ts` already holds the
 * tables that belong to nobody; this one holds the table that belongs to
 * everybody, and both are reached with no identity for the same structural
 * reason.
 *
 * IT EXISTS BECAUSE khipu-private#149 DELETES `scope.db`, AND IT IS THE LAST THING IN THE APP
 * THAT NEEDED IT. `src/lib/auth/current.ts` carried a `scope-audit` exemption
 * reading "there was no port for it to reach instead" — `./users.ts` says the
 * same in its header — and that was true: `UserWrites` is built for a known id
 * and cannot express "is there exactly one user", "which row holds this Auth0
 * subject", or "create the first one". Those three are this interface, and
 * nothing else in the app may call them.
 *
 * WHY THESE METHODS AND NOT `SELECT * FROM users`. Every one of them is a
 * QUESTION the auth code asks, not a row shape it wants — and the difference is
 * load-bearing twice over. `ensureSole` re-checks inside a transaction, because
 * two requests arriving together on a cold start would otherwise create two
 * users, and two users with no Auth0 is the ambiguous case that breaks the app
 * permanently at the only moment it has no data to lose; a port handing back a
 * connection would leave that race to each adapter to remember. And the row is
 * three columns, so the one deliberately cross-user read in the app cannot widen
 * into a cross-user read of anybody's finances. (A second one, every reader's
 * currency codes for the FX sync, was removed with ADR-0041: each reader's sync
 * now asks for their own.)
 *
 * THE CLI ASKS THE SAME QUESTIONS, which is why the answer carries an email.
 * `scripts/_scope.ts` is the exact twin of `src/lib/auth/current.ts` — a script
 * has no session, so it is told with `--user <id|email>`, and with several users
 * and no argument it must PRINT them and refuse rather than take the first row.
 * Neither is possible against ids alone.
 */

/**
 * As much of a user row as an unauthenticated caller may see.
 *
 * DELIBERATELY NOT `User` FROM `./users.ts`, AND THE COLUMN THAT MATTERS IS THE
 * ONE MISSING. `wrappedDek` is the per-user data encryption key; it is the
 * material that makes a stored credential readable, and nothing resolving an
 * identity has any business holding it. `name` is absent because nothing asks.
 * `auth0Sub` is here because "is this row unclaimed" is exactly what the
 * self-hosted adoption path turns on, and `email` because it is how an operator
 * names a user on the command line and how the CLI says which users it found.
 */
export type Identity = {
  /** Our id, a v4 UUID. Never Auth0's `sub` — see `src/lib/scope.ts`. */
  id: string;
  /** One of the user's provider subjects (the lowest, so it is stable), or `null` for a row
   *  created before Auth0 was configured. A user may hold several: `signInsOf`. */
  auth0Sub: string | null;
  /** What an operator types after `--user`, and what the CLI prints back. */
  email: string | null;
};

/**
 * The user a subject resolves to, with the one more thing a request needs to know
 * about them: the moment before which none of their credentials counts (ADR-0040).
 * Carried on the read that already finds the user, so checking it costs nothing.
 */
export type SubjectOwner = Identity & {
  /** Seconds since the epoch; null when nothing has been ended. */
  sessionsValidAfter: number | null;
};

/**
 * One way of signing in, as the provider vouched for it (khipu-private#304). A user owns one or
 * more; the rule that decides whether a new one joins an existing user is
 * `src/lib/auth/identity-decision.ts`.
 */
export type SignInIdentity = {
  /** The provider subject, e.g. `auth0|…` or `google-oauth2|…`. */
  sub: string;
  email: string | null;
  /** The provider's own `email_verified`, never ours. */
  emailVerified: boolean;
};

/** The profile claims a login may carry. Any of them may be absent. */
export type IdentityProfile = {
  email?: string | null;
  /** The provider's `email_verified`. Absent means unverified, never verified. */
  emailVerified?: boolean;
  name?: string | null;
  /** Seconds since the epoch, as `last_seen_at` is everywhere. */
  lastSeenAt?: number | null;
};

export interface Identities {
  /**
   * Every user, ids and subjects only.
   *
   * THE COUNT AND THE ROWS ARE ONE READ BECAUSE THE CALLER NEEDS BOTH. Sole-user
   * mode has three outcomes — nobody, exactly one, or several — and the middle
   * one wants the id while the last one wants only how many there were, so a
   * `count()` would be immediately followed by a read of the same table and the
   * two could disagree under a concurrent insert. The Auth0 adoption path asks
   * the same question with a subject attached: adopt the pre-Auth0 row only when
   * it is the ONLY row, because with two users "first to sign in wins" hands one
   * person's finances to whoever authenticated first.
   */
  all(): Promise<Identity[]>;

  /**
   * The user holding this provider subject, on ANY of their Identities, or `undefined`.
   * With the user's session cutoff (ADR-0040): the API's door and sign-in ride on this
   * read at no extra cost. THE PROXY DOES NOT: it runs before any page and has found no
   * user yet, so `credentialEnded` (and `oidcProxy`) make their own `bySub` read per
   * signed-in request, a second indexed read beside sign-in's. Measured at about 0.1 ms
   * on SQLite in the test store (ticket 02's report); a pool round trip on Postgres.
   */
  bySub(auth0Sub: string): Promise<SubjectOwner | undefined>;

  /**
   * The user an operator named, by id or by email, or `undefined`.
   *
   * ONE METHOD FOR BOTH SPELLINGS BECAUSE THE CLI TAKES BOTH IN ONE ARGUMENT.
   * `--user` accepts either, so splitting this in two would put a "does this
   * look like a UUID" guess in the script — and a guess that answers wrongly
   * selects a different person's portfolio for an unattended sync.
   */
  named(idOrEmail: string): Promise<Identity | undefined>;

  /**
   * Create a user, optionally with a subject and profile already attached.
   *
   * MINTS THE ID ITSELF, which is the difference from `UserWrites.ensure` and
   * the reason both exist. `ensure` is built for a scope and must create the row
   * that scope's id names; here there is no id yet, and inventing one at the
   * call site would put a `crypto.randomUUID()` in the auth code on one adapter
   * and a column default on the other.
   */
  create(profile?: IdentityProfile & { auth0Sub?: string | null }): Promise<Identity>;

  /**
   * Attach an Auth0 subject, and whatever the login knew, to an existing row.
   *
   * THE PROFILE IS WRITTEN WHOLE HERE, unlike `UserWrites.ensure`, and that is
   * correct rather than inconsistent: this is the ADOPTION of a row that was
   * created before Auth0 existed, so there is no earlier login whose better
   * knowledge could be blanked. Every subsequent login goes through `touch`.
   *
   * CONDITIONAL, AND SAYS WHETHER IT WON. Resolves `true` only if the row was STILL
   * unclaimed (no `user_identities` row and a null legacy `users.auth0_sub`) at the
   * moment of the write, decided in the same atomic step as the write. Two first
   * sign-ins racing for the one self-hosted row used to both succeed, the second
   * sharing the first's whole Khipu. `false` means somebody got there first; the
   * caller makes a new user instead.
   */
  claim(id: string, auth0Sub: string, profile?: IdentityProfile): Promise<boolean>;

  /**
   * Every sign-in Identity a user owns (khipu-private#304).
   */
  signInsOf(userId: string): Promise<SignInIdentity[]>;

  /**
   * The ids of the users that own an Identity whose email is VERIFIED and equals this
   * one, case-insensitively and trimmed (khipu-private#304). Unverified Identities are not matched at
   * all, so the candidate list can only ever contain users who proved the address.
   */
  usersVerifiedFor(email: string): Promise<string[]>;

  /**
   * Move a LEGACY `users.auth0_sub` into `user_identities` and return that user, or
   * `undefined` when no user holds the subject that way (khipu-private#304).
   *
   * It exists because `npm run db:push` applies the schema and never runs migration
   * 000014's backfill, so a database migrated that way has the owner's subject in the
   * old column and nothing in the new table. One transaction: the Identity row is
   * written and the old column cleared together, so the subject lives in one place.
   */
  adoptLegacySub(sub: string, claims: { email: string | null; emailVerified: boolean }): Promise<Identity | undefined>;

  /**
   * Give an existing user one more sign-in Identity. Attaching a subject the user had
   * removed forgets the removal (ADR-0040): the only callers that reach here with one are
   * the deliberate ones, because the verified-email join refuses a removed subject first.
   */
  attach(userId: string, identity: SignInIdentity): Promise<void>;

  /**
   * Whether this user removed this subject and has not linked it again (ADR-0040). The
   * verified-email join asks before it joins: without the record, a detached subject
   * signing in again matched the user's other Identity by email and re-attached itself.
   */
  wasRemoved(userId: string, sub: string): Promise<boolean>;

  /**
   * Take one sign-in Identity off a user (khipu-private#310). Scoped by BOTH the user and the subject,
   * so a subject another user holds is never touched.
   *
   * `"last"` MEANS THE ROW WAS KEPT: it is the user's only Identity, and the count is
   * re-checked INSIDE the same transaction as the delete (the user's row is locked on
   * Postgres, and a SQLite transaction is synchronous). A caller that read the list
   * first and deletes after can be interleaved by a second request doing the same, and
   * both would pass a check made outside; this is the check that cannot be.
   *
   * `"removed"` ALSO RECORDS THE REMOVAL, in the same transaction (ADR-0040), so the
   * subject cannot join this user again by its email: see `wasRemoved`.
   */
  detach(userId: string, sub: string): Promise<"removed" | "missing" | "last">;

  /**
   * Remember that this user asked to link another sign-in method (khipu-private#310). Only the hash of
   * the secret is stored. Expired intents are swept here, so the table never grows past
   * the requests of the last few minutes.
   */
  startLink(userId: string, tokenHash: string, expiresAt: number, now: number): Promise<void>;

  /**
   * Spend a link intent: the user it was made for, or `undefined` for one that is unknown,
   * expired or already spent (khipu-private#310). The row is DELETED in the same statement that reads it,
   * so two callbacks racing on one intent cannot both win, and a replay finds nothing.
   */
  redeemLink(tokenHash: string, now: number): Promise<string | undefined>;

  /**
   * Refresh what the provider says about a subject we already know: its email and
   * whether that email is verified. Verification can happen after the first sign-in,
   * and a stale `false` would refuse a join the owner is entitled to.
   */
  refresh(sub: string, claims: { email: string | null; emailVerified: boolean }): Promise<void>;

  /** Record that a user was seen just now. Seconds since the epoch. */
  touch(id: string, at: number): Promise<void>;

  /**
   * The single self-hosted user, created if there is none yet.
   *
   * THE RE-CHECK IS INSIDE A TRANSACTION AND THAT IS THE WHOLE REASON THIS IS A
   * METHOD. Two requests arriving together on a cold start would otherwise each
   * see an empty table and each insert — and two users with no Auth0 is the
   * ambiguous case that refuses to guess, so the app would break permanently on
   * a race at the only moment it has nothing to lose. Leaving that to the caller
   * means leaving it to whichever adapter the caller happened to be tested on.
   *
   * THE ROW IS CREATED WITHOUT AN EMAIL, deliberately: `claim` above recognises
   * an unclaimed row and adopts it if Auth0 is switched on later, so today's
   * data belongs to the account they sign in with tomorrow.
   *
   * REFUSES RATHER THAN PICKS when several users already exist. Answering as
   * whoever happens to be first is precisely the failure multi-tenancy exists to
   * prevent, and it would look like a perfectly working page — so the count is
   * returned to the caller to refuse with, rather than swallowed here.
   */
  ensureSole(): Promise<{ id: string } | { ambiguous: number }>;

  /**
   * How many users own no sign-in Identity AND no legacy `users.auth0_sub`.
   *
   * THE LEGACY COLUMN COUNTS AS CLAIMED. `db:push` leaves the owner's subject there
   * and the new table empty, so reading only the table made a migrated owner look
   * unclaimed, and a stranger signing in first adopted their whole Khipu.
   *
   * The bootstrap check, which runs before anyone has signed in — which is the
   * condition it exists to report.
   */
  unclaimed(): Promise<number>;

  /**
   * Delete a user, and by cascade everything they own.
   *
   * IT IS HERE AND NOT ON `Store.users` BECAUSE A SCOPE CANNOT DELETE THE ROW IT
   * IS. Every repository on that store is built FOR a user id and keeps working
   * afterwards; a `remove()` there would leave a live `Scope` whose every
   * subsequent write fails on a foreign key. This store has no identity, which
   * is the honest place to name one that is about to stop existing.
   *
   * `./store.ts` ARGUES AGAINST EXACTLY THIS METHOD — "deleting a user is not
   * something this app does, and a method that exists only for a test is a
   * method somebody eventually calls in anger" — and half of that stands: there
   * is still no caller in the application, and this is deliberately awkward to
   * reach. What changed is the second half. The cascade is the invariant
   * multi-tenancy rests on: every table references `users.id` with `ON DELETE
   * CASCADE`, and if one ever does not, one person's deleted data survives
   * attached to nothing. `src/lib/__tests__/isolation.test.ts` is the only thing
   * that asserts it end to end, and it cannot do so on BOTH adapters without
   * this — which matters because a missing cascade is precisely the kind of
   * difference between two schema declarations that `schema-parity.ts` can see
   * in the DDL and nothing else can see in behaviour.
   *
   * And an installation that cannot delete a person's data is not one anybody
   * should self-host. That this has no caller yet is a gap in the product, not
   * an argument that the operation is illegitimate.
   */
  remove(id: string): Promise<void>;
}
