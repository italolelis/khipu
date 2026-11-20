/**
 * One-off amounts: a windfall or a one-time cost, typed in once. khipu-private#147.
 *
 * READ-MOSTLY ON THIS PORT, AND THE ONE WRITE IS A WHOLE-TABLE REPLACE. khipu-private#149.
 * `src/db/queries.ts` reads the whole list into `FinanceData`; nothing else in
 * the app writes one through a `Scope` — `scripts/seed.ts` is the only writer,
 * reading a legacy JSON export that names the WHOLE list every run and carries
 * no id of its own to upsert against, so `replace` below is the one write this
 * table needs rather than a `create`/`update` pair nothing else would call.
 * `./budgets.ts` argues the same principle from its own missing `list()`: an
 * unused method is a claim that something uses it.
 *
 * `list()` TAKES NO WINDOW, on the same grounds `./property.ts`'s aggregates
 * do: a one-off is bounded by how many windfalls a reader has typed in, not by
 * imported history, so AGENTS.md's "a paginated table is paginated by growth"
 * does not apply to this table.
 */

/** One recorded windfall or one-time cost, as stored. */
export type StoredOneOff = {
  id: number;
  userId: string;
  /** The month it is folded into, or null for one dated but not rolled up. */
  periodId: string | null;
  label: string;
  amount: number;
  /** `YYYY-MM-DD`, or null when only the period matters. */
  date: string | null;
  note: string | null;
};

/** What a caller supplies to record one, replacing the whole list. */
export type NewOneOff = {
  periodId?: string | null;
  label: string;
  amount: number;
  date?: string | null;
  note?: string | null;
};

/** One-offs, read and wholesale-replaced for the scope the port was built for. */
export interface OneOffStore {
  /** Every one-off this scope has recorded. */
  list(): Promise<StoredOneOff[]>;

  /**
   * Replace every one-off this scope holds with these, in one transaction. khipu-private#149.
   *
   * DELETE-ALL-THEN-INSERT, NOT AN UPSERT, because the legacy export this feeds
   * carries no id of its own — a windfall has nothing to match a stored row
   * against except its position in the file — and names the whole list on every
   * run. A row dropped from the file must disappear, which only a full replace
   * expresses; an upsert keyed on nothing would only ever add.
   *
   * ONE TRANSACTION, so a re-seed that fails partway never leaves this scope
   * with neither the old list nor the new one — the same argument `./holdings.ts`
   * makes for why its own replace is a single unit rather than a delete and a
   * loop of inserts.
   */
  replace(rows: NewOneOff[]): Promise<void>;
}
