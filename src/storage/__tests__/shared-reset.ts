/**
 * Clearing the SHARED tables, for a test that needs to resolve from scratch.
 *
 * WHY THIS IS NOT A PORT METHOD, AND MUST NOT BECOME ONE. `securities`,
 * `prices` and `fx_rates` carry no `user_id`. `src/domain/store.ts` says why at
 * length: they are shared so that every user does not pay to fetch the same
 * history, and a repository hanging off a SCOPED store would be an invitation
 * to add `WHERE user_id = ?` to a table that has no such column. So no scope
 * can clear them, deliberately.
 *
 * `src/domain/market.ts` and `src/domain/global.ts` go further and decline a
 * delete altogether: "a method that exists only to let a test run twice is a
 * method somebody eventually calls in anger on a table every tenant shares."
 * That argument is correct and this module does not weaken it. The need is
 * real, but it belongs to the HARNESS rather than to the port — which is the
 * whole distinction, and the reason the fix lives under `__tests__/` where no
 * production path can import it.
 *
 * WHAT IT REPLACED, AND WHY THAT HAD TO GO. `crypto-pricing.test.ts` cleared
 * these three tables with `db.$client.prepare("DELETE FROM ...")` — the raw
 * SQLite handle, which under `DATABASE_ADAPTER=postgres` is the refusing `db`
 * from `src/db/index.ts`. Four such calls were the ONLY thing left keeping that
 * file off the parity suite after everything else in it moved onto the port,
 * and the file is not about SQLite in any other way. `scripts/pg-classify.ts`
 * is explicit that its sqlite-only marker "IS NOT AN ESCAPE HATCH FOR A FAILING
 * TEST" — a file ABOUT one adapter is a different thing from a file the harness
 * cannot yet set up — so declaring it would have been the wrong instrument and
 * would have stopped `test:pg` running it at all.
 *
 * ONE FUNCTION PER THING A TEST ACTUALLY CLEARS, rather than a general
 * `exec(sql)`. A general escape hatch takes arbitrary SQL, and arbitrary SQL in
 * a helper named `reset` is how a `DELETE FROM transactions` eventually gets
 * written against a shared connection. Each function below names its table and
 * takes the one key it filters on. Adding a fourth is a visible decision.
 *
 * THE DIALECT SPLIT IS PLACEHOLDERS AND NOTHING ELSE. `?` on SQLite, `$1` on
 * Postgres, same statement otherwise — the same shape every `.sql` pair in
 * each adapter's own `sql` directory has.
 */
import { adapter } from "@/db";
import { withPostgresClient } from "@/db/pg";

/**
 * Run one parameterised statement on whichever adapter is configured.
 *
 * THE SQLITE CLIENT IS REACHED BY A DYNAMIC IMPORT, INSIDE THE BRANCH THAT USES
 * IT. khipu-private#149 moved the connection into `src/storage/sqlite/client.ts` and that
 * module REFUSES to load under `DATABASE_ADAPTER=postgres` — deliberately, so a
 * selector bug cannot open a local file beside the Postgres nobody is reading.
 * A static import here would therefore throw at module evaluation on the
 * Postgres half of this very helper, and it would put the native driver into a
 * static graph reaching a test file, which is the exclusion
 * `adapter-boundaries.test.ts` exists to keep true.
 */
async function onShared(sqlite: string, postgres: string, params: unknown[]): Promise<void> {
  if (adapter === "postgres") {
    await withPostgresClient(async (client) => {
      await client.query(postgres, params);
    });
    return;
  }
  const { db } = await import("@/storage/sqlite/client");
  db.$client.prepare(sqlite).run(...params);
}

/** Forget one instrument, so the next resolve starts with no stored answer. */
export async function forgetSecurity(id: string): Promise<void> {
  await onShared(
    "DELETE FROM securities WHERE id = ?",
    "DELETE FROM securities WHERE id = $1",
    [id],
  );
}

/** Forget one symbol's closes, so the next sync fetches rather than reads. */
export async function forgetPrices(symbol: string): Promise<void> {
  await onShared(
    "DELETE FROM prices WHERE symbol = ?",
    "DELETE FROM prices WHERE symbol = $1",
    [symbol],
  );
}

/** Forget one quote currency's rates — the stablecoin case this test covers. */
export async function forgetFxQuote(quote: string): Promise<void> {
  await onShared(
    "DELETE FROM fx_rates WHERE quote = ?",
    "DELETE FROM fx_rates WHERE quote = $1",
    [quote],
  );
}
