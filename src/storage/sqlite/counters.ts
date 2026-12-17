/* scope-audit: reaches the client directly because this is part of the SQLite
   adapter — see `./index.ts`. */
import { sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ReaderCounter } from "@/domain/precomputed";
import type { UserId } from "@/domain/store";
import { db } from "./client";

/**
 * Move one reader's input counters on by one. ADR-0042, #131.
 *
 * CALLED BY THE ADAPTER'S OWN WRITE METHODS, after their write and inside the
 * same `db.transaction`, so a write that rolls back takes its advance with it
 * and no caller has to remember. One connection, so inside an open port
 * transaction this is in that transaction too.
 */
export function advanceCounters(userId: UserId, names: ReaderCounter[]): void {
  const pc = schema.precomputedCounters;
  for (const name of new Set(names)) {
    db.insert(pc).values({ holder: userId, name, value: 1 })
      .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } })
      .run();
  }
}
