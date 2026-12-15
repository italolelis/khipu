import { invalidate, memo } from "@/lib/cache";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import type { Scope } from "@/lib/scope";
import { getBaseCurrency, getProfile } from "@/lib/profile";
import type { CategoryRecord } from "@/domain/store";
import {
  canReparent, childrenOf, descendantIds, parentIn, pathLabel, slugOf, canTakeChildren } from "@/lib/category-tree";
import {
  isCapped, isSubLimit, isUnbudgeted, TYPICAL_MIN_MONTHS, unbudgetedTypical as unbudgetedTypicalOf, unplannedMonthly,
} from "@/lib/budget-limits";
import { monthCloseCutoff } from "@/lib/baseline";
import { spendingReach } from "@/db/rollup";
import { sourceSyncsFor } from "@/lib/baseline-read";

/** A credit below this is a refund, not earnings. Mirrors the rollup. */
const INCOME_FLOOR = 500;

/* ---------------------------------------------------------------------------
   EVERY SUM BELOW IS CONVERTED AT EACH ROW'S OWN DATE, for the reason
   `money/currency.ts` sets out at length: these queries summed raw amounts, so a
   Brazilian account's spending joined a euro statistic six times too large. What
   is computed here sets budget proposals and the typical-income figure, so the
   error propagated into targets rather than only into a chart.

   THE CONVERSION IS NOW IN THE `.sql` FILES AND NOT BUILT HERE (khipu-private#145), and the
   difference is not where the text lives. `toBaseSql` produced an expression
   that this file interpolated into a SELECT list and then AGAIN into a HAVING
   clause — twice in one query and three times in another — because SQLite
   resolves a bare column in `HAVING` to the source column rather than the SELECT
   alias, so there was no name to refer back to. `category-spend.sql` and
   `income-months.sql` project the conversion once in a CTE and aggregate by
   NAME, which removes the trap rather than working around it and is the shape
   `monthly-spend.sql` established in khipu-private#143.

   WHAT SURVIVES IS THE BASE CURRENCY AS A BOUND PARAMETER, which is the durable
   half of the same decision: a `.sql` file cannot be generated per call and stay
   a file `sqlc` can be pointed at, so the caller supplies the code.
   `getBaseCurrency` is how it gets one, and the `?? "EUR"` fallback is spelled
   here exactly as it was — `src/domain/meta.ts` carries the argument for why
   there is now only one read of `meta.currency` behind it.
--------------------------------------------------------------------------- */
const base = async (scope: Scope) => await getBaseCurrency(scope) || "EUR";

/* ---------------------------------------------------------------------------
   Categories: create, rename, re-bucket, reorder, merge, delete.

   A category is not a label. It is the join between three things that outlive
   it — thousands of categorised transactions, a ruleset the user approved one
   decision at a time, and a budget. Every destructive operation here therefore
   comes in two halves: `categoryImpact` says what WOULD change, and the
   operation does it. The UI must show the first before offering the second.

   THE FAILURE THIS IS BUILT AROUND is the quiet one. Deleting a category used
   to cascade into `rules`, so a category with twelve rules behind it took all
   twelve with it — patterns the user had approved individually, gone without a
   prompt and with nothing to restore from. Meanwhile the transactions
   themselves survived, uncategorised, so the cashflow simply got a larger
   "Uncategorised" bar and no explanation. Nothing errored. The schema now uses
   `set null` for rules, and delete asks where everything should go.

   REASSIGNMENT IS THE DEFAULT, NOT AN EXTRA. "Delete" almost always means
   "I have a better name for this" or "this belongs with that one" — which is a
   merge. Offering deletion without a destination invites the answer that loses
   the most information.
--------------------------------------------------------------------------- */

/**
 * The port's row under this file's name, since khipu-private#145.
 *
 * `CategoryRecord` in `src/domain/reporting.ts` declares the nine columns and
 * argues each: why `transactions` counts through the allocations view rather
 * than the transactions table, why `budget` is null rather than zero for a
 * category with no cap, and why it is called `budget` and not `monthly`. There
 * is no mapping layer between it and this — which is why this is an alias and
 * not a second declaration to keep in step with two schemas and a port.
 *
 * THE NAME STAYS BECAUSE FIFTEEN CALLERS USE IT, including two client
 * components. `CategoryRow` is what the settings table, the budget view and the
 * merge preview all speak; re-pointing them at the domain layer would make every
 * `components/` file that draws a category import `@/domain`, which is a layer
 * `ui/` may not know about.
 */
export type CategoryRow = CategoryRecord;

/**
 * A Subcategory of something being removed, and where it ends up.
 *
 * `bucket` → `toBucket` is the same event `BucketMove` reports for a re-parent,
 * restated here rather than referenced. A reader looking at a merge preview
 * should not have to hold two shapes in their head to find out that a group of
 * spending is about to change what it counts as.
 */
export type ChildMove = {
  id: string;
  name: string;
  /** History filed on the child itself. It stays the child's either way. */
  transactions: number;
  bucket: string;
  /** Equal to `bucket` unless the child is re-parented into another Bucket. */
  toBucket: string;
};

export type CategoryImpact = {
  /** Categories being removed or absorbed. */
  from: Array<{ id: string; name: string }>;
  /** Where everything lands. Null means uncategorised. */
  into: { id: string; name: string } | null;
  transactions: number;
  rules: number;
  /**
   * Subcategories of what is going away. They are NEVER removed with it — a
   * delete promotes them and a merge re-parents them — so this is the list of
   * Categories that survive an operation the reader was about to read as
   * "remove one thing". Empty for the Category that has no children, which is
   * nearly all of them.
   */
  children: ChildMove[];
  /**
   * Where those children land. Null means top level, for one of two reasons:
   * this is a delete, or the destination is itself a Subcategory and one level
   * is the limit.
   */
  childrenInto: { id: string; name: string } | null;
  /** How much history the children carry with them. Not part of `transactions`. */
  childTransactions: number;
  /** Budgets that will be dropped, because their category is going away. */
  budgetsRemoved: Array<{ name: string; monthly: number }>;
  /** True when the destination already has a budget and the source's is lost. */
  budgetConflict: boolean;
  /**
   * The operation cannot proceed at all.
   *
   * A FIELD, BECAUSE IT WAS TWICE A SUBSTRING. The server threw on
   * `warnings.some(w => w.includes("cannot be merged into itself"))` and the
   * confirm button disabled itself on `w.includes("cannot be merged")` — two
   * readings of one human sentence, in two files, neither of which would
   * survive rewording it and only one of which would notice. `warnings` is copy
   * for the reader; this is the answer for the code.
   */
  blocked: boolean;
  warnings: string[];
};

/* The one definition, shared with whatever matches on it. See `slugOf`. */
const slugify = slugOf;

/**
 * Every category with the weight of history behind it.
 *
 * THE QUERY MOVED TO `category-rows.sql`, ONE FILE PER DIALECT, and the three
 * correlated subqueries and the ordering are argued there. What is worth knowing
 * here is that the ordering gained a third key: `sort_order, name` became
 * `sort_order, name, id`, because two rows sharing a name and a position came
 * back in whatever sequence each server produced — invisible on one adapter and
 * the one thing a parity suite comparing row for row cannot tolerate.
 */
export function listCategories(scope: Scope): Promise<CategoryRow[]> {
  return scope.store.reports.categoryRows();
}

/**
 * Can the destination hold children once the merge has actually run?
 *
 * NOT `canTakeChildren`, AND THE DIFFERENCE IS THE WHOLE POINT. The tree module
 * is pure and answers about the rows as they are; this is a question about the
 * rows as they will be. A reader merging a parent INTO ONE OF ITS OWN CHILDREN
 * — "this whole group is really just Coffee" — is asking about a destination
 * that is a Subcategory right now and will be top level a moment later, because
 * the FK promotes it when its parent goes. Asking the tree would say no and
 * scatter the remaining siblings to the top level for no reason.
 *
 * It lives here rather than in `category-tree.ts` because "once these ids are
 * deleted" is not a fact about a tree, and the tree module is shared.
 */
const willTakeChildren = (into: CategoryRow, goingAway: Set<string>): boolean =>
  into.parentId === null || goingAway.has(into.parentId);

/**
 * What would happen. Call this before every delete or merge, and show it.
 *
 * `into = null` means the transactions become uncategorised — which is a
 * legitimate answer, but it must be chosen rather than defaulted into.
 *
 * THE CHILDREN ARE COUNTED SEPARATELY, NOT FOLDED INTO `transactions`, and the
 * distinction is the honest one. A parent's own history RE-POINTS at the
 * destination; its children's history does not move category at all — the
 * children do, and it goes with them. Adding the two together would make the
 * delete preview say "12 transactions become uncategorised" when four do, and
 * over-claiming on the destructive warning is the one direction this screen
 * must not err in. Saying both figures is what the ticket asks for: a reader
 * merging "Food & drinks" gets its children's history counted, and told what
 * kind of counting it is.
 */
export async function categoryImpact(
  scope: Scope, fromIds: string[], intoId: string | null,
): Promise<CategoryImpact> {
  const all = await listCategories(scope);
  const byId = new Map(all.map((c) => [c.id, c]));
  const from = fromIds.map((id) => byId.get(id)).filter((c): c is CategoryRow => !!c);
  const into = intoId ? byId.get(intoId) ?? null : null;

  const warnings: string[] = [];
  let blocked = Boolean(intoId && fromIds.includes(intoId));
  if (blocked) warnings.push("A category cannot be merged into itself.");
  if (fromIds.length && !from.length) warnings.push("Those categories no longer exist.");

  /* Everything filed under what is going away, minus anything that is going
     away itself: naming a parent AND one of its children means both were
     chosen, and a row about to be deleted is not a row that survives. The
     destination is excluded for the same reason in reverse — it cannot become
     its own parent. */
  const goingAway = new Set(from.map((c) => c.id));
  const kids = from
    .flatMap((c) => childrenOf(all, c.id) as CategoryRow[])
    .filter((k) => !goingAway.has(k.id) && k.id !== intoId);

  const childrenInto = into && kids.length && willTakeChildren(into, goingAway)
    ? { id: into.id, name: into.name }
    : null;

  /* Re-parented, they take the destination's Bucket, because the copy on the
     child's own row is what the rollup reads. Promoted, they keep what they
     have — there is no longer a parent to inherit from, and reverting to
     whatever they were created with would restore a value the reader has not
     seen since. `reparentImpact` makes the same call for the same reason. */
  const children: ChildMove[] = kids.map((k) => ({
    id: k.id, name: k.name, transactions: k.transactions,
    bucket: k.bucket, toBucket: childrenInto ? into!.bucket : k.bucket,
  }));

  /* WHERE EACH CHILD LANDS, AND WHETHER THAT NAME IS FREE THERE.
     khipu-private#87 made a name unique among siblings rather than across the tree, which
     created a collision this path had never been able to meet: two parents may
     each hold a `Coffee` now, so merging one into the other re-parents a
     `Coffee` onto a parent that already has one — and promoting a child out of
     a deleted parent lands it beside whatever is already at top level.

     Both reached SQLite as `UNIQUE constraint failed`, a raw constraint string
     shown to a reader after a preview that had said the operation was fine.
     Nothing was lost, because the transaction rolls back; the operation was
     simply impossible on exactly the shape the ticket set out to allow, and on
     the delete path that is khipu-private#73's promise about children breaking rather than
     bending. The preview is where it has to be caught, because the preview is
     what decides whether the button is offered. */
  const landing = childrenInto ? childrenInto.id : null;
  const staying = all.filter((c) => !goingAway.has(c.id) && !kids.some((k) => k.id === c.id));
  const taken = kids
    .map((k) => ({ k, clash: nameTaken(staying, k.name, landing) }))
    .filter((x): x is { k: CategoryRow; clash: CategoryRow } => Boolean(x.clash));

  if (taken.length) {
    blocked = true;
    for (const { k } of taken) {
      warnings.push(
        childrenInto
          ? `${childrenInto.name} already has a subcategory called ${k.name}, so ${k.name} ` +
            `cannot move there. Rename one of them first.`
          : `${k.name} would be promoted to top level, where a category of that name ` +
            `already exists. Rename one of them first.`,
      );
    }
  }

  /* The children's buckets are in the sentence too. They are a copy of their
     parent's, so this normally adds nothing — but a warning that lists only the
     rows it happened to be handed is one that goes quiet the day the copy has
     drifted, which is exactly when it is needed. */
  const buckets = new Set([...from, ...(childrenInto ? kids : [])].map((c) => c.bucket));
  if (into && [...buckets].some((b) => b !== into.bucket)) {
    warnings.push(
      `Moving between buckets: ${[...buckets].join(", ")} → ${into.bucket}. ` +
      `Past months will re-bucket, so the fixed / variable split changes for history too.`,
    );
  }

  const budgetsRemoved = from
    .filter((c) => c.budget != null)
    .map((c) => ({ name: c.name, monthly: c.budget! }));

  return {
    from: from.map((c) => ({ id: c.id, name: c.name })),
    into: into ? { id: into.id, name: into.name } : null,
    transactions: from.reduce((n, c) => n + c.transactions, 0),
    rules: from.reduce((n, c) => n + c.rules, 0),
    children,
    childrenInto,
    childTransactions: children.reduce((n, c) => n + c.transactions, 0),
    budgetsRemoved,
    budgetConflict: Boolean(into && into.budget != null && budgetsRemoved.length > 0),
    blocked,
    warnings,
  };
}

/**
 * Find a Category by name, or make a top-level one. Never edits what it finds.
 *
 * THE UPSERT THIS REPLACES WAS THE HOLE IN THE STORED-BUCKET DESIGN. Three
 * places conflicted on (user, slug) and set `bucket` in the update branch, so
 * naming an existing Category rewrote its bucket — and if that Category was a
 * PARENT, its children kept the old one, which is the exact drift the copy
 * exists to avoid. Nothing on screen said the fixed / variable split had just
 * moved for history.
 *
 * The model's accept flow was the worst of the three, because the bucket it
 * wrote was one the MODEL chose. AGENTS.md § Non-negotiables: the model is
 * never asked for a Bucket.
 *
 * So create-or-find does exactly that. A caller wanting to CHANGE a Category
 * has `updateCategory` and `setParent`, both of which keep the copy in step and
 * both of which show the figures first.
 */
export async function upsertCategoryByName(
  scope: Scope, name: string, bucket: string,
): Promise<{ id: string; created: boolean }> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A category needs a name.");

  /* ONE MATCH IS AN ANSWER; TWO IS A CONFLICT, NOT A COIN TOSS.
     A name is unique among siblings now, so `Coffee` can be both `Food & drinks
     › Coffee` and `Office › Coffee`. This backs the rule dialog and the model's
     accept path, and either would otherwise attach its rule to whichever
     happened to sort first — a decision nobody made, invisible afterwards.
     AGENTS.md § The discipline that matters most: if two sources disagree,
     surface the conflict rather than resolving it silently. */
  const slug = slugify(trimmed);
  const found = await scope.store.reports.categoriesWithSlug(slug);

  if (found.length > 1) {
    /* THE WHOLE LIST IS LOADED ONLY TO BUILD THE SENTENCE, which is the right
       place to pay for it: it happens once, and what it buys is an error naming
       both paths rather than "that name is ambiguous". */
    const all = await listCategories(scope);
    throw new Error(
      `${trimmed} names ${found.length} categories — ` +
      `${found.map((f) => pathLabel(all, f.id)).join(", ")}. ` +
      `Rename one, or point this at the one you mean.`,
    );
  }
  if (found.length === 1) return { id: found[0]!.id, created: false };

  /* THE SORT ORDER IS READ AND NOT DERIVED FROM A LIST, because this path
     deliberately does not have one: it is an index lookup on `(user_id, slug)`
     and nothing more, on the rule-dialog and model-accept paths.
     `src/domain/reporting.ts` § nextCategorySortOrder argues it, including why
     two concurrent creates landing at one position is a tie and not a lost row. */
  const made = await scope.store.categories.create({
    slug, name: trimmed, bucket,
    parentId: null, sortOrder: await scope.store.reports.nextCategorySortOrder(),
  });

  invalidate();
  return { id: made.id, created: true };
}

/**
 * The sibling already using this name, if there is one.
 *
 * SIBLINGS, NOT THE WHOLE TREE. `Coffee` under `Food & drinks` and `Coffee`
 * under `Office` are different Categories and both are reasonable; two
 * `Coffee`s under one parent are the same Category typed twice. The database
 * says the same thing in two partial indexes — see `schema.ts` — and this is
 * the half that says it in a sentence rather than as a constraint error.
 *
 * `except` is the row being edited, so renaming a Category to what it already
 * is does not collide with itself.
 */
function nameTaken(
  all: CategoryRow[], name: string, parentId: string | null, except?: string,
): CategoryRow | undefined {
  const slug = slugify(name);
  return all.find((c) => c.slug === slug && c.parentId === parentId && c.id !== except);
}

/** Where a clash is, in words a reader can act on. */
const takenMessage = (clash: CategoryRow, parent: CategoryRow | null) =>
  parent
    ? `${parent.name} already has a subcategory called ${clash.name}.`
    : `${clash.name} already exists at the top level.`;

/**
 * `parentId` MAKES THIS A SUBCATEGORY, and the bucket argument then loses.
 *
 * Not a validation error: the add form disables its bucket control once a
 * parent is chosen, so a mismatch reaching here is a caller slip rather than a
 * decision, and the parent's bucket is the one the reader was shown.
 *
 * A NAME THAT ALREADY EXISTS IS REFUSED. This used to upsert, which meant
 * typing an existing name could silently re-bucket that Category's whole
 * history or promote a subcategory — both of which have their own control on
 * this screen, and both of those show the figures before they move them. The
 * legality check could not catch it either: it ran against a synthetic row with
 * no id, so it could never see that the row the conflict would hit already had
 * children of its own.
 */
export async function createCategory(
  scope: Scope, name: string, bucket: string, parentId: string | null = null,
): Promise<CategoryRow> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A category needs a name.");

  const all = await listCategories(scope);

  let parent: CategoryRow | null = null;
  if (parentId) {
    parent = all.find((c) => c.id === parentId) ?? null;
    if (!parent) throw new Error("That parent category no longer exists.");
    if (parent.parentId) {
      throw new Error(
        `${parent.name} is already a subcategory, and categories nest one level deep. ` +
        `Pick a top-level category, or none.`,
      );
    }
    bucket = parent.bucket;
  }

  const clash = nameTaken(all, trimmed, parentId);
  if (clash) {
    throw new Error(
      `${takenMessage(clash, parent)} Rename it, or use its own controls to change its ` +
      `bucket or its parent — those show what moves before it moves.`,
    );
  }

  /* THE SORT ORDER IS READ RATHER THAN TAKEN OFF `all` ABOVE, even though this
     path has the list. One read that both create paths use cannot disagree with
     itself about where a new category lands, and `upsertCategoryByName`
     deliberately has no list to take it from — `src/domain/reporting.ts` §
     nextCategorySortOrder carries it. */
  await scope.store.categories.create({
    slug: slugify(trimmed), name: trimmed, bucket, parentId,
    sortOrder: await scope.store.reports.nextCategorySortOrder(),
  });

  invalidate();
  /* BY SLUG AND PARENT, RE-READ RATHER THAN TAKEN FROM `create`'s RETURN. A slug
     alone stopped identifying a row the moment two parents could each hold a
     `Coffee`, so this returned whichever sorted first — and creating the second
     one handed back the first.

     AND THE RE-READ IS STILL NEEDED FOR A SECOND REASON, now that `create`
     returns the stored row: that row is a `Category`, which has no
     `transactions`, `rules` or `budget`. The caller is handed a `CategoryRow`,
     so the counts have to come from the read that computes them — and a
     freshly-created category's counts are three zeros the reader can see rather
     than three fields nobody filled in. */
  const row = nameTaken(await listCategories(scope), trimmed, parentId);
  if (!row) throw new Error("The category could not be created.");
  return row;
}

export async function updateCategory(
  scope: Scope, id: string, patch: { name?: string; bucket?: string },
) {
  const next: { name?: string; slug?: string; bucket?: string } = {};
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error("A category needs a name.");

    /* A rename is a name arriving somewhere, and the somewhere already has
       rules about names. `except` is this row, so renaming a Category to what
       it already is does not collide with itself. */
    const all = await listCategories(scope);
    const me = all.find((c) => c.id === id);
    const clash = me && nameTaken(all, trimmed, me.parentId, id);
    if (clash) throw new Error(takenMessage(clash, me!.parentId ? parentIn(all, me!) : null));

    next.name = trimmed;
    // The slug follows the name so that an import matching on it keeps
    // working, and the (user, slug) index keeps two categories apart.
    next.slug = slugify(trimmed);
  }

  /* THE BUCKET IS THE PARENT'S, AND A CHILD MAY NOT OVERRIDE IT. On screen the
     control is disabled; this is the half that holds when something calls the
     action anyway, and it names the parent so the message is actionable. */
  let children: CategoryRow[] = [];
  if (patch.bucket !== undefined) {
    const all = await listCategories(scope);
    const me = all.find((c) => c.id === id);
    const parent = me ? parentIn(all, me) : null;
    if (parent) {
      throw new Error(
        `${me!.name} is a subcategory of ${parent.name}, so its bucket follows ${parent.name}'s. ` +
        `Change ${parent.name}'s bucket, or promote ${me!.name} to top level first.`,
      );
    }
    next.bucket = patch.bucket;
    children = childrenOf(all, id) as CategoryRow[];
  }

  if (!Object.keys(next).length) return;

  /* ONE UNIT OF WORK, BECAUSE THE CHILDREN FOLLOWING IS NOT OPTIONAL. Their row
     carries a COPY of the parent's bucket and the rollup reads that copy
     directly, so landing the parent's write and losing the children's would
     split one area of spending across two buckets with nothing on screen saying
     so — `src/lib/category-tree.ts` calls that copy the decision the whole
     feature rests on, and "the rule is only worth anything if EVERY write
     honours it". `src/domain/store.ts` § transaction states how the unit is
     made atomic on each adapter (an exclusive SQLite connection, khipu-private#175). */
  const bucket = next.bucket;
  await scope.store.transaction(async (tx) => {
    await tx.categories.update(id, next);
    if (children.length && bucket) {
      await tx.categories.setBucket(children.map((c) => c.id), bucket);
    }
  });
  invalidate();
}

/**
 * Which Categories would change Bucket, and how much history moves with them.
 *
 * ONE SHAPE FOR BOTH EDITS THAT CAN RE-BUCKET HISTORY — giving a Category a
 * parent in another Bucket, and changing a parent's Bucket under its children.
 * They are the same event to a reader (past months re-bucket, so the fixed /
 * variable split changes for history too) and were worth one answer rather than
 * two that could disagree.
 *
 * `to === from` means nothing moves, and `moving` is then empty. That is the
 * ordinary case and the preview should say so rather than going quiet.
 */
export type BucketMove = {
  /** The tree's own sentence, when the move is illegal. Null when it is fine. */
  refused: string | null;
  from: string;
  to: string;
  /** Every Category whose bucket changes — the one edited, plus children dragged along. */
  moving: Array<{ id: string; name: string; transactions: number }>;
  /** How many transactions re-bucket in total. */
  transactions: number;
};

const noMove = (bucket: string, refused: string | null = null): BucketMove =>
  ({ refused, from: bucket, to: bucket, moving: [], transactions: 0 });

/** What giving this Category that parent would do. Always call before `setParent`. */
export async function reparentImpact(
  scope: Scope, id: string, parentId: string | null,
): Promise<BucketMove> {
  const all = await listCategories(scope);
  const me = all.find((c) => c.id === id);
  if (!me) return noMove("", "That category no longer exists, so it cannot be moved.");

  const verdict = canReparent(all, id, parentId);
  if (!verdict.ok) return noMove(me.bucket, verdict.reason);

  /* THE SAME COLLISION, ARRIVING SIDEWAYS. Creating a second `Coffee` under one
     parent is refused where a reader can see it; dragging a `Coffee` under a
     parent that already has one is that collision reached by another route, and
     the database would answer it with a constraint error rather than a
     sentence. Promotion is included: the tree always permits it, so whether the
     name is free at the top level is a separate question from whether the move
     is legal. */
  const clash = nameTaken(all, me.name, parentId, id);
  if (clash) {
    return noMove(me.bucket,
      `${takenMessage(clash, parentId ? all.find((c) => c.id === parentId) ?? null : null)} ` +
      `Rename one of them first.`);
  }

  /* Promotion keeps the bucket it has: there is no longer a parent to inherit
     from, and reverting to whatever it was created with would restore a value
     the reader has not seen since. */
  const to = parentId ? all.find((c) => c.id === parentId)!.bucket : me.bucket;
  return move(all, [me], me.bucket, to);
}

/** What changing this Category's Bucket would do, including to its children. */
export async function rebucketImpact(
  scope: Scope, id: string, bucket: string,
): Promise<BucketMove> {
  const all = await listCategories(scope);
  const me = all.find((c) => c.id === id);
  if (!me) return noMove("", "That category no longer exists.");

  const parent = parentIn(all, me);
  if (parent) {
    /* THE SAME SENTENCE THE APPLY PATH GIVES, including the way out. The preview
       stopped at "its bucket follows X's" while `updateCategory` went on to say
       what to do about it — and the preview is the one a reader actually sees,
       so the unhelpful half was the only half that ever reached them. */
    return noMove(me.bucket,
      `${me.name} is a subcategory of ${parent.name}, so its bucket follows ${parent.name}'s. ` +
      `Change ${parent.name}'s bucket, or promote ${me.name} to top level first.`);
  }

  return move(all, [me, ...(childrenOf(all, id) as CategoryRow[])], me.bucket, bucket);
}

/** The figures, once it is known which rows move and where to. */
function move(
  all: CategoryRow[], rows: CategoryRow[], from: string, to: string,
): BucketMove {
  if (from === to) return noMove(from);
  const moving = rows.map((c) => ({ id: c.id, name: c.name, transactions: c.transactions }));
  return {
    refused: null, from, to, moving,
    transactions: moving.reduce((n, m) => n + m.transactions, 0),
  };
}

/**
 * Give a Category a parent, or promote it back to top level.
 *
 * Separate from `updateCategory` for the reason delete and merge are separate
 * from their preview: this one can re-bucket history, so the surface offering
 * it has to have shown `reparentImpact` first.
 */
export async function setParent(scope: Scope, id: string, parentId: string | null) {
  const impact = await reparentImpact(scope, id, parentId);
  if (impact.refused) throw new Error(impact.refused);

  /* THE PARENT AND THE BUCKET IN ONE WRITE, which is what `update` gives and
     what `reparent` gives for a set. A promotion keeps the bucket it has —
     `impact.to` is `me.bucket` in that case — so this is the same statement
     either way and there is no branch to get wrong. */
  await scope.store.categories.update(id, { parentId, bucket: impact.to });
  invalidate();
}

/** Persist a new display order. Ids not listed keep their place at the end. */
export async function reorderCategories(scope: Scope, orderedIds: string[]) {
  /* THE LOOP MOVED INTO THE REPOSITORY, which is where it can be one unit of
     work without this file knowing how each adapter spells that — and where an
     id that has since gone is ignored rather than refusing the whole reorder,
     which is the behaviour the drag has always had. `src/domain/categories.ts` §
     reorder states both. */
  await scope.store.categories.reorder(orderedIds);
  invalidate();
}

/**
 * Move everything from one or more categories into another, then remove them.
 *
 * `intoId = null` deletes and leaves the transactions uncategorised.
 *
 * Transactions AND rules both move. Moving the transactions alone would leave
 * the rules pointing at a category that no longer exists, so the next import
 * would quietly stop categorising the very merchants the user had already
 * taught it about.
 *
 * AND THE CHILDREN MOVE, RATHER THAN BEING LEFT TO THE FOREIGN KEY. `set null`
 * on `parent_id` is the right answer for a DELETE — it promotes them instead of
 * cascading, which is the failure this whole file is shaped around — but it is
 * the wrong answer for a merge, where it broke a group the reader had built and
 * scattered its Subcategories back to the top level with nothing saying so.
 * They are re-parented under the destination here, before the delete, so the
 * FK never sees them.
 */
export async function mergeCategories(
  scope: Scope, fromIds: string[], intoId: string | null,
): Promise<CategoryImpact> {
  const impact = await categoryImpact(scope, fromIds, intoId);
  /* THE SAME SENTENCE THE PREVIEW GAVE. `blocked` covers merging into itself and
     a child whose name is already taken where it would land; letting either
     through means SQLite answers instead, in the language of an index. */
  if (impact.blocked) {
    throw new Error(impact.warnings[0] ?? "That merge cannot be applied.");
  }
  const ids = impact.from.map((c) => c.id);
  if (!ids.length) return impact;

  /* Read once, before anything moves, and used for both the budget and the
     bucket the children inherit. Two reads could not disagree today, and a
     second one inside the transaction is a second thing to keep true. */
  const dest = intoId
    ? (await listCategories(scope)).find((c) => c.id === intoId) ?? null
    : null;

  /* FIVE WRITES, ONE UNIT OF WORK, AND NOTHING IS AWAITED IN BETWEEN THAT IS
     NOT ONE OF THEM. `src/domain/store.ts` § transaction states the atomicity
     and its bound on each adapter; on SQLite the unit is exclusive (khipu-private#175), so no
     other writer can slip in. What keeps it short is that `impact` and `dest`
     were both read BEFORE the transaction opened, so the callback awaits only
     its own writes: reading inside it would hold every other request's calls
     for one more round trip, and be a second thing to keep true.

     AGENTS.md RECORDS WHAT A HALF-APPLIED MERGE COSTS, which is why this is a
     transaction and not five statements: deleting a category used to cascade
     into `rules` and take twelve patterns the reader had approved one decision
     at a time, silently, while the transactions themselves survived
     uncategorised — a bigger "Uncategorised" bar and no explanation. The schema
     was fixed; the ORDERING of the replacement is what this protects. */
  await scope.store.transaction(async (tx) => {
    await tx.transactions.recategorise(ids, intoId);

    /* SPLIT PARTS ARE HISTORY, AND THE PREVIEW HAS ALWAYS COUNTED THEM.
       `listCategories` counts through `transaction_allocations`, so a category
       used only as one half of a split reports its transactions — and this
       updated `transactions` and `rules` and left `transaction_splits` to its
       own `set null`. The preview said "3 transactions move to Fees", one of
       them was half of a notary invoice, and that half came out uncategorised
       instead. Nothing errored; the destination was simply short. */
    await tx.splits.recategorise(ids, intoId);

    await tx.rules.recategorise(ids, intoId);

    /* THE CHILDREN, AND THEIR BUCKET IN THE SAME WRITE — which is now the
       repository's promise rather than this call site's care: `reparent` takes
       both or neither. A subcategory's bucket is a copy of its parent's and the
       rollup reads the copy, so re-parenting without it would leave one area of
       spending split across two buckets with nothing on screen saying so.

       Promotion needs no write at all: `parent_id` is `set null` on delete and
       the bucket is deliberately left alone, which is what "a promoted child
       keeps its own Bucket" means. `impact.childrenInto` is null for that case
       and for the case where the destination is itself a Subcategory. */
    if (impact.childrenInto && dest) {
      await tx.categories.reparent(
        impact.children.map((c) => c.id), impact.childrenInto.id, dest.bucket,
      );
    }

    /* The destination keeps its own budget if it has one; otherwise the
       largest of the merged budgets moves across, because losing a figure the
       user typed is worse than inheriting an approximate one. Either way the
       impact preview said which — and `setIfAbsent` is what makes the "keeps its
       own" half true in the write rather than only in the read above it. */
    if (dest && dest.budget == null && impact.budgetsRemoved.length) {
      const best = Math.max(...impact.budgetsRemoved.map((b) => b.monthly));
      await tx.budgets.setIfAbsent(dest.id, best);
    }

    /* Budgets on the removed categories go with them, via the cascade. The
       children were re-parented above, so `parent_id`'s `set null` has nothing
       left to promote — which is the reason that write comes first. */
    await tx.categories.remove(ids);
  });

  invalidate();
  return impact;
}

/** Delete one category, sending its history somewhere explicit. */
export function deleteCategory(
  scope: Scope, id: string, reassignTo: string | null,
): Promise<CategoryImpact> {
  return mergeCategories(scope, [id], reassignTo);
}

/** Set or clear a monthly budget. Keyed on the category, never on its name. */
export async function setBudget(scope: Scope, categoryId: string, monthly: number | null) {
  /* THE DECISION STAYS HERE AND THE PORT TAKES THE RESULT OF IT.
     `src/domain/budgets.ts` argues why `set` and `clear` are two methods rather
     than one `set(id, number | null)`: what a budget of nothing MEANS is policy,
     and null, a non-finite figure and zero are three spellings of "the reader
     has taken it off file" that only this file is in a position to collapse. */
  if (monthly === null || !Number.isFinite(monthly) || monthly <= 0) {
    await scope.store.budgets.clear(categoryId);
  } else {
    await scope.store.budgets.set(categoryId, monthly);
  }
  invalidate();
}

export type CategoryStats = {
  categoryId: string;
  name: string;
  bucket: string;
  /** The Parent category, or null. Its Budget, if it has one, covers this one. */
  parentId: string | null;
  /** Closed months since the family first spent that a bank or card reaches, including months with no spend. */
  months: number;
  /** Mean over those months. Includes everything filed underneath (khipu-private#77). */
  typical: number;
  low: number;
  high: number;
  /** Most recent closed month, for "is this rising". */
  latest: number;
  /** Spread as a share of the typical month. High means lumpy, not budgetable. */
  volatility: number;
  /**
   * The same mean over what is filed DIRECTLY on this category.
   *
   * EQUAL TO `typical` FOR A CATEGORY WITH NO CHILDREN, which is nearly all of
   * them, and that is what makes it safe to add up. `typical` is a rollup, so a
   * list holding both a parent and its own child and summing the column counts
   * the child twice — `budgetSummary`'s unbudgeted total did exactly that until
   * this existed to sum instead.
   */
  ownTypical: number;
  budget: number | null;
};

/** Month number on a continuous axis, so December and January are adjacent. */
const monthIndex = (id: string) => Number(id.slice(0, 4)) * 12 + Number(id.slice(5, 7));

/** Every month either this category or something under it spent in, in order. */
function rolledMonths(
  all: CategoryRow[], own: Map<string, Map<string, number>>, id: string,
): Array<[string, number]> {
  /* `descendantIds` INCLUDES THE ID ITSELF, which is the whole reason a
     parent's budget is answerable at all: money filed on `Food & drinks`
     rather than on `Coffee` or `Groceries` is spend against the area's cap
     just as much as either child's, and grouping by child alone would leave
     it out of the only figure the reader compares their budget to. */
  const merged = new Map<string, number>();
  for (const id_ of descendantIds(all, id)) {
    for (const [month, spent] of own.get(id_) ?? []) {
      merged.set(month, (merged.get(month) ?? 0) + spent);
    }
  }
  /* SORTED BY MONTH, not by insertion. `latest` is read off the end of this,
     and a parent whose child spent in a month it did not would otherwise take
     whichever descendant happened to be merged last as its most recent month. */
  return [...merged].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Per-category spending shape.
 *
 * THIS IS WHAT A MODEL IS ALLOWED TO SEE, and it is finished arithmetic. The
 * model's job is judgement — which categories are compressible, which are
 * contractual, how to reach a savings target — not measurement. Every number
 * it is handed was computed here, and every number it hands back is checked
 * against these before it is shown.
 *
 * A PARENT CATEGORY REPORTS ITS WHOLE AREA (khipu-private#77): its Subcategories' spending
 * and its own directly-filed Transactions, month by month rather than as a sum
 * of monthly means, so its range describes actual months. `ownTypical`
 * keeps the un-rolled figure for callers that add a column up.
 */
export function categoryStats(scope: Scope): Promise<CategoryStats[]> {
  return memo(`category-stats:${scope.userId}`, () => readCategoryStats(scope));
}

async function readCategoryStats(scope: Scope): Promise<CategoryStats[]> {
  const today = new Date().toISOString().slice(0, 10);
  const [rows, all, sources, reaches] = await Promise.all([
    base(scope).then((code) => scope.store.reports.categorySpend(code, INVESTMENT_INSTITUTION_LIST)),
    listCategories(scope), sourceSyncsFor(scope), spendingReach(scope),
  ]);
  const { cutoff } = monthCloseCutoff(today, sources);
  const openMonth = cutoff.slice(0, 7);
  const end = monthIndex(openMonth);
  const closed = rows.filter((r) => r.month < openMonth);
  const own = monthlySpend(closed);

  /* Use the family's first observed spending month for every row in the
     family. Starting a child later can put its mean above the whole area's;
     dropping zero months or trimming the one annual payment also changes
     how much of a known cost the plan accounts for. */
  const familyById = new Map(all.map((c) => [c.id, c.parentId ?? c.id]));
  const firstByFamily = new Map<string, string>();
  const spentByFamily = new Map<string, Set<string>>();
  for (const r of closed) {
    const family = familyById.get(r.categoryId);
    if (!family) continue;
    const first = firstByFamily.get(family);
    if (!first || r.month < first) firstByFamily.set(family, r.month);
    const spent = spentByFamily.get(family) ?? new Set<string>();
    spent.add(r.month);
    spentByFamily.set(family, spent);
  }
  /* THE MONTHS A FAMILY'S AVERAGE IS OVER: the closed months from its first spend that
     some spending source reaches, a month the family spent in counting whatever. A
     month no bank or card reaches is a gap in the data, not a month of no spending
     (`Period.noSpendingData`, the rule Cashflow already averages by), and dividing one
     bill by the calendar read €600 and four months without bank data as €120 a month.
     One count per FAMILY, like the start, so a parent and its children divide alike. */
  const monthsByFamily = new Map<string, number>();
  for (const [family, first] of firstByFamily) {
    let n = 0;
    for (let i = monthIndex(first); i < end; i++) {
      const month = `${Math.floor((i - 1) / 12)}-${String(((i - 1) % 12) + 1).padStart(2, "0")}`;
      if (reaches(month) || spentByFamily.get(family)?.has(month)) n++;
    }
    monthsByFamily.set(family, n);
  }

  const out: CategoryStats[] = [];
  /* OVER THE CATEGORIES RATHER THAN OVER THE QUERY'S OWN ROWS, and the change
     is what lets a parent with no directly-filed spending of its own appear at
     all. There is no row keyed on its id, so grouping the result set would drop
     it — and the reader would be shown a budget with nothing beside it. */
  for (const c of all) {
    const first = firstByFamily.get(c.parentId ?? c.id);
    const rollup = rolledMonths(all, own, c.id);
    if (!first || !rollup.length) continue;

    const months = monthsByFamily.get(c.parentId ?? c.id)!;
    const series = rollup.map(([, spent]) => spent);
    const typical = series.reduce((n, spent) => n + spent, 0) / months;
    const low = series.length < months ? 0 : Math.min(...series);
    const high = Math.max(...series);
    const [last, latest] = rollup.at(-1)!;
    const ownTotal = [...(own.get(c.id)?.values() ?? [])].reduce((n, spent) => n + spent, 0);
    out.push({
      categoryId: c.id, name: c.name, bucket: c.bucket, parentId: c.parentId,
      months,
      typical: round2(typical),
      low: round2(low),
      high: round2(high),
      latest: monthIndex(last) === end - 1 ? round2(latest) : 0,
      volatility: typical > 0 ? round2((high - low) / typical) : 0,
      ownTypical: round2(ownTotal / months),
      budget: c.budget,
    });
  }
  return out.sort((a, b) => b.typical - a.typical);
}

/** The query's rows as `category → month → spent`, before anything rolls up. */
function monthlySpend(
  rows: Array<{ categoryId: string; month: string; spent: number }>,
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const months = out.get(r.categoryId) ?? new Map<string, number>();
    months.set(r.month, (months.get(r.month) ?? 0) + r.spent);
    out.set(r.categoryId, months);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Budgeting a Parent category and its Subcategories at the same time.

   BOTH ARE LEGAL AND THEY CAN DISAGREE. `Food & drinks` capped at 600 with
   `Coffee` at 400 and `Groceries` at 500 is a plan whose parts add to 900 —
   and there is no arithmetic that reconciles it. Raising the parent to 900
   states a limit the reader never set; clamping the children to fit discards
   two they did; adding all three together produces 1,500, which is not a limit
   on anything. Each of the three would put a figure on the headline that
   nobody chose, and the screen would look settled about it.

   SO THE TOTAL TAKES THE PARENT AND THE DISAGREEMENT IS REPORTED. The Budget
   view draws a Subcategory's Budget as a sub-limit WITHIN its parent's — the
   indent is the claim — so the euros are already inside the parent's cap and
   adding them again is the double count `totalBudgeted` used to do. What makes
   that a reading rather than a silent choice is `flag`: the sentence names the
   parent's figure, the children's total and every child that went into it, so
   a reader can see which of their own numbers to change. Same shape as
   `lib/ai/validate.ts`, and for the same reason — a report the reader acts on
   beats a repair they never hear about.
--------------------------------------------------------------------------- */

/** A Parent category whose Subcategories' Budgets do not fit inside its own. */
export type BudgetOverrun = {
  parentId: string;
  parentName: string;
  parentBudget: number;
  /** What the Subcategories' Budgets come to between them. */
  childrenTotal: number;
  /** childrenTotal − parentBudget, and always above zero: see below. */
  over: number;
  children: Array<{ id: string; name: string; monthly: number }>;
  /** The reading, with every figure in it. Naming them is the point. */
  flag: string;
};

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Every Parent category whose sub-limits do not fit inside its own Budget. */
export function budgetContradictions(all: CategoryRow[]): BudgetOverrun[] {
  const out: BudgetOverrun[] = [];

  for (const parent of all) {
    if (parent.parentId || !parent.budget || parent.budget <= 0) continue;

    const children = (childrenOf(all, parent.id) as CategoryRow[])
      .filter((c) => c.budget && c.budget > 0)
      .map((c) => ({ id: c.id, name: c.name, monthly: c.budget! }));
    if (!children.length) continue;

    /* STRICTLY ABOVE, and equal is deliberately not reported. Sub-limits that
       divide an area's cap exactly are a tight plan rather than a disagreement,
       and a reader who has just finished apportioning €600 into €100 and €500
       has done the thing this feature is for. Their parent row still shows its
       own typical month against the €600, which is where "and it spends €40
       directly as well" becomes visible. */
    const childrenTotal = round2(children.reduce((n, c) => n + c.monthly, 0));
    if (childrenTotal <= parent.budget) continue;

    const named = children.map((c) => `${c.name} ${c.monthly}`).join(", ");
    out.push({
      parentId: parent.id, parentName: parent.name, parentBudget: parent.budget,
      childrenTotal, over: round2(childrenTotal - parent.budget), children,
      flag:
        `${parent.name} is budgeted ${parent.budget} a month and its subcategories are `
        + `budgeted ${childrenTotal} between them (${named}) — `
        + `${round2(childrenTotal - parent.budget)} more than the area allows. `
        + `Neither figure has been changed; one of them is wrong.`,
    });
  }

  return out;
}

export type BudgetSummary = {
  /** What a month brings in. Stated on the profile, or observed. */
  expectedIncome: number;
  incomeSource: "profile" | "observed" | "none";
  incomeMonths: number;
  /** Always computed, so the stated figure can be sanity-checked against it. */
  observedIncome: number;
  totalBudgeted: number;
  /** How many categories the total is spread across. */
  budgetedCount: number;
  /**
   * Budgets that are sub-limits inside a budgeted parent's, so are NOT in the
   * total. Counted rather than dropped: the headline says what set it describes.
   */
  subLimits: number;
  /** Parents whose sub-limits do not fit inside them. Nothing resolves these. */
  contradictions: BudgetOverrun[];
  /** Uncapped categories with enough closed months to show their own typical spend. */
  unbudgeted: Array<{ categoryId: string; name: string; typical: number }>;
  unbudgetedTypical: number;
  /**
   * income − budgeted. Nothing else.
   *
   * THE OLD BUDGET HERO ("left to allocate"), kept for the API and for anything
   * that wants the two-term subtraction. The page now leads with `projectedSurplus`
   * (ADR-0039): this one ignores what the unbudgeted Categories cost, so it read
   * higher than the warning under it and the two disagreed. With every Category
   * budgeted the two are equal.
   */
  unallocated: number;
  /**
   * income − budgeted − typical unbudgeted: what is unplanned each month, and the
   * Budget hero's figure. Always `unplannedMonthly` of the three fields above.
   */
  projectedSurplus: number;
  projectedSavingsRate: number;
  targetSavingsRate: number;
  currency: string;
};

/**
 * What a month brings in, read from the accounts: a figure and the months it
 * rests on, or the reason there is none. A union and not `monthly?` beside
 * `reason?`, the way `Performance.mwr` is, so a caller cannot show a number
 * and a reason together or neither.
 *
 * ONE FUNCTION FOR TWO READERS (khipu-private#438). Budget used this inference for an
 * expected income of 0, and Settings now shows the same figure beside the
 * field that says 0. A second derivation would drift, and the two screens would
 * then name different take-home pay for the same person.
 */
export type TakeHomeInference =
  | { monthly: number; months: number }
  | { withheld: string };

export async function inferTakeHomePay(scope: Scope): Promise<TakeHomeInference> {
  const { monthly, months } = await observedTakeHome(scope);
  if (months === 0 || !(monthly > 0)) {
    return { withheld: "no complete month of income has landed in your accounts yet" };
  }
  return { monthly, months };
}

/** The raw read, kept apart so Budget can still report `incomeMonths` of a figure that came to 0. */
async function observedTakeHome(scope: Scope): Promise<{ monthly: number; months: number }> {
  /* AN INCOME FLOOR AND A RECENT WINDOW, both learned the hard way.
   *
   * Without the floor, every €2 broker dividend counted as an income month:
   * a portfolio with years of history produced dozens of income months
   * averaging a few hundred euros, against a salary many times that. The figure
   * was absurd and the label said "trimmed mean of 60 months", which is the only
   * reason it was caught.
   *
   * The window matters for a different reason: a pay rise two years ago should
   * not still be dragging the expectation down. Twelve complete months, and
   * never the current one — a month in progress is always short. */
  const thisMonth = new Date().toISOString().slice(0, 7);
  /* THE WINDOW IS APPLIED HERE AND THE QUERY KNOWS NOTHING ABOUT TODAY, which
     is deliberate now that the query is a file. `income-months.sql` returns
     every month, newest first, and this drops the current one and keeps twelve —
     a `.sql` file that computed "this month" would be a query whose answer
     changed at midnight in whatever timezone the server happened to be in, and
     the caller already has the clock.

     THE INTERPOLATION IS GONE: the conversion expression used to appear THREE
     times in this one statement, in the SELECT, in the WHERE and in the HAVING,
     because there was no alias either clause could refer to. The `.sql` file
     projects it once in a CTE. */
  const income = (await scope.store.reports.incomeMonths(await base(scope), INCOME_FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.month < thisMonth)
    .slice(0, 12);

  const sorted = income.map((r) => r.total).sort((a, b) => a - b);
  const trimmed = sorted.length >= 4 ? sorted.slice(1, -1) : sorted;
  const monthly = trimmed.length
    ? Math.round((trimmed.reduce((a, b) => a + b, 0) / trimmed.length) * 100) / 100
    : 0;

  return { monthly, months: income.length };
}

/**
 * Does the plan add up?
 *
 * A total of budgets means nothing on its own. The question is whether it
 * fits inside what comes in, and the honest answer has to include the
 * categories with NO budget — otherwise the total looks affordable simply
 * because half the spending was never budgeted at all.
 *
 * Income uses a trimmed mean so one windfall does not set the expectation for
 * every month. Spending keeps those outlays: an annual bill is still a cost.
 */
export async function budgetSummary(scope: Scope): Promise<BudgetSummary> {
  // The inference lives in `observedTakeHome`, which Settings reads too (khipu-private#438).
  const { monthly: observedIncome, months: incomeMonths } = await observedTakeHome(scope);

  const [stats, cats] = await Promise.all([categoryStats(scope), listCategories(scope)]);

  /* THE BUDGETED SET HAS TO BE A PARTITION, and it was not: this summed every
     row carrying a budget, so a €600 cap on `Food & drinks` and a €100
     sub-limit on `Coffee` inside it reported €700 committed. The €100 is spent
     within the €600, not beside it, so `unallocated` under-reported what was
     left by exactly the sub-limit and `projectedSurplus` inherited it. Nothing
     on screen could have shown a reader that — the table's own rows added to
     700 too. See `budgetContradictions` for why the parent is the figure that
     stands and what is said when the two disagree. */
  /* THE PREDICATE IS SHARED WITH THE VIEW, in `lib/budget-limits`. This decided
     the headline and a copy in `views/Budget` decided the rows beneath it —
     agreeing, in two worktrees, which is where a divergence starts rather than
     evidence against one. Whichever drifted, the total and the rows would
     disagree and nothing on screen could say which was wrong. */
  const byId = new Map(cats.map((c) => [c.id, c]));
  const budgeted = cats.filter((c) => isCapped(c) && !isSubLimit(cats, c));
  const totalBudgeted = budgeted.reduce((n, c) => n + (c.budget ?? 0), 0);

  /* AND THE UNBUDGETED SIDE IS THE SAME PARTITION, read the other way. Two ways
     to double-count here: a parent's rolled-up `typical` listed beside its own
     children's (hence `ownTypical`), and a child whose parent's budget already
     covers it listed as if nothing did. `pathLabel` because a bare "Coffee" in
     a list of things nothing is planned for does not say which area it is
     under, and two parents may each have one. */
  const unbudgeted = stats
    .filter((x) => {
      const row = byId.get(x.categoryId);
      return row != null && isUnbudgeted(cats, row) && x.months >= TYPICAL_MIN_MONTHS && x.ownTypical > 0;
    })
    .map((x) => ({
      categoryId: x.categoryId,
      name: pathLabel(cats, x.categoryId),
      typical: x.ownTypical,
    }));
  /* THE SAME TERM THE BUDGET SCREEN PREVIEWS WITH, from one function (`lib/budget-limits`). */
  const unbudgetedTypical = unbudgetedTypicalOf(cats, stats);

  const profile = (await getProfile(scope));

  /* A stated figure wins. Someone's payslip is a fact; a trimmed mean over
     bank inflows is an inference that a bonus, a refund or a quiet month all
     distort. The observed figure is still computed and still shown, so the two
     can be compared rather than one quietly replacing the other. */
  const stated = profile.preferences.netMonthlyIncome;
  const expectedIncome = stated > 0 ? stated : observedIncome;
  const incomeSource: BudgetSummary["incomeSource"] =
    stated > 0 ? "profile" : observedIncome > 0 ? "observed" : "none";

  const unallocated = Math.round((expectedIncome - totalBudgeted) * 100) / 100;
  /* THE ONE DEFINITION OF "UNPLANNED", shared with the Budget hero and the callout
     under it (`unplannedMonthly`, ADR-0039). The inline subtraction that stood
     here was a second copy of it. */
  const projectedSurplus = unplannedMonthly({ expectedIncome, totalBudgeted, unbudgetedTypical });

  return {
    expectedIncome,
    incomeSource,
    observedIncome,
    incomeMonths,
    totalBudgeted: Math.round(totalBudgeted * 100) / 100,
    budgetedCount: budgeted.length,
    subLimits: cats.filter((c) => isCapped(c) && isSubLimit(cats, c)).length,
    contradictions: budgetContradictions(cats),
    unbudgeted,
    unbudgetedTypical,
    unallocated,
    projectedSurplus,
    projectedSavingsRate: expectedIncome > 0
      ? Math.round((projectedSurplus / expectedIncome) * 1000) / 10
      : 0,
    targetSavingsRate: profile.preferences.targetSavingsRate,
    currency: profile.currency,
  };
}

/**
 * A starting budget per category, from what actually happened.
 *
 * Uses the same closed-month mean as the table. Needs at least three months
 * to say anything, rather than guessing from two.
 *
 * AND IT MUST NOT PROPOSE A PLAN THAT IS A REPORTED CONTRADICTION THE MOMENT IT
 * LANDS (khipu-private#77). Proposed from each category's OWN spend, a parent that files €40
 * directly would be offered €40 while its children were offered €60 and €300 —
 * accept all three and the screen immediately says the sub-limits exceed the
 * area by €320, a disagreement the app produced by itself. So a parent is
 * proposed from its ROLLED-UP months, and then raised to at least the sum of
 * what was proposed for its children: rounding to the nearest 5 is done per row
 * and can otherwise round the parent down while rounding three children up.
 */
export async function proposeBudgets(
  scope: Scope,
): Promise<Array<{ categoryId: string; name: string; monthly: number; months: number }>> {
  const [stats, all] = await Promise.all([categoryStats(scope), listCategories(scope)]);

  const proposed = new Map<string, { name: string; monthly: number; months: number }>();
  for (const c of stats) {
    if (c.months < TYPICAL_MIN_MONTHS) continue;
    proposed.set(c.categoryId, {
      name: c.name, months: c.months,
      // A budget is a decision, not a measurement.
      monthly: Math.round(c.typical / 5) * 5,
    });
  }

  /* The shared denominator makes the means nest before rounding. Rounding
     each child separately can make their sum exceed the rounded parent. */
  for (const c of all) {
    /* Asked rather than re-derived: one level is the tree's rule, not this
       loop's, and khipu-private#71 asks that no surface hold its own copy of it. */
    if (!canTakeChildren(all, c.id)) continue;
    const mine = proposed.get(c.id);
    if (!mine) continue;
    const kids = childrenOf(all, c.id)
      .reduce((n, k) => n + (proposed.get(k.id)?.monthly ?? 0), 0);
    if (kids > mine.monthly) mine.monthly = kids;
  }

  return [...proposed]
    .map(([categoryId, p]) => ({ categoryId, ...p }))
    .sort((a, b) => b.monthly - a.monthly);
}

/* ---------------------------------------------------------------------------
   THE BUDGET PREFILL (khipu-private#422): each Category's average over the last twelve
   COMPLETE months, so setting a Budget is adjusting a figure rather than
   guessing one.

   Unlike the typical month, the prefill looks back at most twelve months so
   the reader can check it against recent statements. Nothing is written:
   the figures are offered and the reader accepts or skips.

   THE DENOMINATOR IS THE MONTHS THE AREA EXISTED, NOT TWELVE. A Category whose
   history opens five months ago, divided by twelve, reads as a budget less than
   half of what it costs and nothing on screen betrays it. So the span runs from
   the first month the Category's TOP-LEVEL family spent in, to last month. A
   month inside that span with no spend is a real zero and stays in; the months
   before the span are not counted at all. Under three months of span there is
   nothing to average and the answer is a reason, as `proposeBudgets` also says
   nothing from two.

   THE FAMILY, NOT THE CATEGORY, SETS THE START, so a parent and its children
   share one denominator and the parent's figure is always at least its
   children's sum. A per-category start would let a child that opened late
   average over fewer months than its parent and contradict it the moment it
   was accepted, the case `proposeBudgets` also guards.
--------------------------------------------------------------------------- */

export type BudgetPrefillRow =
  | { categoryId: string; monthly: number; months: number }
  | { categoryId: string; withheld: string };

/** The `n` complete months before `now`'s month, oldest first, as `YYYY-MM`. */
function completeMonthsBefore(now: Date, n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - i), 1)).toISOString().slice(0, 7));
}

/** The prefill window, in months. */
export const PREFILL_MONTHS = 12;
/** Below this many months a figure is not an average of anything. */
const PREFILL_MIN_MONTHS = 3;

export async function budgetPrefill(scope: Scope, now: Date = new Date()): Promise<BudgetPrefillRow[]> {
  const [rows, all, reaches] = await Promise.all([
    base(scope).then((code) => scope.store.reports.categorySpend(code, INVESTMENT_INSTITUTION_LIST)),
    listCategories(scope), spendingReach(scope),
  ]);
  const own = monthlySpend(rows);
  const window = completeMonthsBefore(now, PREFILL_MONTHS);
  const inWindow = new Set(window);
  const windowed = (id: string) => rolledMonths(all, own, id).filter(([m]) => inWindow.has(m));
  const byId = new Map(all.map((c) => [c.id, c]));

  const out = new Map<string, BudgetPrefillRow>();
  for (const c of all) {
    const mine = windowed(c.id);
    if (!mine.length) continue;
    const top = c.parentId && byId.has(c.parentId) ? c.parentId : c.id;
    const first = windowed(top)[0]![0];
    /* COVERED MONTHS ONLY, as `categoryStats`: a month no bank reaches is a gap in the data. */
    const spentIn = new Set(windowed(top).map(([m]) => m));
    const span = window.slice(window.indexOf(first)).filter((m) => reaches(m) || spentIn.has(m)).length;
    if (span < PREFILL_MIN_MONTHS) {
      out.set(c.id, {
        categoryId: c.id,
        withheld: `only ${span} month${span === 1 ? "" : "s"} of spending, too few to average`,
      });
      continue;
    }
    const mean = mine.reduce((n, [, spent]) => n + spent, 0) / span;
    out.set(c.id, { categoryId: c.id, monthly: round2(mean), months: span });
  }

  /* ROUNDING CAN BREAK THE NESTING BY A CENT, so a parent is raised to what its
     children's rounded figures add to, as `proposeBudgets` does after its own. */
  for (const c of all) {
    const mine = out.get(c.id);
    if (!mine || !("monthly" in mine) || !canTakeChildren(all, c.id)) continue;
    const kids = childrenOf(all, c.id).reduce((n, k) => {
      const r = out.get(k.id);
      return n + (r && "monthly" in r ? r.monthly : 0);
    }, 0);
    if (kids > mine.monthly) mine.monthly = round2(kids);
  }
  return [...out.values()];
}

/** Categories with no history at all, safe to remove without a destination. */
export async function unusedCategories(scope: Scope): Promise<CategoryRow[]> {
  return (await listCategories(scope))
    .filter((c) => !c.transactions && !c.rules && c.budget == null);
}
