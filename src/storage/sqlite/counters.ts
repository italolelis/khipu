/* scope-audit: reaches the client directly because this is part of the SQLite
   adapter — see `./index.ts`. */
import { getTableColumns, is, SQL, sql, type Table } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import { db } from "./client";

/**
 * Move one reader's input counters on by one. ADR-0043, #131.
 *
 * CALLED BY THE ADAPTER'S OWN WRITE METHODS, after their write and inside the
 * same `db.transaction`, so a write that rolls back takes its advance with it
 * and no caller has to remember. One connection, so inside an open port
 * transaction this is in that transaction too.
 *
 * AT ONCE, PER WRITE, IS SAFE HERE, AND ONLY HERE. On Postgres a counter is a
 * row lock held to COMMIT, so per-write advances let two held units take them
 * in opposite orders and deadlock; there a unit records its counters and
 * advances them once, in one order, at COMMIT (`../postgres/counters.ts`).
 * SQLite has one connection and one writer at a time: no second transaction
 * exists to take the locks in the other order.
 */
export function advanceCounters(userId: UserId, names: ReaderCounter[]): void {
  const pc = schema.precomputedCounters;
  for (const name of new Set(names)) {
    db.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } })
      .run();
  }
}

/**
 * A `where` that holds only when the write would change something: any column in
 * `set` whose stored value differs from what it would be set to. Review of #129.
 *
 * WHY: an import re-files every row it reads, and most arrive exactly as stored.
 * `changes` cannot tell — an upsert reports one change whether it altered the
 * row or not (AGENTS.md § Traps → Persistence) — so a write that advanced on
 * every call made each no-op sync discard the reader's saved results. With this
 * as an upsert's `setWhere`, an identical row is not updated, reports no change
 * and returns no row, and the caller advances only when it got one back.
 *
 * `is not` because it is null-safe; `!=` against a null is null, never true, and
 * clearing a field would then count as no change. A plain value goes through the
 * column's own encoder, so a boolean is the integer SQLite stores.
 */
export function differs(table: Table, set: Record<string, unknown>): SQL {
  const columns = getTableColumns(table);
  const terms = Object.entries(set).map(([key, value]) => {
    const column = columns[key];
    if (!column) throw new Error(`differs: ${key} is not a column of this table`);
    return sql`${column} is not ${is(value, SQL) ? value : sql.param(value, column)}`;
  });
  // Bracketed here, not by the caller: beside an owner check in an `and`, a bare
  // `or` binds looser and matches every reader's rows.
  return terms.length ? sql`(${sql.join(terms, sql` or `)})` : sql`0`;
}
