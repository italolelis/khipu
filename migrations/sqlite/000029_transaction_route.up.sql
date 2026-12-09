/* ---------------------------------------------------------------------------
   WHICH ROUTE DELIVERED A TRANSACTION (#84, ADR-0015).

   One bank can now arrive by more than one Route (its own API, a Statement, an
   Aggregator), and each Route owns the days it delivered. That ownership is
   DERIVED from the rows, per account and Route: the first and last day a Route
   delivered and when it first arrived (`lib/sources/spans.ts`). So the grain has
   to say which Route each row came by, and this is that fact.

   `api` | `aggregator` | `statement`. NULL for every row from before the column:
   one Source had exactly one adapter then, so a NULL reads as that adapter's own
   Route (an API adapter's rows are `api`, a file adapter's `statement`). Not
   backfilled here because SQL cannot know which adapters read files.

   A plain nullable ADD COLUMN, which SQLite does in place: no table recreate.
--------------------------------------------------------------------------- */

ALTER TABLE `transactions` ADD `route` text;
