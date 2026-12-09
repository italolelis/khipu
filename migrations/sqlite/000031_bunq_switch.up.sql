/* ---------------------------------------------------------------------------
   THE bunq SWITCH (#86, spec #73, ADR-0016's five conditions). Hand-written, in the
   style of 000029 and 000030: `migrations:generate` refuses once the chain passes
   the baseline. Every column is nullable and added with no default, so SQLite
   adds each in place and no table is recreated.

   connections.last_day          the `api` row of a retired Route: its last day
   connections.key_revoked_at    that row: the reader marked the key revoked at the bank
   connections.cost_accepted_at  the `aggregator` row: condition 5, the reader's act
   connections.rate_limited_at   the `aggregator` row: condition 4, the last refusal
   route_comparisons.api_internal / aggregator_internal
                                 condition 3, per line; null = recorded before it was measured

   `schema.ts` carries the argument for each.
--------------------------------------------------------------------------- */

ALTER TABLE `connections` ADD `last_day` text;
ALTER TABLE `connections` ADD `key_revoked_at` integer;
ALTER TABLE `connections` ADD `cost_accepted_at` integer;
ALTER TABLE `connections` ADD `rate_limited_at` integer;
ALTER TABLE `route_comparisons` ADD `api_internal` integer;
ALTER TABLE `route_comparisons` ADD `aggregator_internal` integer;
