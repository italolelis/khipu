/* ---------------------------------------------------------------------------
   GOALS, GOAL FUNDING AND STATE PROVISION LEAVE CORE (#173, ADR-0044). Goals and
   the Retirement reading were removed, and these three tables were read and
   written by nothing else: a Goal's progress was read from its funding accounts,
   never stored, and state provision was never in net worth. Every other table's
   rows are untouched; `pensions` stays, because net worth counts it.

   drizzle-kit's statements, copied in: `migrations:generate` refuses once the
   chain passes the baseline, so they were derived by `drizzle-kit generate`
   diffing the previous schema against this one. A drop only, so no table is
   recreated. THE DATA IN THEM IS GONE AFTER THIS: back up first
   (`docs/self-hosting/backups.md`).
--------------------------------------------------------------------------- */

DROP TABLE `goal_funding`;
DROP TABLE `goals`;
DROP TABLE `state_provisions`;
