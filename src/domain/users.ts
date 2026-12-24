/**
 * The user a scope is about.
 *
 * THE ONE REPOSITORY WHOSE ROW IS NOT SCOPED BY A USER ID — it IS the user id.
 * It is on the port for two reasons that are both about what would happen
 * without it.
 *
 * IT IS THE ONLY WAY A SCOPE CAN EXIST AT ALL. Every other table carries a
 * `user_id` with `ON DELETE CASCADE` referencing `users.id`, so a scope for a
 * user with no row cannot write anything: the first insert fails on a foreign
 * key. `src/lib/auth/current.ts` does exactly `ensure` below on every login,
 * and it is the one module in the app carrying a `scope-audit` exemption for
 * reaching the client — because until now there was no port for it to reach
 * instead.
 *
 * AND IT IS WHAT MAKES THE PARITY SUITE ADAPTER-AGNOSTIC. A fixture that
 * created its user with `scope.db.insert(users)` would be a SQLite-only
 * fixture, so the dual-adapter harness would need a dialect-specific escape
 * hatch on its very first line — and an escape hatch in the harness is an
 * escape hatch every test inherits.
 *
 * `auth0Sub` IS NOT ON THIS INTERFACE BY ACCIDENT OF BEING NULLABLE. It is the
 * Auth0 subject, it lives in exactly one column, and `src/lib/scope.ts` argues
 * at length why nothing inside the app is ever keyed on it. Looking a user up
 * BY it is an edge-of-request concern and belongs with the auth code that owns
 * the session, not on a repository built for a scope that already knows who it
 * is.
 */

/** A person this installation holds money for. */
export type User = {
  /** Our id, a v4 UUID. Never Auth0's `sub` — see `src/lib/scope.ts`. */
  id: string;
  auth0Sub: string | null;
  email: string | null;
  name: string | null;
  /**
   * The per-user data encryption key, wrapped by the server master key.
   *
   * Envelope encryption: credentials are encrypted with this DEK and the DEK is
   * stored only wrapped. Destroying this column makes that user's secrets
   * unrecoverable. It does NOT stop the server reading them — master key plus
   * database is still everything. `docs/self-hosting/encryption.md` is the threat model.
   */
  wrappedDek: string | null;
  /** Seconds since the epoch. */
  createdAt: number;
  lastSeenAt: number | null;
  /** Before this, no credential of the user counts (ADR-0040). Seconds; null when nothing was ended. */
  sessionsValidAfter: number | null;
};

/** What a caller supplies for the scope's own user row. */
export type NewUser = {
  auth0Sub?: string | null;
  email?: string | null;
  name?: string | null;
  wrappedDek?: string | null;
};

export interface UserWrites {
  /**
   * The scope's user row, created if it is not there yet.
   *
   * IDEMPOTENT, AND IT DOES NOT OVERWRITE WHAT IT DID NOT BRING. A second call
   * with no `email` must not blank an email the first one set: the caller is
   * every login, and a login that knows less than a previous one is ordinary —
   * Auth0 omits claims a connection does not release. So the update is over the
   * fields actually supplied, and `wrappedDek` in particular is written once and
   * never replaced by absence, because replacing it makes that user's stored
   * credentials undecryptable for good.
   */
  ensure(user?: NewUser): Promise<User>;

  /** The scope's user row, or `undefined` if nothing has created it. */
  current(): Promise<User | undefined>;

  /** Record that the scope's user was seen just now. */
  touch(at?: number): Promise<void>;

  /**
   * End every credential of the scope's user issued before `at` (ADR-0040): the
   * cutoff `identities.bySub` hands back on every request. Never moves it backwards,
   * so a second change with an older clock cannot revive what the first one ended.
   */
  endSessions(at: number): Promise<void>;
}
