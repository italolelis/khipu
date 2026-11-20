/**
 * Categories, as the domain sees them.
 *
 * THE WRITE SIDE ONLY, AND THE READ SIDE IS NOT AN OVERSIGHT. The rollup wants
 * every category flattened to four columns so `findByName` can place a
 * hand-typed name in the tree, and that read is `Reporting.categoryNodes()`
 * rather than a method here — it is a report's input, it is shaped for one
 * caller, and it is the shape a Go rewrite hands to `sqlc`. The settings table
 * wants something else entirely: three correlated counts per category to weigh
 * its history. Neither is "list the aggregate", so neither is here.
 *
 * WHAT IS HERE IS WHAT A CALLER THAT OWNS A CATEGORY DOES TO IT, and for khipu-private#143
 * that is create and reparent — the two operations the reconstructed-month
 * tests drive, because where a line sits in the tree is precisely what those
 * tests are about. `src/lib/categories.ts` keeps the rules that sit ABOVE this:
 * slug uniqueness, bucket agreement between a parent and its children, and what
 * happens to a category's transactions when it is merged away. khipu-private#145 is the
 * batch that moves those, and it will add methods here rather than change these.
 *
 * `slug` IS SUPPLIED AND NOT DERIVED, deliberately. Deriving it from the name
 * would put the slugging rule inside the adapter — twice, once per dialect —
 * where `src/lib/categories.ts` already owns it and already has to reason about
 * a clash. A repository that renames its caller's input is a repository the
 * caller cannot predict.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why this layer describes the domain rather than Drizzle.
 */

/** A heading money is filed under. A tree, one level deep since khipu-private#71. */
export type Category = {
  id: string;
  userId: string;
  /**
   * The match key, and what uniqueness is enforced on.
   *
   * Unique per `(user, parent)` for a child and per user for a root — two
   * partial indexes rather than one constraint, because `parent_id` is null for
   * a root and NULL is not equal to itself in a unique index.
   */
  slug: string;
  name: string;
  /** `fixed`, `invest` or `variable`. The savings rate is computed from it. */
  bucket: string;
  /** Null for a top-level category. `ON DELETE SET NULL`, so a child outlives its parent. */
  parentId: string | null;
  sortOrder: number;
};

/** What a caller supplies to create one. */
export type NewCategory = {
  name: string;
  slug: string;
  bucket: string;
  parentId?: string | null;
  sortOrder?: number;
};

/** The write side for categories. Async everywhere; see `./accounts.ts`. */
export interface CategoryWrites {
  /** Create one, and return it as stored — including the id it was given. */
  create(category: NewCategory): Promise<Category>;

  /**
   * Change a category this scope owns, and return it as stored.
   *
   * Rejects rather than resolving `undefined` when the row is absent or belongs
   * to somebody else, for the reason `requireOwned` in `src/lib/scope.ts`
   * gives: a silent no-op on another user's row looks to the reader exactly
   * like an edit that did not stick.
   */
  update(id: string, changes: Partial<NewCategory>): Promise<Category>;

  /** One category this scope owns, or `undefined`. */
  find(id: string): Promise<Category | undefined>;

  /* --- khipu-private#145 ---------------------------------------------------------------
     THE FOUR BULK WRITES A DELETE, A MERGE AND A REORDER ARE MADE OF.

     THEY TAKE AN ARRAY BECAUSE THE OPERATION DOES, NOT AS A CONVENIENCE OVER
     `update`. A merge re-parents every child of everything going away in one
     write and cascades the destination's bucket onto them in the same one,
     because the child's row carries a COPY of its parent's bucket and the
     rollup reads the copy — `src/lib/category-tree.ts` argues that at length.
     Two statements, or one per child, is a window in which one area of spending
     is split across two buckets with nothing on screen saying so. `update` in
     a loop would also throw on the first id that had moved in between, leaving
     the earlier ones written.

     AND THEY DELIBERATELY DO NOT THROW ON A MISSING ROW, which is the opposite
     call from `update` above. `update` is a reader editing one category they
     are looking at, where a silent no-op is indistinguishable from an edit that
     did not stick. These are set operations derived from a preview that was
     computed a moment ago: an id that has since gone is a row that has already
     reached the state the caller wanted, and refusing the whole merge over it
     would refuse the operation the reader asked for. The WHERE clause is still
     user-scoped, so somebody else's row is never touched — it is simply not
     found, which is `src/lib/scope.ts` § requireOwned's answer for a read.
  ----------------------------------------------------------------------- */

  /**
   * Give these categories a bucket. Their own children are NOT followed.
   *
   * THE CALLER SUPPLIES THE WHOLE SET, INCLUDING THE CHILDREN, because which
   * rows follow a bucket change is a tree question and the tree lives in
   * `src/lib/category-tree.ts`. A repository that walked the tree itself would
   * be a second implementation of `childrenOf`, in SQL, twice.
   */
  setBucket(ids: string[], bucket: string): Promise<void>;

  /**
   * Move these categories under one parent, and give them its bucket.
   *
   * ONE WRITE FOR BOTH, and that is the point rather than a saving. See the
   * block above: a re-parent that lands without the bucket leaves a
   * subcategory counting as something its parent does not.
   */
  reparent(ids: string[], parentId: string | null, bucket: string): Promise<void>;

  /**
   * Remove these categories.
   *
   * WHAT GOES WITH THEM IS THE SCHEMA'S DECISION AND IT IS NOT UNIFORM.
   * `budgets.category_id` cascades, so a budget goes; `rules.category_id` is
   * `ON DELETE SET NULL`, because a rule with no category is recoverable and a
   * deleted rule is not; `categories.parent_id` is `SET NULL` too, so a child
   * is PROMOTED rather than taken along. `src/db/schema.ts` argues each. The
   * caller is expected to have moved anything it did not want promoted before
   * calling this — `mergeCategories` re-parents the children first for exactly
   * that reason.
   */
  remove(ids: string[]): Promise<void>;

  /**
   * Write a new display order, first id first.
   *
   * IDS NOT LISTED KEEP THEIR PLACE, AND AN ID THAT DOES NOT EXIST IS IGNORED.
   * The order arrives from a drag on a list the browser rendered, so it can name
   * a category deleted in another tab; refusing the whole reorder over one would
   * lose an arrangement the reader just made. Positions are one-based, matching
   * what `create` does with `sort_order` and what `Reporting.categoryRows()`
   * orders by.
   */
  reorder(orderedIds: string[]): Promise<void>;
}
