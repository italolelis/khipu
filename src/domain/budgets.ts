/**
 * Budgets: three writes and no read, which is the shape the callers need.
 *
 * NO `list()`, AND THAT IS NOT AN OVERSIGHT. Two surfaces read budgets and
 * neither wants this table on its own. The settings table wants a budget
 * alongside each category's transaction and rule counts, which is
 * `Reporting.categoryRows()`; the reconstructed-month rollup wants a budget with
 * its category's display name, which is `Reporting.budgetLines()`. Both are
 * joins with a category, so "list the budgets" would be a third read nobody
 * calls — and `./accounts.ts`'s rule applies: an unused method is a claim that
 * something uses it.
 *
 * THERE IS NO ROW TYPE EITHER, FOR THE SAME REASON. Nothing above the port ever
 * holds a `budgets` row: a budget is a number on a category, and both readings
 * above return it as one. Declaring `StoredBudget` here would be declaring a
 * shape to satisfy `row-shapes.test.ts` about and nothing else.
 *
 * `set` IS AN UPSERT AND `clear` IS A DELETE, RATHER THAN ONE
 * `set(id, number | null)`. `src/lib/categories.ts` § setBudget decides which:
 * a figure that is null, not finite or not above zero means the reader has taken
 * the budget off file, and zero-or-nothing is a policy question about what a
 * budget of nothing would mean. Policy belongs above the port — `./meta.ts`
 * makes the same call about a patch that arrives with nothing in it — so the
 * port takes the decision rather than making it.
 *
 * BOTH WRITES REFUSE A CATEGORY THIS SCOPE DOES NOT OWN, and the foreign key is
 * NOT that check. `budgets.category_id` references `categories.id` and says
 * nothing about whose category it is, so a scope naming another reader's
 * category got a successful insert — a `budgets` row carrying THIS user's id
 * against THAT user's category. Found while mutating the isolation assertions
 * for khipu-private#145: nothing read the row afterwards, because both budget reads join on
 * `b.user_id = c.user_id`, so it was an orphan nobody would ever see — which is
 * exactly what made it worth refusing rather than leaving. It is the same shape
 * as `requireOwnedAccount` in the adapters, which the epic added after a scope
 * could write a transaction into another user's account.
 */

/** The write side for budgets. Async everywhere; see `./accounts.ts`. */
export interface BudgetWrites {
  /**
   * Set the monthly figure for a category, replacing whatever was there.
   *
   * KEYED ON `(user_id, category_id)`, WHICH IS THE UNIQUE INDEX. A budget is
   * per category and never per name, so a renamed category keeps its budget —
   * `./reporting.ts` § BudgetLine says the same thing from the read side.
   */
  set(categoryId: string, monthly: number): Promise<void>;

  /* REJECTS ON A CATEGORY THIS SCOPE DOES NOT OWN, as does `setIfAbsent`.
     Indistinguishable from one that does not exist, which is
     `src/lib/scope.ts` § requireOwned's rule and the reason the message names
     neither. */

  /**
   * Set it only if this category has none.
   *
   * THE MERGE PATH, AND THE ONE PLACE THE DIFFERENCE MATTERS. A merge carries
   * the largest of the disappearing budgets across when the destination has
   * none, because losing a figure the reader typed is worse than inheriting an
   * approximate one — and it must NOT overwrite a figure the destination
   * already has, which is a figure the reader typed too. `src/lib/categories.ts`
   * reads the destination before the merge and decides; this is the write that
   * cannot get it wrong even if that read went stale in between.
   */
  setIfAbsent(categoryId: string, monthly: number): Promise<void>;

  /**
   * Take the budget off file. Resolves whether or not there was one.
   *
   * A delete is the one operation whose absent-row case is genuinely not an
   * error, exactly as `./accounts.ts` § remove says.
   */
  clear(categoryId: string): Promise<void>;
}
