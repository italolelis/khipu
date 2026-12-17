import { sql } from "drizzle-orm";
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
 */
export async function advanceCounters(tx: Tx, userId: UserId, names: ReaderCounter[]): Promise<void> {
  const pc = schema.precomputedCounters;
  for (const name of new Set(names)) {
    await tx.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } });
  }
}

/**
 * A write method's `onClient`, with this reader's named counters advanced after
 * the write in the same Drizzle transaction (a savepoint inside an open one).
 * A write that throws rolls back and advances nothing.
 */
export function writer(onClient: Runner, userId: UserId) {
  return <T>(names: ReaderCounter[], run: (tx: Tx) => Promise<T>): Promise<T> =>
    onClient((outer) => outer.transaction(async (inner) => {
      const tx = inner as unknown as Tx;
      const result = await run(tx);
      await advanceCounters(tx, userId, names);
      return result;
    }));
}
