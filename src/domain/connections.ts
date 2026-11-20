/**
 * A stored connection to a source, and the encrypted credential on it.
 *
 * THE PORT CARRIES CIPHERTEXT AND NEVER A CREDENTIAL, which is the one
 * decision in this file and the reason `secret` is typed `string | null`
 * rather than as anything structured. What is actually stored today is an
 * AES-256-GCM envelope — `iv.tag.ciphertext`, base64, joined by dots — sealed
 * and opened by `src/lib/crypto.ts` under ONE app-wide key held in a 0600
 * keyfile beside the database. Not a per-user wrapped DEK: `docs/self-hosting/encryption.md`
 * describes that design and it is not the one in the code, and AGENTS.md is
 * blunt about what today's arrangement buys — "the key lives beside the
 * database, so it defends against a stray copy, not against someone who
 * already has the home directory".
 *
 * A port that took a `Credentials` object and encrypted behind the adapter
 * would put the cipher behind a dynamic `import()` and would have to be written
 * twice — and two implementations of an envelope is how one of them ends up
 * writing plaintext into a column nobody reads closely.
 * `store-parity.test.ts` asserts the stored column does not contain the secret
 * on both adapters, which is only a checkable claim because the boundary sits
 * here.
 *
 * SO THE ADAPTER DOES NOT KNOW WHAT A SECRET IS, and that is deliberate rather
 * than lazy: it stores a string it cannot read, exactly as it stores a
 * description.
 *
 * THE READ RETURNS THE SECRET AND THE LIST DOES NOT, which is the whole shape
 * of the two methods. `getCredentials` is about to open the envelope and needs
 * the ciphertext; the settings page renders a fingerprint and a status and must
 * not be able to reach one, because a projection that happens to include it
 * would serialise a credential into an RSC payload. Two methods rather than one
 * with a flag, since a flag is a thing a caller gets wrong.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/**
 * One source's connection row, ciphertext included. Server-side only.
 *
 * `secret` IS NULL FOR A ROW THAT EXISTS AND HOLDS NOTHING, which is a real
 * state and not a placeholder: `setStatus` creates nothing, but a source can be
 * marked in error before it was ever configured. "No row" and "a row with no
 * secret" both mean not connected, and `src/lib/sources/credentials.ts` treats
 * them the same way on purpose — what it refuses to collapse is either of those
 * against "a secret that will not open".
 */
export type StoredConnection = {
  id: number;
  userId: string;
  /** The adapter id, e.g. `bunq`. Unique per user, never globally. */
  sourceId: string;
  label: string | null;
  /** The AES-256-GCM envelope, as `src/lib/crypto.ts` writes it. */
  secret: string | null;
  /** A masked form of the primary secret. Safe to render; never reversible. */
  fingerprint: string | null;
  status: string;
  statusDetail: string | null;
  /** Seconds since the epoch, as integers. Not milliseconds. */
  lastTestedAt: number | null;
  lastSyncedAt: number | null;
  createdAt: number;
};

/**
 * What the browser may be told about a connection.
 *
 * THE SECRET IS ABSENT FROM THE TYPE AND NOT MERELY OMITTED BY THE QUERY, so
 * that a projection widened by hand is a compile error rather than a
 * credential on the wire. AGENTS.md: credentials are "never returned to the
 * browser — only a masked fingerprint".
 */
export type ConnectionSummary = {
  sourceId: string;
  fingerprint: string | null;
  status: string;
  statusDetail: string | null;
  lastTestedAt: number | null;
  lastSyncedAt: number | null;
};

/** Everything a caller may write onto a connection row. */
export type ConnectionPatch = {
  secret?: string | null;
  fingerprint?: string | null;
  status?: string;
  statusDetail?: string | null;
  lastTestedAt?: number | null;
  lastSyncedAt?: number | null;
};

/** Connections, read and written. Async everywhere; see `./accounts.ts`. */
export interface ConnectionStore {
  /**
   * This scope's row for one source, ciphertext and all, or `undefined`.
   *
   * SCOPED, AND THE INDEX IS NOT. `connections_user_source` is unique on
   * `(user_id, source_id)` rather than on `source_id` alone, because a global
   * unique would mean the second person to connect a bank overwrites the
   * first's encrypted key and then reads it. The predicate here is the other
   * half of that: an unscoped read would find the wrong row in a database
   * where the index permits two.
   */
  find(sourceId: string): Promise<StoredConnection | undefined>;

  /**
   * Write a connection's row, creating it if this scope has none for the source.
   *
   * AN UPSERT WHOSE `DO UPDATE` SETS ONLY WHAT ARRIVED, for the reason
   * `./meta.ts` gives about a patch: a caller recording a sync timestamp must
   * not blank the secret, and `undefined` and `null` cannot be collapsed
   * because clearing a field is a thing the settings form genuinely does.
   */
  save(sourceId: string, patch: ConnectionPatch): Promise<void>;

  /**
   * Change a connection this scope already has. Silent when there is none.
   *
   * DELIBERATELY NOT AN UPSERT, which is the difference from `save` and the
   * reason both exist. `setStatus` and `markSynced` describe something that
   * happened to a connection — a test, a sync — and a row minted by one of
   * them would be a connection nobody configured, showing in the settings list
   * with no secret and no way to have got there. Resolving without writing is
   * the honest answer to "record this against a connection that is not there".
   */
  patch(sourceId: string, patch: ConnectionPatch): Promise<void>;

  /** Forget a source's connection, secret included. */
  remove(sourceId: string): Promise<void>;

  /** Every connection this scope has, without any secret. For the browser. */
  list(): Promise<ConnectionSummary[]>;
}
