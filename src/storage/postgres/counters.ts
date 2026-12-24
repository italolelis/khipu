import { getTableColumns, is, SQL, sql, type Table } from "drizzle-orm";
import * as schema from "@/db/schema.pg";
import type { InputCounter, ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import type { Runner, Tx } from "./sources";

/* ---------------------------------------------------------------------------
   ADVANCING AN INPUT COUNTER ON POSTGRES. ADR-0043, #129, #131, #132.

   AN ADVANCED COUNTER IS A ROW LOCK HELD UNTIL COMMIT, and that is the whole
   difficulty. Two orders were tried before this one and each deadlocked:

   - AFTER EACH WRITE. A held import took the counter on its first row and then
     locked each later row; a single-row write elsewhere took its row and then
     waited on the counter.
   - BEFORE EACH WRITE (544ebef2). That fixed counter-vs-row, but inside a held
     transaction each write CALL still took its own counters as it ran, so the
     unit took them in the order its writes happened to run. An import writes
     transactions and then holdings; a price sync values holdings and then may
     write transactions. Two such units for one reader each held the counter the
     other wanted next, and Postgres aborted one (40P01): a failed import with
     nothing wrong in its data. `precomputed-counter-order.test.ts` is that case.

   SO A COUNTER IS THE LAST THING ANY TRANSACTION LOCKS, AND IN ONE ORDER:
   - Inside a held transaction (`Store.transaction`) a write only RECORDS the
     counters it touched, in the unit's `Pending` set; `Store.transaction`
     advances them once, sorted by `ORDER`, as the last statement before COMMIT.
     A savepoint keeps its own set and hands it up only if it succeeds, so a
     rolled-back savepoint or unit advances nothing.
   - Outside one (autocommit), the write and its advance are one short
     transaction, the advance last — the same shape.
   A transaction therefore never holds a counter while it waits on a data row,
   and two transactions waiting on each other's counters took them in the same
   order: neither cycle can form.

   `market` IS IN THE ORDER TOO, though no transaction today takes it with a
   reader's counters: the shared tables are written only by the global store,
   which never joins a scoped unit (`./index.ts` § createGlobalStore). Should one
   ever do so, it inherits the order rather than inventing one.

   SQLite needs none of this: one connection, one writer at a time.
--------------------------------------------------------------------------- */

/** A counter row: whose, and which. `market` is held by the shared holder. */
export type CounterKey = { holder: string; name: InputCounter };

/** The counters a held unit of work has touched and will advance at COMMIT. */
export type Pending = Set<ReaderCounter>;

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
 * A write method's `onClient`, with this reader's named counters counted.
 *
 * `pending` is the held unit's set when there is one: the write runs and its
 * counters are only RECORDED, for `Store.transaction` to advance at COMMIT. It
 * runs directly on the unit, with NO SAVEPOINT of its own: that was two more
 * round trips on every imported row, for an advance that does not happen here.
 * So a write that throws part-way may have left rows behind for a caller that
 * catches it, and its counters are recorded all the same. Counting too much
 * costs one recalculation; counting too little shows a wrong figure.
 *
 * Without a unit the write and the advance are one transaction, the advance
 * last, and a write that throws leaves neither.
 *
 * `changed`, when given, says from the result whether the write altered any
 * row; nothing is counted unless it did, so a re-import of an unchanged row
 * moves nothing.
 */
export function writer(onClient: Runner, userId: UserId, pending?: Pending) {
  return async <T>(names: ReaderCounter[], run: (tx: Tx) => Promise<T>, changed?: (result: T) => boolean): Promise<T> => {
    if (pending) {
      let untouched = false;
      try {
        const result = await onClient(run);
        untouched = changed !== undefined && !changed(result);
        return result;
      } finally {
        if (!untouched) for (const name of names) pending.add(name);
      }
    }
    return onClient((outer) => outer.transaction(async (inner) => {
      const tx = inner as unknown as Tx;
      const result = await run(tx);
      if (!changed || changed(result)) await advanceCounters(tx, userId, names);
      return result;
    }));
  };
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
