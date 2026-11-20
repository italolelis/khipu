/* ---------------------------------------------------------------------------
   Indexes for the claim lookups `transaction_allocations` performs per row.

   THESE ARE HERE FOR PARITY, NOT FOR SQLITE'S BENEFIT. `src/db/allocations.ts`
   measured the correlated-subquery view at 48.8 ms on a real database and its
   comment records that adding an index to the previous version made it SLOWER —
   SQLite skips the unreferenced claim column entirely on the hot readers, so
   there is very little per-row work to accelerate.

   They are declared in both dialects because `schema-parity.ts` requires the
   two declarations to agree, and because an index that is merely unhelpful is a
   cheaper thing to carry than a second declaration somebody has to remember is
   Postgres-only. The reason they exist at all is `migrations/postgres`'s copy of
   this file, where the same lookups were seq-scanning eight-row tables thirteen
   thousand times per query.

   No view change here. SQLite's view body is owned by
   `src/db/allocations.ts` and rebuilt at connection time when its hash moves;
   only Postgres declares the view in a migration.
--------------------------------------------------------------------------- */

CREATE INDEX `pc_user_tx` ON `property_costs` (`user_id`,`transaction_id`);
CREATE INDEX `pc_user_split` ON `property_costs` (`user_id`,`split_id`);
CREATE INDEX `pi_user_tx` ON `property_instalments` (`user_id`,`transaction_id`);
CREATE INDEX `le_user_tx` ON `loan_events` (`user_id`,`transaction_id`);
