/* ---------------------------------------------------------------------------
   CURSOR PAGINATION, THE ONE MECHANISM EVERY LIST ENDPOINT USES. Zalando 160.

   A list of rows that grows with imported data is paged by the DATABASE
   (AGENTS.md), and an API list is paged by a KEYSET cursor rather than OFFSET:
   a client walking a list while a sync inserts rows must not see one twice or
   miss one, which an offset cannot promise and a keyset on a stable unique
   ordering can. The screen keeps its page numbers (a reader jumps to a page; a
   client never does) and shares the same SQL file.

   WHAT A LIST ENDPOINT DOES, AND WHAT THIS FILE GIVES IT
     1. orders by a STABLE UNIQUE key — a tie-breaking id last — and puts the
        key's predicate in SQL as `(a < $a or (a = $a and id < $id))`;
        a NULLABLE key column is `coalesce`d on both sides, because NULLs sort
        first on SQLite and last on Postgres and the two walks would differ;
     2. asks the store for `peek(limit)` rows, one more than the page;
     3. `windowOf(rows, limit, keyOf)` trims the extra and names the key of the
        last row kept, which is the next page's `after`;
     4. `encodeCursor(key, fingerprint)` makes it the opaque `cursor` string;
        `decodeCursor` reverses it and throws `InvalidCursor` on anything else.
     5. count and totals are computed in SQL over the whole FILTERED set by the
        same clause, never from the page.

   THE CURSOR IS OPAQUE AND TIED TO ITS FILTER. A client must not build one, so
   it is base64url JSON with a version; and it carries a fingerprint of the
   filter it was issued for, so a cursor replayed under another filter is an
   error instead of a silent jump into the middle of a different list. It is not
   signed: it holds only a position inside the caller's own data, and a forged
   one can name only a position the caller may read anyway.

   `limit` has a default and a hard maximum (`clampLimit`); the API declares the
   same numbers in the spec so a client sees them, and the spec's validation
   refuses what is outside them before a handler runs.
--------------------------------------------------------------------------- */
import { createHash } from "node:crypto";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

/** A cursor that is malformed, for another filter, or from another version. */
export class InvalidCursor extends Error {
  constructor(message = "The cursor is not valid for this request. Start again without one.") {
    super(message);
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isInteger(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(limit, 1), MAX_LIMIT);
}

/** How many rows to read for a page of `limit`: one more, to learn whether another page exists. */
export const peek = (limit: number): number => limit + 1;

/** Stable across key order, so `{a,b}` and `{b,a}` are one filter. `undefined` and `null` are one value: absent. */
export function fingerprint(filter: Record<string, unknown>): string {
  const keys = Object.keys(filter).filter((k) => filter[k] !== undefined && filter[k] !== null).sort();
  const text = JSON.stringify(keys.map((k) => [k, filter[k]]));
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const VERSION = 1;

export function encodeCursor(key: unknown, filterPrint: string): string {
  return Buffer.from(JSON.stringify({ v: VERSION, f: filterPrint, k: key })).toString("base64url");
}

/**
 * The key a cursor holds. `parse` receives the raw key and returns it typed, or
 * null when it is not the shape this list's keys have.
 */
export function decodeCursor<K>(token: string, filterPrint: string, parse: (raw: unknown) => K | null): K {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursor();
  }
  const c = body as { v?: unknown; f?: unknown; k?: unknown } | null;
  if (!c || typeof c !== "object" || c.v !== VERSION) throw new InvalidCursor();
  if (c.f !== filterPrint) {
    throw new InvalidCursor("The cursor was issued for a different filter. Start again without one.");
  }
  const key = parse(c.k);
  if (key === null) throw new InvalidCursor();
  return key;
}

/** The page out of a `peek` read: the rows to return and the key to resume after, or null on the last page. */
export function windowOf<T, K>(rows: T[], limit: number, keyOf: (row: T) => K): { items: T[]; next: K | null } {
  if (rows.length <= limit) return { items: rows, next: null };
  const items = rows.slice(0, limit);
  return { items, next: keyOf(items[items.length - 1]!) };
}
