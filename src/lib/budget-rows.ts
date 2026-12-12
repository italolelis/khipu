import { isSpend } from "@/lib/buckets";
import { isSubLimit } from "@/lib/budget-limits";
import { childrenOf, flatten, parentIn } from "@/lib/category-tree";
import type { CategoryRow, CategoryStats } from "@/lib/categories";

/* ---------------------------------------------------------------------------
   The Budget table's rows, in the order the screen draws them.

   OUT OF THE VIEW so it can be tested without rendering, and because a view
   module that exports anything but its component loses fast refresh. The order
   rules themselves are argued in the comments below and in `views/Budget.tsx`.
--------------------------------------------------------------------------- */

export type Row = CategoryRow & {
  typical: number;
  months: number;
  /** Depth 1 rows are Subcategories, drawn as sub-limits within the row above. */
  depth: 0 | 1;
  /** True when a budgeted parent already caps this row from above. */
  cappedFromAbove: boolean;
  /** So `typical` can say whose spending it rolled up, and a label can disambiguate. */
  hasChildren: boolean;
  parentName: string | null;
};

/** The table's rows: spend Categories as parent-then-children groups, ordered by
 *  `rank` where it has a row and "budgeted first, then by cost" otherwise. */
export function sortRows(categories: CategoryRow[], stats: CategoryStats[], rank?: Map<string, number>): Row[] {
  const byId = new Map(stats.map((s) => [s.categoryId, s]));
  // Income is not a cost to plan against, and its sign would invert every
  // comparison on the screen. A Subcategory carries a copy of its parent's
  // bucket, so a family is never split by this filter.
  const spend = categories.filter((c) => isSpend(c.bucket));

  const of = (c: CategoryRow, depth: 0 | 1): Row => ({
    ...c,
    typical: byId.get(c.id)?.typical ?? 0,
    months: byId.get(c.id)?.months ?? 0,
    depth,
    /* The server partitions its headline with this same predicate. */
    cappedFromAbove: isSubLimit(spend, c),
    hasChildren: childrenOf(spend, c.id).length > 0,
    parentName: parentIn(spend, c)?.name ?? null,
  });

  /* RANKED BY A FIGURE THE ROW SHOWS. Under three months the typical month is
     withheld on screen, and sorting by it anyway put a row first for a number the
     reader is told is not worth printing (Travel led the table on two months).
     Such a row ranks by its own budget instead, or by nothing. */
  const cost = (r: Row) => (r.months >= 3 ? r.typical : (r.budget ?? 0));

  /* Budgeted first, then by what they actually cost — a category with no
     budget and no spending is not something to scroll past. */
  const natural = (a: Row, b: Row) =>
    (b.budget != null ? 1 : 0) - (a.budget != null ? 1 : 0) || cost(b) - cost(a);
  /* ONCE ON SCREEN, A ROW STAYS WHERE IT IS (see `rank` in the view). A row the
     visit has not seen yet goes after the ones it has, in the natural order. */
  const first = (a: Row, b: Row) => {
    const ra = rank?.get(a.id), rb = rank?.get(b.id);
    if (ra != null && rb != null) return ra - rb;
    if (ra != null) return -1;
    if (rb != null) return 1;
    return natural(a, b);
  };

  /* SORTED WITHIN THE TREE RATHER THAN ACROSS IT. Ranking every row by cost
     and then indenting would separate `Coffee` from `Food & drinks` by half a
     table, and the indent would be pointing at nothing. `flatten` puts each
     parent immediately above its own children; the groups are what gets
     reordered, and each parent's children are reordered inside it. */
  const groups: Array<{ parent: Row; children: Row[] }> = [];
  for (const node of flatten(spend)) {
    if (node.depth === 0) groups.push({ parent: of(node.category, 0), children: [] });
    else groups.at(-1)?.children.push(of(node.category, 1));
  }

  return groups
    .sort((a, b) => first(a.parent, b.parent))
    .flatMap((g) => [g.parent, ...g.children.sort(first)]);
}
