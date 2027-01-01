import { sql } from "drizzle-orm";
import * as schema from "@/db/schema.pg";
import type { ReaderCounter } from "@/domain/precomputed";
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

   SQLite needs none of this: one connection, one writer at a time.
--------------------------------------------------------------------------- */

/** The counters a held unit of work has touched and will advance at COMMIT. */
export type Pending = Set<ReaderCounter>;

/**
 * Move this reader's named counters on by one, on `tx`, sorted by name: THE one
 * lock order. Called as the LAST statement of the transaction it runs in, never
 * through a second `onClient`, which is a separate checkout and escapes it.
 */
export async function advanceCounters(
  tx: Pick<Tx, "insert">, userId: UserId, names: Iterable<ReaderCounter>,
): Promise<void> {
  const pc = schema.precomputedCounters;
  for (const name of [...new Set(names)].sort()) {
    await tx.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } });
  }
}
