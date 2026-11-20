/* ---------------------------------------------------------------------------
   The financial health score's daily snapshots.

   ONE ROW PER (user, day), written by the events that change the score's
   inputs — an import, a sync, advice, the daily trigger — and read back as a
   series for the trend. A later write on the same day replaces the earlier
   one, so a day of syncs is one point. ADR-0008 is why a computed result is
   stored at all; `src/lib/health-score.ts` is what it is a snapshot of.

   `breakdown` IS RETURNED UNPARSED, as `./ai.ts` returns advice: its shape is
   `lib/health-score.ts`'s, and a corrupt row is that module's to treat as
   missing rather than storage's to throw over.
--------------------------------------------------------------------------- */

export type NewHealthScore = {
  /** YYYY-MM-DD. */
  day: string;
  score: number;
  measurable: number;
  breakdown: string;
  trigger: string;
};

export type HealthScorePoint = { day: string; score: number; measurable: number };

export interface HealthScoreStore {
  /** Write today's snapshot, replacing one already written today. */
  record(row: NewHealthScore): Promise<void>;
  /** Every snapshot on or after `since` (YYYY-MM-DD), oldest first. */
  history(since: string): Promise<HealthScorePoint[]>;
  /** Whether a snapshot exists for `day` — the daily trigger's question. */
  has(day: string): Promise<boolean>;
}
