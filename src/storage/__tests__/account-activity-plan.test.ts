import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { sqlIn } from "@/storage/sql";

/* ---------------------------------------------------------------------------
   Account activity must reach each account's latest day THROUGH ITS OWN INDEX
   (#135).

   This read runs on every dashboard page. Without one index over
   the account, the reader and the date, Postgres answered each account's `max(date)`
   by walking the date index backwards, throwing away every other account's
   rows on the way, so the cost grew with the whole ledger rather than with the
   number of accounts. A lost index is invisible to every figure test: the
   dates stay right and every page gets slower.

   POSTGRES NEEDS A VACUUMED, ANALYSED LEDGER, or this guard is vacuous. On empty
   tables it picked a new index that it ignored on a full one: `max(date)` asks
   for `DESC NULLS FIRST`, which `tx_date` read backwards already gives, so a
   `DESC NULLS LAST` index (drizzle's `.desc()`) was never considered. The
   vacuum is what autovacuum does to a real ledger, and without it an index
   read is priced as a heap fetch. SQLite plans from the schema alone.

   It reads the file the adapter reads.
--------------------------------------------------------------------------- */

const INDEX = "tx_account_user_date";
const READER = "account-activity-plan";

async function plan(): Promise<string> {
  if (adapter === "postgres") {
    const { withPostgresClient } = await import("@/db/pg");
    const sql = sqlIn("src/storage/postgres/sql")("account-activity");
    return withPostgresClient(async (client) => {
      /* Committed, because VACUUM refuses a transaction; deleted afterwards. */
      const forget = () => client.query("DELETE FROM users WHERE id = $1", [READER]);
      await forget();
      try {
        await client.query("INSERT INTO users (id) VALUES ($1)", [READER]);
        await client.query(`INSERT INTO accounts (id, user_id, name)
          SELECT $1 || n, $1, 'Account ' || n FROM generate_series(1, 10) n`, [READER]);
        await client.query(`INSERT INTO transactions
            (user_id, account_id, date, amount, description, external_id)
          SELECT $1, $1 || (1 + n % 10), to_char(date '2030-01-01' + n / 10, 'YYYY-MM-DD'),
                 -1, 'x', n::text
          FROM generate_series(1, 5000) n`, [READER]);
        await client.query("VACUUM ANALYZE accounts");
        await client.query("VACUUM ANALYZE transactions");
        return JSON.stringify(
          (await client.query(`EXPLAIN (FORMAT JSON) ${sql}`, [READER])).rows);
      } finally {
        await forget();
      }
    });
  }
  const { db } = await import("@/storage/sqlite/client");
  const sql = sqlIn("src/storage/sqlite/sql")("account-activity");
  return JSON.stringify(db.$client.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({ userId: READER }));
}

test("account-activity.sql FINDS EACH ACCOUNT'S LATEST DAY IN ITS OWN INDEX", async () => {
  const found = await plan();
  assert.ok(
    found.includes(INDEX),
    `the plan does not use ${INDEX}, so every dashboard page scans other accounts' rows `
    + `to find one date. Plan: ${found}`,
  );
});
