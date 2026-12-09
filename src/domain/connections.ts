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
  /** The adapter id, e.g. `bunq`. Unique per user AND route, never globally. */
  sourceId: string;
  /**
   * How this Source's data arrives (#79): `api`, `aggregator`, or `application` for the
   * reader's own Aggregator credentials, which is not a Source. Typed `string` because it
   * is the column's type and `row-shapes.test.ts` holds the two equal; `Route` is the
   * narrower reading and `./aggregator.ts` owns it.
   */
  route: string;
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
  /** The application row only (`route = "application"`): the id pasted from the vendor's console. Null on every other row. */
  appId: string | null;
  /** The application row only: the signing algorithm, e.g. `RS256`. */
  keyAlgorithm: string | null;
  /** The application row only: the key type, e.g. `RSA-3072`. */
  keyType: string | null;
  /** The application row only: when the key pair was made, epoch seconds. */
  keyCreatedAt: number | null;
  /** An `aggregator` row only: the last fetch's `FeedReport`, as JSON. Null before the first fetch. */
  feed: string | null;
  /** The `api` row of a RETIRED Route (#86): its last day, `YYYY-MM-DD`. Null = not retired. */
  lastDay: string | null;
  /** The retired `api` row: when the reader marked the key revoked at the bank. Null while the reminder stands. */
  keyRevokedAt: number | null;
  /** An `aggregator` row: when the reader accepted the running cost. */
  costAcceptedAt: number | null;
  /** An `aggregator` row: the last rate-limit refusal. */
  rateLimitedAt: number | null;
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
  /** `api` or `aggregator`; the application row is never in a summary. */
  route: string;
  /** What the Source is called when no adapter names it: a bank's own name, stored on connecting (#82). */
  label: string | null;
  fingerprint: string | null;
  status: string;
  statusDetail: string | null;
  lastTestedAt: number | null;
  lastSyncedAt: number | null;
  /** The last fetch's `FeedReport` as JSON, on an `aggregator` row. Counts and reasons: no secret, no value. */
  feed: string | null;
  /** See `StoredConnection`: the four facts the switch rests on (#86). Dates and a day, no secret. */
  lastDay: string | null;
  keyRevokedAt: number | null;
  costAcceptedAt: number | null;
  rateLimitedAt: number | null;
};

/**
 * A Route is RETIRED when its Connection holds a last day (#86, ADR-0015): its span is closed there, its
 * rows and its row stay, and it never fetches again. A state of the Route's span, never a fifth Connection
 * state, so every caller asks this and none reads `lastDay` for itself.
 */
export const isRetired = (c: { lastDay?: string | null }): boolean => !!c.lastDay;

/**
 * THE CONNECTIONS A SOURCE IS IMPORTED THROUGH, one per Source (story 39). Freshness and onboarding ask "which
 * of the reader's connections feed Khipu, and how fresh are they", and `list()` (API rows only) could not see a
 * bank read through the Aggregator. A Source holding both Routes (bunq, while compared) is imported through its
 * `api` row alone, the bank row being checked beside it; once the `api` Route is retired the bank row is the one.
 * A retired `api` row never counts. Pure over `listAll()`.
 */
export function importingConnections<C extends { sourceId: string; route: string; lastDay?: string | null }>(all: readonly C[]): C[] {
  const apiLive = new Set(all.filter((c) => c.route === DEFAULT_ROUTE && !isRetired(c)).map((c) => c.sourceId));
  return all.filter((c) =>
    c.route === DEFAULT_ROUTE ? !isRetired(c) : c.route === AGGREGATOR_ROUTE && !apiLive.has(c.sourceId));
}

/** Everything a caller may write onto a connection row. */
export type ConnectionPatch = {
  label?: string | null;
  feed?: string | null;
  secret?: string | null;
  fingerprint?: string | null;
  status?: string;
  statusDetail?: string | null;
  lastTestedAt?: number | null;
  lastSyncedAt?: number | null;
  lastDay?: string | null;
  keyRevokedAt?: number | null;
  costAcceptedAt?: number | null;
  rateLimitedAt?: number | null;
};

/**
 * How a Source's data arrives (#79, ADR-0015, ADR-0016).
 *
 *   api          the adapter's own transport: bunq's key, a broker's login. The ONLY
 *                route that existed before #79, so it is the default everywhere.
 *   aggregator   the bank read through the Aggregator under a Consent.
 *
 * A Connection is unique per user, Source AND Route, because bunq holds an `api` and an
 * `aggregator` Connection at once while the second is checked beside the first. A CSV
 * Statement is a Route too in ADR-0015's sense, but it has no Connection (nothing to
 * configure), so it is not a value here; add it with the first thing that stores one.
 * The reader's own Aggregator application is a third kind of row, `application`, and is
 * deliberately NOT a `Route`: it is not a way a Source's data arrives, it is the
 * credential the `aggregator` route signs with. `./aggregator.ts` owns it.
 */
export const ROUTES = ["api", "aggregator"] as const;
export type Route = (typeof ROUTES)[number];
/** What every method defaults to, so a caller written before routes existed means the same thing. */
export const DEFAULT_ROUTE: Route = "api";
/** The other Route: the bank read through the Aggregator under a Consent. The one spelling, beside `DEFAULT_ROUTE`. */
export const AGGREGATOR_ROUTE = "aggregator" as const satisfies Route;

/**
 * A Connection's states. `unconfigured` is the column default and no code writes it; a
 * Source with no row is not connected and that is the whole of that state.
 *
 *   configured   has what it needs (a key, a Consent), not yet fetched.
 *   connected    the last fetch worked.
 *   error        the last attempt failed; the detail says why, and it is a FAULT.
 *   expired      a Consent ended on its date or was withdrawn at the bank (#79, ADR-0016).
 *                An arrangement ending, which only the reader can renew; not a fault.
 *
 * Retired is a state of a Route's span (ADR-0015), never a fifth value here.
 */
export const CONNECTION_STATES = ["configured", "connected", "error", "expired"] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

/**
 * Connections, read and written. Async everywhere; see `./accounts.ts`.
 *
 * EVERY METHOD TAKES AN OPTIONAL ROUTE THAT DEFAULTS TO `api`, which is what keeps
 * "one Connection per Source" true for every caller written before #79: they never
 * name a route, so they only ever reach the `api` row, and a Source that also has an
 * `aggregator` row cannot be confused with itself. A caller that means the other row
 * says so. The reader's Aggregator application is not reachable through here at all
 * (it is `route = "application"`, and `Route` has no such value); see `./aggregator.ts`.
 */
export interface ConnectionStore {
  /**
   * This scope's row for one source on one route, ciphertext and all, or `undefined`.
   *
   * SCOPED, AND THE INDEX IS NOT. `connections_user_source_route` is unique on
   * `(user_id, source_id, route)` rather than on `source_id` alone, because a global
   * unique would mean the second person to connect a bank overwrites the
   * first's encrypted key and then reads it. The predicate here is the other
   * half of that: an unscoped read would find the wrong row in a database
   * where the index permits two.
   */
  find(sourceId: string, route?: Route): Promise<StoredConnection | undefined>;

  /**
   * Write a connection's row, creating it if this scope has none for the source and route.
   *
   * AN UPSERT WHOSE `DO UPDATE` SETS ONLY WHAT ARRIVED, for the reason
   * `./meta.ts` gives about a patch: a caller recording a sync timestamp must
   * not blank the secret, and `undefined` and `null` cannot be collapsed
   * because clearing a field is a thing the settings form genuinely does.
   */
  save(sourceId: string, patch: ConnectionPatch, route?: Route): Promise<void>;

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
  patch(sourceId: string, patch: ConnectionPatch, route?: Route): Promise<void>;

  /** Forget a source's connection on one route, secret included. Its Consent goes with it. */
  remove(sourceId: string, route?: Route): Promise<void>;

  /**
   * Every `api` connection this scope has, without any secret. For the browser.
   *
   * `api` ONLY, ON PURPOSE. Every caller of this today (the sync loop, the Connections page) reads it as "the Sources I can fetch
   * through their own adapter", and a bunq `aggregator` row in the list would make each
   * of them fetch bunq twice or draw it twice. `listAll` is the one that sees both; a
   * caller moves to it deliberately, naming what it does with the second route.
   */
  list(): Promise<ConnectionSummary[]>;

  /** Every bank Connection on every route (never the application), ordered by Source then route. */
  listAll(): Promise<ConnectionSummary[]>;
}
