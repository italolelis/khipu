/* ---------------------------------------------------------------------------
   What a Category tree is, and what it is allowed to be.

   ONE MODULE, BECAUSE EIGHT SURFACES ARE ABOUT TO ASK THE SAME QUESTIONS.
   The picker, the settings table, the transactions filter, the Sankey, the
   ranked list, the monthly bars, Budget and the model each need some version of
   "what is under this" — and eight versions is how a savings rate ends up
   disagreeing with the chart above it. khipu-private#71 states it as an acceptance
   criterion: the tree's rules live in one module, so no surface can invent its
   own idea of what is legal.

   PURE, AND IT HAS TO BE. No `Scope`, no database, no server import. The
   category picker is a client component, so a tree helper that reached for a
   connection would be usable from every surface except the one the previous
   ticket built specifically to receive this.

   STRUCTURAL TYPES, for the same reason. `CategoryRow`, the transactions
   table's `Cat` and the subscription dialog's `Category` are three names for
   overlapping shapes; asking for the fields rather than the type lets all three
   through without either importing the other.

   ONE LEVEL: Bucket → Parent category → Subcategory. `Variable → Food & drinks
   → Coffee` and no deeper. That is not a storage limitation — a parent whose
   children straddled Buckets would be partly contractual and partly
   discretionary, which is two Categories rather than one, and each extra level
   multiplies the ways a total can double-count itself.

   ONLY WHAT HAS A CALLER, and the reading surfaces below now have one each —
   khipu-private#72 through khipu-private#79 are being written against this file rather than around it.
   They were deleted once, when they had none, and the argument then was not
   tidiness: `leavesFor` was WRONG while it was speculative. Written blind it
   returned a parent's children only, so spend filed directly on `Food & drinks`
   rather than on `Coffee` belonged to no leaf and would have left the Sankey
   total silently. Nothing catches that — `foldedLeaves` never asserts its
   leaves sum to the group, and the chart derives its px-per-euro scale from the
   group total, so it would have misdrawn rather than thrown. The shape below is
   the corrected one, and the test for it is the assertion that it agrees with
   `descendantIds`.

   THEY ARE HERE RATHER THAN IN THE TICKETS THAT USE THEM because eight surfaces
   asking the same question in eight worktrees is precisely how they end up with
   eight answers. A caller that needs something this does not do should say so
   rather than add its own.

   THE BUCKET IS STORED ON THE CHILD, NOT DERIVED THROUGH THE PARENT, and that
   is the decision the rest of this feature rests on. `rollup.ts` reads
   `c.bucket` in raw SQL in nine places; deriving would mean rewriting all of
   them, and khipu-private#71's last criterion is "no migration to the rollup". So a
   subcategory carries a copy of its parent's Bucket. The cost is a consistency
   rule rather than a migration, and the rule is only worth anything if EVERY
   write honours it: `updateCategory` cascades a parent's new bucket to its
   children in one transaction, `setParent` writes the parent and the bucket
   together, and `upsertCategoryByName` refuses to touch the bucket of a
   category it merely found — which it used to do, in three places, silently.
--------------------------------------------------------------------------- */

/**
 * What the tree needs of a Category.
 *
 * `sortOrder` is optional because the callers that only ask "what is under
 * this" have no opinion about display order and should not have to invent one.
 */
export type Nestable = {
  id: string;
  name: string;
  bucket: string;
  parentId: string | null;
  sortOrder?: number;
};

/** A row in a rendered list, with the indent it should be drawn at. */
export type FlatNode<C extends Nestable> = { category: C; depth: 0 | 1 };

/** `{ ok: false }` carries a sentence, because the reader has to act on it. */
export type Verdict = { ok: true } | { ok: false; reason: string };

/**
 * The reader's order, and the position they were handed in as the tiebreak.
 *
 * NOT THE NAME, which is what this compared second at first — and that quietly
 * alphabetised every caller with no `sortOrder` to give. Three have none: the
 * transactions table, the split dialog and the subscription dialog each pass a
 * narrowed shape of their own. The picker's pinned contract is that it "keeps
 * the order they were handed in", so a name tiebreak would have re-sorted Rent,
 * Groceries, Salary into alphabetical and overridden an arrangement the reader
 * made on another screen.
 *
 * For rows out of `listCategories` the two are the same thing: that query
 * already orders by `sort_order, name`, so input position IS (sortOrder, name).
 */
const ordered = <C extends Nestable>(rows: C[], within: C[]): C[] => {
  const at = new Map(rows.map((r, i) => [r.id, i]));
  return [...within].sort((a, b) =>
    (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || at.get(a.id)! - at.get(b.id)!);
};

/**
 * This row's parent, if the list contains one.
 *
 * EXPORTED BECAUSE NINE PLACES HAND-ROLLED IT. `rows.find(r => r.id ===
 * c.parentId)` appeared across categories.ts, the settings table, the budget
 * view and the model's validator — each one re-deciding, by accident, what a
 * parent whose row is absent means.
 *
 * A PARENT MISSING FROM THE LIST MAKES ITS CHILD TOP LEVEL, deliberately.
 * Callers narrow the list — the transactions table narrows by the sign of the
 * amount — and a child whose parent was filtered out still has to be choosable.
 * Dropping it would silently remove a Category from a picker; nesting it under
 * nothing would render an indent with no heading above it.
 */
export const parentIn = <C extends Nestable>(rows: C[], row: C): C | null =>
  (row.parentId ? rows.find((r) => r.id === row.parentId) ?? null : null);

/** Parents in the reader's order, each with its own children in theirs. */
function treeOf<C extends Nestable>(rows: C[]): Array<{ category: C; children: C[] }> {
  return ordered(rows, rows.filter((r) => parentIn(rows, r) === null))
    .map((category) => ({
      category,
      children: ordered(rows, rows.filter((r) => r.parentId === category.id)),
    }));
}

/** The same rows as one list, in display order, each carrying its indent. */
export function flatten<C extends Nestable>(rows: C[]): FlatNode<C>[] {
  return treeOf(rows).flatMap((n) => [
    { category: n.category, depth: 0 as const },
    ...n.children.map((category) => ({ category, depth: 1 as const })),
  ]);
}

/* ---------------------------------------------------------------------------
   PAGING A TREE, WHICH IS NOT PAGING A LIST.

   `DEFAULT_PAGE_SIZE` records the rule for flat tables — "A LONG TABLE'S LENGTH
   IS ITS PAGE SIZE. It is not several questions on one scroll, so no split fixes
   it" — and two of the app's longest surfaces are trees, where it cannot be
   applied as written. A child without the parent above it says nothing about
   where it sits, which is the entire reason `flatten` and the `depth` indent
   exist, so a page cut at row ten leaves a family split across a boundary and an
   indent pointing at nothing.

   SO THE PAGE IS MEASURED IN TOP-LEVEL ENTRIES and every one is drawn with all of
   its children. A page is a range of ROWS only incidentally, which is why the
   pager that reports it has to say what it counted.

   MEASURED, at 1440×900 against the real database, and both were found by the
   owner adding four categories to a surface with no bound at all:

     Settings → Categories & rules   3.58 screens → 2.51
     Budget                          3.78 screens → measured below

   against a 3.5-screen ceiling. Halving the rules table beside the first had
   already been spent and bought 0.3 of it.

   ONE FUNCTION RATHER THAN TWO COPIES, and generic over the node because the two
   callers do not share a row type: `CategoriesTable` pages `FlatNode<CategoryRow>`
   and Budget pages its own `Row`, already sorted by what each category costs. All
   they have in common is `depth`, so that is all this asks for.
--------------------------------------------------------------------------- */

/**
 * How many top-level entries fit on a page.
 *
 * TEN, MATCHING THE SMALLEST `PAGE_SIZES` OFFERS, so the three paged tables in
 * the app page at a familiar rate — even though this one counts something else.
 * On a real database 31 top-level categories and 10 children become about
 * thirteen rows and 600px, which is headroom rather than a number sitting on the
 * ceiling. The ceiling is what four new categories crossed.
 *
 * SHARED BY BOTH CALLERS, because a reader who pages Settings → Categories and
 * then pages Budget is looking at the same list of categories. Two constants
 * would let the same list break into pages two different ways.
 *
 * NO PICKER, UNLIKE `DataTable`. Its sizes are row counts and this is not one, so
 * offering 25/50/100 here would print numbers that mean something else. If this
 * ever needs to be adjustable it needs its own list, in top-level entries.
 */
export const PARENTS_PER_PAGE = 10;

/** One page of a depth-first list, cut on its top-level entries. */
export type TreePage<T> = {
  /** The nodes to draw: `perPage` top-level entries, each with its children. */
  shown: T[];
  /** How many pages there are. Always at least one, even when empty. */
  pages: number;
  /** The page actually shown — clamped, so a stale index cannot blank the table. */
  at: number;
  /** How many top-level entries there are in total. What the pager counts. */
  tops: number;
};

export function pageByTopLevel<T extends { depth: 0 | 1 }>(
  nodes: T[], page: number, perPage: number,
): TreePage<T> {
  /* GROUPED BY WALKING, NOT BY LOOKING UP PARENTS. The list is already
     depth-first — that is the contract `flatten` establishes and Budget's own
     sort preserves — so a depth-0 entry opens a group and everything after it
     until the next one belongs to it. Reading `parentId` instead would need a row
     type this does not have, and would disagree with the drawn order the moment a
     caller sorted its groups. */
  const groups: T[][] = [];
  for (const n of nodes) {
    if (n.depth === 0 || groups.length === 0) groups.push([n]);
    else groups.at(-1)!.push(n);
  }

  const pages = Math.max(1, Math.ceil(groups.length / perPage));
  /* CLAMPED RATHER THAN RESET. Deleting or merging shortens the list, and an index
     past the end would draw an empty table on a surface that has rows — the same
     failure `subActive` refuses for a reading carried in the URL. */
  const at = Math.min(Math.max(page, 0), pages - 1);

  return {
    shown: groups.slice(at * perPage, (at + 1) * perPage).flat(),
    pages,
    at,
    tops: groups.length,
  };
}

export function childrenOf<C extends Nestable>(rows: C[], id: string): C[] {
  return ordered(rows, rows.filter((r) => r.parentId === id));
}

/** Childless — the thing a flat list of leaves is made of. */
export const isLeaf = (rows: Nestable[], id: string): boolean =>
  !rows.some((r) => r.parentId === id);

/**
 * This Category and everything filed under it.
 *
 * INCLUDES ITSELF, because every caller wants it to: filtering by a parent
 * means "this and everything beneath" (khipu-private#74), and a parent's budget covers the
 * transactions filed directly on it as well as its children's (khipu-private#77). Returned
 * as a plain array so it drops into `WHERE category_id IN (…)`, and computed
 * ONCE per query — a count, a page and a total that each derive it separately
 * are three chances to disagree about what the reader is looking at.
 */
export function descendantIds(rows: Nestable[], id: string): string[] {
  return [id, ...childrenOf(rows, id).map((c) => c.id)];
}

/** A literal separator belongs to the name, not to the path. */
const pathSegment = (name: string) => name.includes("›") ? `“${name}”` : name;

/** `Food & drinks › Coffee`, so the same child name under two parents stays apart. */
export function pathLabel(rows: Nestable[], id: string): string {
  const row = rows.find((r) => r.id === id);
  if (!row) return "";
  const parent = parentIn(rows, row);
  const name = pathSegment(row.name);
  return parent ? `${pathSegment(parent.name)} › ${name}` : name;
}

/** One row in a flat list of leaves. `direct` marks a parent's own spend. */
export type Leaf = { id: string; label: string; direct: boolean };

/**
 * How this Category appears in a flat list of leaves — the Sankey, the ranked
 * list, the monthly bars.
 *
 * A Category with children is drawn AS its children (khipu-private#75, khipu-private#76): a list holding
 * both a parent and its own child is one a reader adding down the column would
 * count twice.
 *
 * AND THE PARENT'S OWN TRANSACTIONS ARE STILL A LEAF — see the header. The ids
 * are therefore the same SET as `descendantIds`; the two differ in what they
 * are for, this one carrying labels for rows on a screen and that one feeding a
 * `WHERE … IN`. A leaf with no spend is the caller's to drop; this cannot know.
 */
export function leavesFor(rows: Nestable[], id: string): Leaf[] {
  const row = rows.find((r) => r.id === id);
  if (!row) return [];

  const kids = childrenOf(rows, id);
  const name = pathSegment(row.name);
  if (!kids.length) return [{ id, label: name, direct: true }];

  return [
    ...kids.map((c) => ({ id: c.id, label: pathLabel(rows, c.id), direct: false })),
    { id, label: `${name} (direct)`, direct: true },
  ];
}

/**
 * The node a free-text Category name refers to, or null.
 *
 * FOR RECONSTRUCTED MONTHS (khipu-private#79), where `period_lines` stores a Category as a
 * name typed off a paper statement and has no id column at all.
 *
 * MATCHED ON THE SLUG, not the raw string, because the two sides were typed
 * months apart by a human: "Food & Drinks", "food & drinks" and "  Food &
 * drinks  " are one answer, and a byte comparison says they are three.
 *
 * IT NORMALISES TYPOGRAPHY, NOT VOCABULARY. The repository's slug rule treats
 * punctuation as a separator, so "Food & drinks" and "Food and drinks" remain
 * DIFFERENT — expanding "&" to "and" would be guessing at what someone meant,
 * and this returns null rather than guess. An unmatched line stays top level,
 * which is a visible outcome the reader can correct; a wrongly matched one
 * moves a figure and says nothing.
 *
 * AMBIGUITY RETURNS NULL RATHER THAN A GUESS. Two Subcategories of the same
 * name under different parents make a bare name genuinely unanswerable, and a
 * line that lands under the wrong parent is worse than one that stays where it
 * was: it moves a figure and says nothing. Null means "leave it top level",
 * which is the same thing an unmatched name does, and creates nothing either
 * way — auto-creating a Category from a hand-typed line grows the list from
 * typos.
 */
export function findByName<C extends Nestable>(rows: C[], name: string): C | null {
  const key = slugOf(name);
  if (!key) return null;
  const hits = rows.filter((r) => slugOf(r.name) === key);
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * The Category slug rule, in one place.
 *
 * EXPORTED BECAUSE FIVE COPIES OF IT EXISTED and `findByName` is correct only
 * while every one of them agrees. Two wrote slugs (`categories.ts`, and the
 * seed), two matched on them (here, and the model's validator), and the fifth
 * was a script. Nothing would have failed loudly if one drifted — a name would
 * simply have stopped matching the row it named, on one route in.
 */
export const slugOf = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Would these Buckets survive being grouped under one parent?
 *
 * THE ONE STRUCTURAL CONSTRAINT ON THE MODEL (khipu-private#78). A Subcategory inherits its
 * parent's Bucket, so grouping Categories that do not already agree would
 * change what past Transactions COUNT AS — moving the savings rate and the
 * emergency runway backwards through every month. A proposal that cannot change
 * a Bucket cannot restate a month, which is what makes accepting one safe.
 *
 * TAKES BUCKETS, NOT IDS, because the model proposes NAMES and some of the
 * children may not exist yet. The reader keeps the freedom the model does not:
 * re-parenting across Buckets stays available to them, with the preview.
 */
export const bucketsAgree = (buckets: string[]): boolean =>
  buckets.length > 0 && new Set(buckets).size === 1;

/**
 * May this Category take children at all?
 *
 * ONE LEVEL, SO ONLY A TOP-LEVEL CATEGORY CAN. Split out and named because two
 * surfaces ask it about different things: the row dropdown asks "may THIS
 * category move under that one", which is `canReparent`; the add form asks "who
 * could a NEW category go under", where there is no id to ask about yet. That
 * second one was written as `canReparent(rows, "", candidate)` — a synthetic
 * empty id, which is not in `rows`, so every candidate came back refused and
 * the dropdown was silently empty. A rule two callers need is a rule with a
 * name.
 */
export const canTakeChildren = (rows: Nestable[], id: string): boolean => {
  const row = rows.find((r) => r.id === id);
  return Boolean(row) && !row!.parentId;
};

export function canReparent(rows: Nestable[], id: string, parentId: string | null): Verdict {
  const row = rows.find((r) => r.id === id);
  if (!row) return { ok: false, reason: "That category no longer exists, so it cannot be moved." };

  /* Promotion is always legal, and is the way out of every refusal below. */
  if (parentId === null) return { ok: true };

  if (parentId === id) {
    return { ok: false, reason: `${row.name} cannot be a subcategory of itself.` };
  }

  const parent = rows.find((r) => r.id === parentId);
  if (!parent) {
    return { ok: false, reason: "That parent category no longer exists, so nothing was moved." };
  }

  /* Two ways to reach the same illegal shape, and a reader hitting either one
     needs to be told which of their own categories is in the way. */
  const grandparent = parentIn(rows, parent);
  if (grandparent) {
    return {
      ok: false,
      reason:
        `${parent.name} is already a subcategory of ${grandparent.name}. ` +
        `Categories nest one level deep, so ${parent.name} cannot take subcategories of its own.`,
    };
  }

  const kids = childrenOf(rows, id);
  if (kids.length) {
    return {
      ok: false,
      reason:
        `${row.name} has ${kids.length} ${kids.length === 1 ? "subcategory" : "subcategories"} ` +
        `of its own (${kids.map((c) => c.name).join(", ")}). Move them out first, or promote ` +
        `them to top level, and ${row.name} can then move under ${parent.name}.`,
    };
  }

  return { ok: true };
}
