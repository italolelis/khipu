import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { sqlIn } from "@/storage/sql";

/* ---------------------------------------------------------------------------
   The spend aggregates must read `transaction_allocations` ONCE.

   WHAT THIS GUARDS. Both queries join the allocations view to `accounts`, and
   Postgres chose to put `accounts` on the outer side of a nested loop —
   re-evaluating the ENTIRE view once per account. Measured on a copy of a real
   database, fifteen accounts:

     Append (actual time=4.3..35.3 rows=6781 loops=15)

   Fifteen passes over thirteen thousand transactions, each re-deriving every
   claim, for one aggregate.

   IT SURVIVED A FIX ALREADY, WHICH IS WHY IT IS A TEST. The claim indexes and
   the LATERAL view body of khipu-private#150 made each pass cheaper and left it happening
   fifteen times, because neither touched the join order. A plan regression is
   invisible to every figure test here: the numbers stay right and the page
   takes three times longer. `MATERIALIZED` is what makes one pass structural
   rather than the planner's opinion, so its presence is the property worth
   pinning.

   NOT `loops`, AND THAT IS DELIBERATE. Asserting `Actual Loops = 1` over the
   transactions scan is the direct statement of the property, and here it would
   be VACUOUS: it needs `ANALYZE`, and on the handful of fixture rows a test can
   afford the planner picks a hash join and reports one loop whether or not the
   SQL says `MATERIALIZED`. The guard would pass on the broken query. The CTE is
   in the plan at any data volume, including none.

   AND IT ASSERTS THE CTE BY NAME. An earlier version asserted that the plan
   held ANY CTE, which review caught: marking some unrelated CTE materialized
   for its own reasons would have kept this green with the fence deleted. Both
   axes of the review flagged it independently, which is the tell that a guard
   is testing a proxy rather than the property.

   `EXPLAIN` WITHOUT `ANALYZE`, so nothing executes and no fixtures are needed.
   It reads the same files the adapter reads, through the same loader, so it
   cannot drift from the queries that actually run.
--------------------------------------------------------------------------- */

/** The fence each query declares, and the file that must declare it. */
const FENCED = [
  { query: "monthly-spend", cte: "allocation_rows", params: 4 },
  { query: "category-spend", cte: "allocation_rows", params: 3 },
  /* Not a join-order fence but the same property: a per-category subquery
     re-derived every claim once per category (khipu-private#190). The aggregate is the fix
     and `MATERIALIZED` keeps it one pass. */
  { query: "category-rows", cte: "allocation_counts", params: 1 },
] as const;

/* POSTGRES ONLY, AND SKIPPED RATHER THAN RETURNED. An early return makes this
   file a silent green under `npm run test:unit`, which reads as coverage it does
   not have; `skip` says so in the output. SQLite's copies of these queries are a
   different question — `EXPLAIN QUERY PLAN` speaks another language, and
   `src/db/allocations.ts` records that SQLite treats the view as a co-routine
   and skips the unreferenced claim column, which is why the loop was never the
   cost there. */
const notPostgres = adapter !== "postgres"
  ? `the plan of a Postgres query: this run is on ${adapter}`
  : false;

for (const { query, cte, params } of FENCED) {
  test(`${query}.sql READS THE ALLOCATIONS VIEW ONCE, not once per account/category`,
    { skip: notPostgres }, async () => {
    const { withPostgresClient } = await import("@/db/pg");
    const sql = sqlIn("src/storage/postgres/sql")(query);

    /* A REAL USER ID IS NOT NEEDED: the plan has the same shape whoever asks,
       and `EXPLAIN` without `ANALYZE` never runs the query. A syntactically
       valid parameter is all this has to supply — the third, where a query takes one, is the broker
       list (an empty array is a valid one), and the fourth the last day read, which
       `monthly-spend` gained with Wrapped (#162). The count is the query's, not
       a guess: `pg` refuses a bind with too few, and this test sat red under
       `test:pg` from #162 until #181 ran it. */
    const plan = await withPostgresClient(async (client) => {
      const { rows } = await client.query(
        `EXPLAIN (FORMAT JSON) ${sql}`,
        ["00000000-0000-0000-0000-000000000000", "EUR", [], "9999-12-31"].slice(0, params),
      );
      /* Postgres returns the JSON under a column literally called `QUERY PLAN`,
         space and all. Named here rather than reached for positionally. */
      return (rows[0] as Record<string, [{ Plan: unknown }]>)["QUERY PLAN"]!;
    });

    const names: string[] = [];
    const walk = (node: Record<string, unknown>) => {
      if (typeof node["CTE Name"] === "string") names.push(node["CTE Name"] as string);
      for (const child of (node["Plans"] as Record<string, unknown>[] | undefined) ?? []) {
        walk(child);
      }
    };
    walk(plan[0]!.Plan as Record<string, unknown>);

    assert.ok(
      names.includes(cte),
      `${query}.sql's plan has no \`${cte}\` CTE, so the allocations view is inlined and `
      + "free to be re-evaluated once per account. That is the regression this guards: "
      + `figures stay correct and the query triples. Plan CTEs found: ${
        names.length ? names.join(", ") : "none"}`,
    );
  });
}
