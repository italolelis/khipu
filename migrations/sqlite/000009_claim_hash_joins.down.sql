/* ---------------------------------------------------------------------------
   Nothing to undo on SQLite, and the file exists because the two chains must
   reach the same version number (`THE TWO CHAINS AGREE ON THEIR HIGHEST
   VERSION`): the stamp a deployment reports describes one number, not two.

   `migrations/postgres/000009_claim_hash_joins.up.sql` rewrites the Postgres
   view body so claims resolve by hash join instead of per row (khipu-private#190). SQLite's
   view is owned by `src/db/allocations.ts` and is deliberately shaped
   differently — SQLite skips an unreferenced claim column, so the per-row form
   was never the cost there.
--------------------------------------------------------------------------- */

SELECT 1;
