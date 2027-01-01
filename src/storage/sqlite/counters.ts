/* scope-audit: reaches the client directly because this is part of the SQLite
   adapter — see `./index.ts`. */
import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import { db } from "./client";

/**
 * Move one reader's input counters on by one. ADR-0050.
 *
 * INSIDE AN OPEN PORT TRANSACTION THIS IS IN IT TOO, one connection being all
 * there is, so a unit that rolls back takes its advance with it.
 *
 * AT ONCE IS SAFE HERE, AND ONLY HERE. On Postgres a counter is a row lock held
 * to COMMIT, so advancing as a unit goes lets two held units take counters in
 * opposite orders and deadlock; there a unit records them and advances once, in
 * one order, at COMMIT (`../postgres/counters.ts`). SQLite has one writer at a
 * time: no second transaction exists to take the locks the other way.
 */
export function advanceCounters(userId: UserId, names: ReaderCounter[]): void {
  const pc = schema.precomputedCounters;
  for (const name of new Set(names)) {
    db.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } })
      .run();
  }
}
