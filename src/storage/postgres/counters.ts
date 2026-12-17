import { getTableColumns, is, SQL, sql, type Table } from "drizzle-orm";
import * as schema from "@/db/schema.pg";
import type { ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import type { Runner, Tx } from "./sources";

/**
 * Move one reader's input counters on by one. ADR-0042, #131.
 *
 * CALLED BY THE ADAPTER'S OWN WRITE METHODS, on the SAME Drizzle transaction
 * as their write (`tx.transaction(inner => …)`), never through a second
 * `onClient`: that is a separate checkout, which escapes the transaction.
 *
 * IN NAME ORDER, so two writes naming the same counters lock them in the same
 * order and cannot deadlock on each other's counter rows.
 */
export async function advanceCounters(tx: Tx, userId: UserId, names: ReaderCounter[]): Promise<void> {
  const pc = schema.precomputedCounters;
  for (const name of [...new Set(names)].sort()) {
    await tx.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } });
  }
}

/**
 * Take the row lock on this reader's named counters WITHOUT moving them: the
 * write that follows may turn out to change nothing. The no-op `set` still
 * locks the row, as any `DO UPDATE` does, and a missing row is created at 0 —
 * the value a never-advanced counter already reads.
 */
async function lockCounters(tx: Tx, userId: UserId, names: ReaderCounter[]): Promise<void> {
  const pc = schema.precomputedCounters;
  for (const name of [...new Set(names)].sort()) {
    await tx.insert(pc).values({ holder: userId, name, value: 0 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value}` } });
  }
}

/**
 * A write method's `onClient`, with this reader's named counters advanced in
 * the same Drizzle transaction (a savepoint inside an open one). A write that
 * throws rolls back and advances nothing.
 *
 * THE COUNTER IS LOCKED BEFORE THE DATA, NEVER AFTER. Review of #129: with the
 * advance after the write, an import holding a transaction took the counter on
 * its first row and then locked each later row, while a single-row write
 * elsewhere locked its row and then waited on the counter — each waiting on
 * the other, and Postgres killing one. Counter first, on every path, is one
 * lock order. It does not cover two held transactions that each take TWO
 * counters through separate calls in opposite orders; Postgres detects that
 * and aborts one, and nothing in Khipu holds such a pair today.
 *
 * `changed`, when given, says from the result whether the write altered any
 * row; the counters are then locked first and advanced only if it did, so a
 * re-import of an unchanged row moves nothing. Without it the write always
 * counts, and the advance itself is the first lock. SQLite needs neither: one
 * connection, one writer at a time.
 */
export function writer(onClient: Runner, userId: UserId) {
  return <T>(names: ReaderCounter[], run: (tx: Tx) => Promise<T>, changed?: (result: T) => boolean): Promise<T> =>
    onClient((outer) => outer.transaction(async (inner) => {
      const tx = inner as unknown as Tx;
      if (!changed) {
        await advanceCounters(tx, userId, names);
        return run(tx);
      }
      await lockCounters(tx, userId, names);
      const result = await run(tx);
      if (changed(result)) await advanceCounters(tx, userId, names);
      return result;
    }));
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
  return terms.length ? sql.join(terms, sql` or `) : sql`false`;
}
