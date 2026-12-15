/* ---------------------------------------------------------------------------
   Personal Access Tokens, as the domain sees them. ADR-0010.

   TWO PORTS, BECAUSE THE TABLE IS READ TWO WAYS.

   `TokenWrites` is the owner's view and hangs off the scoped `Store`: create,
   list, find, revoke — what `/account` does, always for one user.

   `TokenAuth` hangs off the `GlobalStore` because the question it answers comes
   BEFORE any user is known: a request arrives with a secret, and the secret is
   how the user is found. Putting `byHash` on the scoped store would need a user
   id to look up the user id. It returns the owner's id and nothing of the
   secret, and it is the only cross-user read of this table.

   NO METHOD HERE TAKES OR RETURNS A SECRET. The hash goes in at creation and
   is matched only by `TokenAuth.byHash`, which is handed one. `list` never
   returns it: a screen cannot leak what it was never given.

   TIME COMES FROM THE CALLER, as `./audit.ts` and `./jobs.ts` do. Unix seconds.
   Permissions are plain strings here; `src/services/operation.ts` owns the
   `Permission` type and the Service validates against it, since this layer
   imports nothing outside itself.
--------------------------------------------------------------------------- */

/** A token as its owner sees it. No hash. */
export type StoredToken = {
  id: string;
  name: string;
  /** The first characters of the secret, so two tokens can be told apart. Not secret. */
  prefix: string;
  permissions: string[];
  createdAt: number;
  /** Never null: a token that does not expire is the one that leaks. */
  expiresAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
};

export type NewToken = Omit<StoredToken, "id" | "lastUsedAt" | "revokedAt"> & {
  /** SHA-256 of the whole secret, lowercase hex. */
  tokenHash: string;
};

/** What the authenticator needs to decide, and to know whose scope to build. */
export type TokenCredential = {
  id: string;
  userId: string;
  permissions: string[];
  expiresAt: number;
  revokedAt: number | null;
};

export interface TokenWrites {
  create(token: NewToken): Promise<StoredToken>;
  /** Newest first, revoked ones included: the list shows what was revoked. */
  list(): Promise<StoredToken[]>;
  find(id: string): Promise<StoredToken | undefined>;
  /** Stamp `revokedAt`. Does nothing to a token already revoked, so the first time stands. */
  revoke(id: string, at: number): Promise<void>;
  /** Stamp `revokedAt` on every token not already revoked (ADR-0040). How many it stamped. */
  revokeAll(at: number): Promise<number>;
}

export interface TokenAuth {
  /**
   * The credential whose secret hashes to `hash`, or undefined. Returns revoked
   * and expired rows too: telling "unknown" from "revoked" from "expired" is the
   * caller's, and an unknown secret and a dead one both become the same 401.
   */
  byHash(hash: string): Promise<TokenCredential | undefined>;
  /** Record that the token was just used. */
  touch(id: string, at: number): Promise<void>;
}
