/**
 * Goals, and which accounts fund them.
 *
 * ONE AGGREGATE, TWO TABLES, THE SAME SHAPE `./periods.ts` ALREADY SETS. A
 * Goal's progress is read from its Funding source rather than stored — see the
 * glossary's "Funding source" entry — so `goal_funding` is a child table with
 * no existence of its own, exactly like `period_lines`: reachable only through
 * the Goal it belongs to, and gone when the Goal is.
 *
 * `funding()` RETURNS EVERY LINK FOR EVERY GOAL, RATHER THAN A JOIN, for the
 * reason `periods.lines()` gives: the caller (`readGoals` in
 * `src/db/queries.ts`) already holds every Goal and folds the lines onto them
 * in memory, so this is one query rather than one per Goal. Goals and their
 * funding links are both bounded by how many the reader has created — nobody
 * has thousands of them — which is what makes a whole-table read the right
 * shape rather than something paginated in SQL: AGENTS.md's pagination rule
 * turns on GROWTH, and this table grows with human effort, not with imported
 * history.
 *
 * `refuseFunding` IN `src/lib/goals/records.ts` READS `funding()` TOO, to find
 * an account already spoken for by another Goal. That is a validation read,
 * not a report over a join, so it stays on this aggregate rather than moving to
 * `./reporting.ts` — the same line `./budgets.ts` draws by having no read at
 * all, and `./property.ts` draws by keeping its own six-table fold off the
 * reporting port because none of those tables grows with the transaction
 * history either.
 *
 * `NOTE` IS ON THE STORED ROW AND DELIBERATELY NOT ON `NewGoal`. The port is a
 * plain CRUD surface and a caller may set it — `carryAt` on `./property.ts` is
 * the same kind of column a repository exposes even though one particular
 * caller chooses not to use it. `src/lib/goals/records.ts` § GoalDraft is where
 * "the form cannot send a note, so a patch must never clear one" is decided,
 * and it is decided there rather than here because it is policy about ONE
 * caller's draft shape, not a fact about the table.
 *
 * Row shape declared by hand rather than inferred, for the reason
 * `./accounts.ts` gives; `row-shapes.test.ts` does not pin this one, the same
 * way it does not pin `./periods.ts` or `./meta.ts` — a single aggregate this
 * small earns the assertion only when a second caller needs the guarantee.
 */

/** A Goal, as stored. Progress is never one of these columns — see above. */
export type StoredGoal = {
  id: string;
  userId: string;
  name: string;
  /** Always in the reader's reporting currency. */
  target: number;
  /** `YYYY-MM-DD`, or null for an open-ended Goal. */
  targetDate: string | null;
  note: string | null;
  /** What the Goal is for (`"emergency"`), or null. Set only by accepting a suggestion. */
  purpose: string | null;
};

/** What a caller supplies to create or fully rewrite a Goal's own fields. */
export type NewGoal = {
  name: string;
  target: number;
  targetDate?: string | null;
  note?: string | null;
  purpose?: string | null;
};

/** A patch to an existing Goal. `src/lib/goals/records.ts` never sends `note`. */
export type GoalPatch = Partial<NewGoal>;

/** One account funding one Goal. An account funds at most one — see the schema. */
export type GoalFundingLink = {
  goalId: string;
  accountId: string;
};

/** The Goal aggregate: its own row, and the links that make up its progress. */
export interface GoalWrites {
  create(goal: NewGoal): Promise<StoredGoal>;

  /**
   * Record a Goal under an id the CALLER chose, replacing one already there.
   *
   * THE ONLY CALLER IS `scripts/seed.ts`, AND IT IS THE REASON THIS IS NOT
   * `create`. The seed carries over a JSON file that predates the database, and
   * its goals have stable ids in that file — so a `create` that minted its own
   * would add the whole set again on every run, which is precisely the
   * "idempotent: running it twice is a no-op rather than a duplication" contract
   * that script opens by stating. `../pensions.ts` § upsert is the same shape one
   * table over, for the same legacy file, and the two arrived together in khipu-private#149.
   *
   * NOT A GENERAL CRUD SURFACE. Everything in the app creates a Goal through
   * `create` and edits it through `update`; those are the paths a reader takes,
   * and this is a carry-over that runs once per machine.
   */
  upsert(goal: NewGoal & { id: string }): Promise<StoredGoal>;

  /**
   * This scope's Goal, or `undefined`.
   *
   * THE OWNERSHIP IS THE POINT, exactly as `./transactions.ts` § find argues:
   * `src/lib/goals/records.ts` reads this before an edit or a delete, and
   * another reader's Goal must be indistinguishable from one that does not
   * exist.
   */
  find(id: string): Promise<StoredGoal | undefined>;

  update(id: string, patch: GoalPatch): Promise<StoredGoal>;

  /** Removes the Goal. Its funding links go with it, by cascade. */
  remove(id: string): Promise<void>;

  /** Every Goal this scope owns. Bare rows — no funding attached. */
  list(): Promise<StoredGoal[]>;

  /**
   * Replace a Goal's funding links wholesale, in one transaction.
   *
   * THE WHOLE SET AND NOT A DIFF, because the caller already validated the
   * whole set against `funding()` — an account taken by another Goal, a kind
   * that cannot fund one — and re-deriving an add/remove list here would be a
   * second place that decision could disagree with the one already made.
   * `src/lib/goals/records.ts` § relink is the only caller.
   */
  setFunding(goalId: string, accountIds: string[]): Promise<void>;

  /**
   * Every funding link this scope has, across every Goal.
   *
   * ALL OF THEM IN ONE READ — see the header for why, and `./periods.ts` §
   * lines for the precedent this copies.
   */
  funding(): Promise<GoalFundingLink[]>;
}
