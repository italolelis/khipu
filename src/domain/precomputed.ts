/* ---------------------------------------------------------------------------
   The Precomputed result store and its input counters. ADR-0050, ADR-0008.

   A Precomputed result (GLOSSARY.md) is a figure worked out from the reader's
   own data and kept, so a page can show it without working it out again. It is
   only ever current while the inputs it was built from are unchanged — and
   reading the inputs to find that out is the cost being avoided, so the inputs
   carry a VERSION instead: one counter per kind of input, to be advanced by the
   storage adapter in the same database transaction as the write. Market writes
   advance `market`; NO WRITE TO A READER'S OWN DATA ADVANCES ITS COUNTER YET
   (#131), so a stored result can be stale and nothing may show one until that
   lands (ADR-0050 § Where this stands).

   ONE COUNTER PER KIND OF INPUT, NOT ONE PER READER, so a renamed Category does
   not discard portfolio performance. Each kind of result names the counters it
   depends on. `market` is the one shared counter: prices and FX belong to no
   single reader, so it has no owner and every reader sees the same value.

   THE RESULT IS RETURNED UNPARSED, as `./health-scores.ts` returns its
   breakdown: its shape is the calculation's, and a corrupt row is that module's
   to treat as a miss rather than storage's to throw over.

   NO READER ID IN ANY SIGNATURE, as on every port `Scope` carries
   (`./store.ts`). A reading of another Member's data through a Grant must never
   reach this store at all (ADR-0050 § 2); that is the caller's check, because
   only the caller knows whose data it is reading and for whom.
--------------------------------------------------------------------------- */

/**
 * The counters on one reader's own data. #131 will advance them from every write.
 * `ownSecurities` is the reader's own Security labels and symbol overrides
 * (ADR-0041); the shared Security rows are `market`'s.
 */
export type ReaderCounter = "transactions" | "holdings" | "accounts" | "settings" | "ownSecurities";

/** Every input counter. `market` is shared by all readers; market writes advance it. */
export type InputCounter = ReaderCounter | "market";

/**
 * The holder of the shared `market` counter in `precomputed_counters`, where
 * every other row's holder is a user id. User ids are UUIDs and cannot spell it.
 */
export const MARKET_HOLDER = "market";

/** The value of each named counter, as read. A counter never advanced is 0. */
export type CounterValues = Partial<Record<InputCounter, number>>;

/** Which kind of Precomputed result. One table holds them all. */
export type PrecomputedKind = "performance";

/**
 * What identifies one stored result within a reader and a kind.
 *
 * `params` is the calculation's own canonical string of its parameters; the
 * store compares it, never parses it. `day` is the valuation day, YYYY-MM-DD —
 * a result valued as of yesterday is stale today even when nothing changed.
 * `version` is the calculation's version constant: bumping it makes every
 * stored result a miss.
 */
export type PrecomputedKey = { params: string; day: string; version: number };

export type StoredPrecomputed = {
  /** The counters the result was built from, exactly as they were saved. */
  counters: CounterValues;
  /** The serialised result, unparsed. */
  result: string;
};

export interface PrecomputedStore {
  /**
   * The stored result for this key, or null. Matches on params, day AND
   * version; one stored for another day or another version is a miss.
   */
  read(kind: PrecomputedKind, key: PrecomputedKey): Promise<StoredPrecomputed | null>;
  /** The current value of each named counter; `market` is the shared one. */
  counters<N extends InputCounter>(names: N[]): Promise<Record<N, number>>;
  /**
   * Save the result only if every counter in `counters` still has the value
   * given. Returns whether it saved. A save replaces whatever this reader had
   * stored for the same kind and params, on any day or version, so old days do
   * not accumulate.
   */
  saveIfUnchanged(
    kind: PrecomputedKind, key: PrecomputedKey, counters: CounterValues, result: string,
  ): Promise<boolean>;
  /**
   * Move this reader's named counters on by one, in the transaction the store
   * is bound to.
   *
   * THE ADAPTER'S OWN WRITE METHODS WILL BE THE CALLERS (#131), not application
   * code: a counter a caller had to remember is a counter a new write path
   * forgets. It is on the port so the contract test can prove a rolled-back
   * advance moves nothing, on both adapters.
   */
  advance(names: ReaderCounter[]): Promise<void>;
}

/**
 * A stored counters column, parsed; null when it is not a JSON object of
 * numbers. Pure, so both adapters read a corrupt row as the same miss.
 */
export function parsedCounters(stored: string): CounterValues | null {
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.values(value).every((v) => typeof v === "number") ? value as CounterValues : null;
}
