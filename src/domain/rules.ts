/**
 * Categorisation rules, as the domain sees them.
 *
 * THE MATCHING IS NOT HERE AND CANNOT BE. `src/lib/rules.ts` owns `matches()`:
 * a pattern is either a substring or a `/regex/flags`, and it is compiled with
 * JavaScript's own engine. SQLite's `LIKE` and Postgres's `~` are two different
 * regular-expression dialects and neither is JavaScript's, so pushing the match
 * into SQL would mean the same ruleset filed different transactions on the two
 * adapters — which is the one failure a port exists to prevent. So the rows come
 * out, the matcher runs in TypeScript, and the decisions go back in.
 *
 * WHICH MAKES `applyCategories` ON `./transactions.ts` THE OTHER HALF OF THIS
 * FILE. A sweep reads every rule and every transaction, decides in memory, and
 * writes back only what moved. `./store.ts` § transaction is what makes the
 * write-back one unit: a half-applied sweep leaves rows filed by a rule that no
 * longer covers them, which is a state nobody can explain from the screen.
 *
 * `matchField` IS `string` AND NOT A UNION, for the reason `./equity.ts` gives
 * about `kind`: the column is text on both adapters, the three spellings that
 * mean something live in `src/lib/rules.ts` § haystacks, and a second copy of
 * that list in the layer that imports nothing is how two copies drift. The
 * matcher's default is deliberately permissive — anything that is not
 * "description only" or "counterparty only" means "look at both, prefer to
 * match rather than miss" — so an unrecognised value is not a crash there and
 * must not become one here.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/** A pattern the reader approved, and what it does when it matches. */
export type StoredRule = {
  id: number;
  userId: string;
  pattern: string;
  /** `description` | `description only` | `counterparty only`. See the header. */
  matchField: string;
  /** Null when the rule marks an internal transfer instead of filing money. */
  categoryId: string | null;
  marksInternal: boolean;
  /** Narrows the rule to one account. Null for every account. */
  accountId: string | null;
  /** Low number wins, and the first match stops the search. */
  priority: number;
  note: string | null;
  /** Who wrote the Rule. Text in the database; the adapters narrow it to this union. */
  author: RuleAuthor;
  /** A model's Rule is false until the reader acts on it; a reader's is true. */
  confirmed: boolean;
};

/** The two hands a Rule can come from (ADR-0031). */
export type RuleAuthor = "reader" | "model";

/** What a caller supplies to record one. */
export type NewRule = {
  pattern: string;
  matchField?: string;
  categoryId?: string | null;
  marksInternal?: boolean;
  accountId?: string | null;
  priority?: number;
  note?: string | null;
  author?: RuleAuthor;
  confirmed?: boolean;
};

export type RulePatch = Partial<NewRule>;

/** The write side for rules. Async everywhere; see `./accounts.ts`. */
export interface RuleWrites {
  /**
   * Every rule this scope owns, in insertion order.
   *
   * NOT IN PRIORITY ORDER, THOUGH PRIORITY IS WHAT DECIDES A MATCH.
   * `applyRules` sorts by priority itself, and it has to: the sweep reads the
   * list once and applies it to twelve thousand rows, so the sort belongs to the
   * matcher rather than to a query whose order every caller would then depend on
   * without saying so. Insertion order is what `id` gives on both adapters, and
   * naming it here is what stops a reader reading an `ORDER BY priority` into a
   * method that does not promise one.
   */
  list(): Promise<StoredRule[]>;

  find(id: number): Promise<StoredRule | undefined>;

  create(rule: NewRule): Promise<StoredRule>;

  /**
   * Change one this scope owns, and return it as stored.
   *
   * Rejects on an absent or foreign row, for the reason `requireOwned` in
   * `src/lib/scope.ts` gives: a silent no-op on somebody else's row looks
   * exactly like an edit that did not stick.
   */
  update(id: number, changes: RulePatch): Promise<StoredRule>;

  remove(id: number): Promise<void>;

  /**
   * Point every rule filing into one of these categories at another one.
   *
   * PART OF A MERGE, AND THE REASON THE MERGE TOUCHES THIS TABLE AT ALL.
   * Moving the transactions alone would leave the rules pointing at a category
   * that no longer exists, so the next import would quietly stop categorising
   * the very merchants the reader had already taught the app about. `intoId` is
   * null when the merge has no destination, which is what `ON DELETE SET NULL`
   * would have done anyway — done here so the whole merge is one statement set
   * rather than three plus a cascade nobody can see.
   */
  recategorise(fromIds: string[], intoId: string | null): Promise<void>;
}

/**
 * `StoredRule` under the name khipu-private#146's importer calls it.
 *
 * THE TWO BATCHES DECLARED THIS TABLE INDEPENDENTLY and the rows were not the
 * same: khipu-private#146 needed `create` and `list` for the importer and declared five
 * columns; khipu-private#145 needed the editing writes and declared six, including
 * `marksInternal`. The six-column row is kept, so the narrower declaration is
 * an alias rather than a second type. One interface, one row, and `RuleWrites`
 * is a superset of what the importer asked for.
 */
export type Rule = StoredRule;
