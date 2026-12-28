/* ---------------------------------------------------------------------------
   App Sessions, as the domain sees them: one device signed in through a native
   app. ADR-0045.

   TWO PORTS, for the reason `./tokens.ts` has two. `AppSessionWrites` hangs off the
   scoped `Store` and acts for one user. `AppSessionAuth` hangs off the `GlobalStore`,
   because a request arrives with a secret and the secret is how the user is found.

   A TOKEN PAIR IS IN ONE OF FOUR STATES, and an App Session has at most one pair
   `unused` and one `current`:

     unused     issued, and neither of its tokens has been presented yet
     current    presented at least once; its refresh token is the good one
     spent      a later pair was used, so this refresh token is over. Its access
                token runs out its own 15 minutes: requests may be in flight
     replaced   the app asked again before using it, so it was never delivered as
                far as Khipu knows. Neither of its tokens is good

     refresh with `current`   -> any `unused` pair becomes `replaced`; a new `unused`
     first use of `unused`    -> it becomes `current`, and the `current` one `spent`
     refresh with `spent` or `replaced` -> two holders of one token: the App Session ends

   A refresh with an `unused` pair is its first use and then a refresh, in that order.
   The decisions are `src/services/app-sessions.ts`'s; an adapter only stores.

   NO METHOD TAKES OR RETURNS A SECRET, only hashes going in. Time comes from the
   caller, in Unix seconds.
--------------------------------------------------------------------------- */

/** One device's App Session, as its owner sees it. */
export type StoredAppSession = {
  id: string;
  deviceName: string;
  /** The sign-in mode it was made in: `auth0`, `oidc` or `single-user`. */
  signInMode: string;
  /** When the web session that authorized it was created. Never changes. */
  signedInAt: number;
  lastUsedAt: number;
  /** The newest refresh token's expiry. */
  expiresAt: number;
  /** When it was ended on purpose (signed out, or a reused token). A lapsed one stays null. */
  endedAt: number | null;
};

export type AppSessionCode = {
  codeHash: string;
  /** The id the App Session will have, chosen at authorization. */
  appSessionId: string;
  codeChallenge: string;
  deviceName: string;
  signInMode: string;
  signedInAt: number;
  expiresAt: number;
  usedAt: number | null;
};

export type TokenPairState = "unused" | "current" | "spent" | "replaced";

export type NewTokenPair = {
  accessHash: string;
  refreshHash: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
};

/** The pair a presented token belongs to, with everything needed to decide on it in one read. */
export type AppSessionCredential = {
  pairId: string;
  userId: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  state: TokenPairState;
  session: StoredAppSession;
  /** The owner's cutoff (ADR-0040), on the same read. */
  sessionsValidAfter: number | null;
};

export interface AppSessionWrites {
  /** Every App Session, newest sign-in first, ended and lapsed ones included. */
  list(): Promise<StoredAppSession[]>;
  find(id: string): Promise<StoredAppSession | undefined>;
  /**
   * `find`, holding the row until the transaction ends, so two requests about one App
   * Session decide one after the other. Call it inside `transact`.
   */
  lock(id: string): Promise<StoredAppSession | undefined>;
  create(session: Omit<StoredAppSession, "endedAt">): Promise<void>;
  /** A refresh: used now, and good until `expiresAt`. */
  extend(id: string, lastUsedAt: number, expiresAt: number): Promise<void>;
  /** Stamp `endedAt`. False when it was already ended, or is not this user's. */
  end(id: string, at: number): Promise<boolean>;

  createCode(code: Omit<AppSessionCode, "usedAt">): Promise<void>;
  /** The code, holding its row as `lock` does, so it is exchanged once. */
  lockCode(codeHash: string): Promise<AppSessionCode | undefined>;
  markCodeUsed(codeHash: string, at: number): Promise<void>;

  /** Store a pair as `unused`, and make any pair that was still `unused` `replaced`. */
  issuePair(appSessionId: string, pair: NewTokenPair): Promise<void>;
  pairState(pairId: string): Promise<TokenPairState | undefined>;
  /** Make this pair `current` and the one before it `spent`. */
  usePair(appSessionId: string, pairId: string): Promise<void>;

  /**
   * Drop what can no longer matter: codes that expired unused or whose sign-in is before
   * `signedInBefore`, and the tokens of App Sessions that have ended or lapsed. The App
   * Session rows stay, for the audit log to name.
   */
  prune(now: number, signedInBefore: number): Promise<void>;
}

export interface AppSessionAuth {
  byAccessHash(hash: string): Promise<AppSessionCredential | undefined>;
  byRefreshHash(hash: string): Promise<AppSessionCredential | undefined>;
  /** Whose code this is, and their cutoff. */
  codeOwner(codeHash: string): Promise<{ userId: string; sessionsValidAfter: number | null } | undefined>;
  /** Record that the App Session was just used. */
  touch(id: string, at: number): Promise<void>;
}
