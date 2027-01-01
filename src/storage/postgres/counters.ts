import { getTableColumns, is, SQL, sql, type Table } from "drizzle-orm";
import * as schema from "@/db/schema.pg";
import type { InputCounter, ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import type { Tx } from "./sources";

/* ---------------------------------------------------------------------------
   ADVANCING AN INPUT COUNTER ON POSTGRES. ADR-0050, #129.

   AN ADVANCED COUNTER IS A ROW LOCK HELD UNTIL COMMIT, and that is the whole
   difficulty: two units that take counters in the order their writes happen to
   run can each hold the one the other wants next, and Postgres aborts one
   (40P01).

   SO A COUNTER IS THE LAST THING ANY TRANSACTION LOCKS, AND IN ONE ORDER:
   inside a held transaction (`Store.transaction`) an advance is only RECORDED,
   in the unit's `Pending` set, and `Store.transaction` advances the set once,
   sorted, as the last statement before COMMIT. A savepoint keeps its own set
   and hands it up only if it succeeds, so a rolled-back savepoint or unit
   advances nothing.

   `market` IS IN THE ORDER TOO, though no transaction today takes it with a
   reader's counters: the shared tables are written only by the global store,
   which never joins a scoped unit (`./index.ts` § createGlobalStore). Should one
   ever do so, it inherits the order rather than inventing one.

   SQLite needs none of this: one connection, one writer at a time.
--------------------------------------------------------------------------- */

/** The counters a held unit of work has touched and will advance at COMMIT. */
export type Pending = Set<ReaderCounter>;

/** A counter row: whose, and which. `market` is held by the shared holder. */
export type CounterKey = { holder: string; name: InputCounter };

/** THE one lock order: by holder, then by name. Every advance goes through it. */
function ORDER(a: CounterKey, b: CounterKey): number {
  return a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/**
 * Move each named counter on by one, on `tx`, in `ORDER`. Called as the LAST
 * statement of the transaction it runs in, never through a second `onClient`:
 * that is a separate checkout, which escapes the transaction.
 */
export async function advanceInOrder(tx: Pick<Tx, "insert">, keys: CounterKey[]): Promise<void> {
  const pc = schema.precomputedCounters;
  const unique = new Map(keys.map((k) => [`${k.holder}\u0000${k.name}`, k]));
  for (const { holder, name } of [...unique.values()].sort(ORDER)) {
    await tx.insert(pc).values({ holder, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } });
  }
}

/** This reader's named counters, advanced on `tx` in `ORDER`. */
export function advanceCounters(tx: Pick<Tx, "insert">, userId: UserId, names: Iterable<ReaderCounter>): Promise<void> {
  return advanceInOrder(tx, [...names].map((name) => ({ holder: userId, name })));
}

/**
 * A `where` that holds only when the write would change something. The SQLite
 * adapter's `differs` carries the argument; `is distinct from` is Postgres's
 * null-safe inequality.
 */
export function differs(table: Table, set: Record<string, unknown>): SQL {
  const columns = getTableColumns(table);
  const terms = Object.entries(set).map(([key, value]) => {
    const column = columns[key];
    if (!column) throw new Error(`differs: ${key} is not a column of this table`);
    return sql`${column} is distinct from ${is(value, SQL) ? value : sql.param(value, column)}`;
  });
  // Bracketed here, not by the caller: beside an owner check in an `and`, a bare
  // `or` binds looser and matches every reader's rows.
  return terms.length ? sql`(${sql.join(terms, sql` or `)})` : sql`false`;
}
