import { bucketLabel } from "@/lib/buckets";
import { flatten, pathLabel } from "@/lib/category-tree";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Choosing a Category, in one place.

   SIX HAND-ROLLED SELECTS, each mapping the category list into `<option>`s and
   each free to drift. Two of them had already: one calls the empty choice
   "— uncategorised —" and another "Uncategorised", and only one groups by
   Bucket. None of that mattered while a Category was a flat list of names.

   SIX, NOT THE FIVE khipu-private#70 COUNTED. The sixth is the merge dialog's "Reassign to"
   in `settings/CategoriesTable`, which asks where a deleted category's history
   should land — undeniably choosing a Category, and the one khipu-private#73 has to change,
   since merging a parent must say what becomes of its children. khipu-private#69's own text
   says six. A prefactor that misses a surface is worse than no prefactor: it
   leaves one caller behind while reading as though it did not.

   IT IS ABOUT TO MATTER. A Category is gaining a parent, so every one of those
   six would need the same tree flattened into the same options — six times, and
   subtly differently in at least one. This component exists so that lands once.
   It is a prefactor: nothing a reader can see changes here.

   AND IT NOW HAS (khipu-private#72). A Subcategory is an ordinary option in the same list,
   labelled `Food & drinks › Coffee`, sitting directly under its parent.

   ONE LIST AND ONE CLICK, NOT A CASCADE. Choosing the Parent category and then
   choosing the Subcategory is two controls and two decisions, and the
   transactions table renders this one once per visible row — so a cascade
   doubles the cost of the single most repeated action in the app. It also asks
   the reader to know where a Category lives before they can file into it, when
   the reason they opened the list is that they do not.

   THE PARENT STAYS SELECTABLE. GLOSSARY.md § How spending is filed: "Being a
   parent adds children; it does not stop it being a place money goes." Filing
   something as food without saying which kind is an answer. Removing the parent
   would also turn every Transaction already filed on it into a value this
   control cannot show — the `stray` failure again, arriving by another door.

   WHAT A NATIVE `<select>` CAN SEARCH, AND WHAT IT CANNOT. This is a gap, it is
   not closed here, and it is written down rather than left for someone to
   discover. Typeahead in a `<select>` matches an option's LEADING text only. So
   `Food & drinks › Coffee` is reached by typing the parent's name — which is
   the acceptance criterion "typing a parent's name finds the parent and its
   children", and putting the parent first in the label is what buys it. Typing
   "Coffee" reaches nothing. Reversing the label to `Coffee — Food & drinks`
   trades one criterion for the other and no ordering satisfies both, because
   only one of the two names can lead.

   BOTH AT ONCE NEEDS A FILTERING COMBOBOX, and that was considered and refused
   here. A combobox is an `<input>` over a listbox: it would replace the element
   whose options, `optgroup`s, chosen value and merged class string are pinned
   surface by surface in `category-picker.test.tsx` as the evidence that nothing
   a reader can see changed in khipu-private#70. Trading that evidence away is not this
   ticket's to trade, and doing it quietly under a ticket about labelling would
   be worse. It is also a bigger change than it looks: six call sites, a
   keyboard model, and an accessible name the row picker does not yet have.

   THE OPTION LIST IS A PURE FUNCTION, separately, because ordering and the
   escape hatch are worth asserting without a `<select>` in the way. The
   rendering is asserted too, as markup, in `components/__tests__` — four of the
   six surfaces are pinned there option by option and class by class, which is
   what makes "nothing changes" a claim rather than a hope. The two that are not
   are the ones no server render can reach: the split dialog opens on a loading
   state and fetches its parts in an effect, and the merge dialog's picker
   appears only after a click and an impact query. Both have their props
   asserted directly instead, and `design-system.test.ts` greps for a seventh.

   WHAT STAYS THE CALLER'S. Which Categories are eligible — the transactions
   table shows income categories against a positive amount and spending ones
   against a negative, and that rule belongs to the row, not here. This renders
   what it is handed.

   NOT IN `ui/`, AND THE TIER RULE IS THE REASON. AGENTS.md § The component
   tiers: "`ui/` may not know about this application." This knows what a Bucket
   is and imports the registry to label one, so it cannot live there — and it
   cannot live in `transactions/` or `subscriptions/` either, because feature
   folders may not import each other. `src/components/` is where a shared
   app-aware component goes; `PeriodFilter` and `StatusBar` are already here.

   THE RULE DIALOG IS NOT ONE OF THE SIX, deliberately. It takes a Category by
   NAME, in a free-text input over a `<datalist>`, because it may name one that
   does not exist yet — a different question from choosing among what does.
   When a Category gains a parent that input needs an answer of its own; it will
   not get one from here by accident, which is why it is written down.
--------------------------------------------------------------------------- */

/**
 * What this needs of a Category, and no more.
 *
 * `bucket` IS A STRING AND SHOULD BE `Bucket`. It is not, because every caller
 * hands over a row whose own type says `string` — `CategoryRow`, and the two
 * `Cat` types beside it — and those are shaped by what SQLite returns. Tightening
 * here means tightening those, which means a cast at the database boundary: a
 * real change to the query layer under a ticket whose last acceptance criterion
 * is "no change to any server action, query or schema". Left deliberately, and
 * `grouped()` below is written so the literals live in one place until then.
 */
export type PickableCategory = {
  id: string;
  name: string;
  bucket: string;
  /**
   * The Parent category, or null. See `lib/category-tree.ts` for the rules.
   *
   * OPTIONAL, WHICH IS NOT THE SAME AS SLOPPY. `CategoryRow` declares it and
   * always has it; the three local `Cat`/`Category` shapes beside it declare it
   * now too. Left optional so that a caller narrowing a list down to a handful
   * of literals — which every test fixture and the settings screen's own merge
   * dialog effectively do — does not have to write `parentId: null` on each one
   * to say the thing the absence already says. Absent and null are normalised
   * to the same thing before the tree ever sees them, and a test asserts the
   * two render byte-identical markup.
   */
  parentId?: string | null;
  /**
   * The reader's arrangement, where the caller has one.
   *
   * DECLARED BECAUSE IT IS READ, not because it is required. `flatten` honours
   * a `sortOrder` when a row carries one and falls back to the position the
   * caller handed the row in — so a `CategoryRow` out of `listCategories` keeps
   * the reader's arrangement, and a narrowed `Cat` with no such field keeps the
   * order of the array. Leaving it undeclared would have made a field this
   * component's behaviour depends on invisible to anyone reading the type.
   */
  sortOrder?: number;
};

/** One entry in the rendered list. `group` puts it under an `optgroup`. */
export type CategoryOption = { value: string; label: string; group?: string };

/**
 * An option the caller writes rather than one built from a Category — the
 * leading ones, and the stray. One type, because they are one shape and
 * spelling it out at each use is how the two drift apart.
 *
 * THE LEADING ONES ARE A LIST RATHER THAN A LABEL, because the filter needs
 * two — "Any category" and "Uncategorised" are different answers there, where
 * everywhere else there is only one. Modelling that as a boolean would have
 * left the filter as the one surface that could not use this.
 */
export type SuppliedOption = { value: string; label: string };

/**
 * Which options a picker shows, in order.
 *
 * `stray` IS THE CURRENT VALUE WHEN IT IS NOT IN THE LIST, and dropping it is
 * how a control silently blanks the row it belongs to: the transactions table
 * narrows Categories by the sign of the amount, so a refund filed against a
 * spending Category would find its own value missing and write an empty one the
 * next time anybody touched the control.
 */
export function categoryOptions({
  categories, leading = [], groupByBucket = false, stray = null,
}: {
  categories: PickableCategory[];
  leading?: SuppliedOption[];
  groupByBucket?: boolean;
  stray?: SuppliedOption | null;
}): CategoryOption[] {
  const rows = nested(categories);

  const body: CategoryOption[] = groupByBucket ? grouped(rows) : byParent(rows);

  const alreadyListed = new Set([
    ...leading.map((o) => o.value),
    ...categories.map((c) => c.id),
  ]);

  return [
    ...leading,
    ...body,
    ...(stray && !alreadyListed.has(stray.value) ? [stray] : []),
  ];
}

/** A Category and the words it is offered under. */
type Listed = { category: PickableCategory; label: string };

/**
 * A family under one heading, each member named as itself.
 *
 * THE POINT OF khipu-private#86, AND IT TURNS ON WHERE THE PARENT'S NAME GOES. A child was
 * labelled `Food & drinks › Coffee`, and a native `<select>`'s typeahead
 * matches an option's LEADING text — so typing "Coffee" found nothing.
 * Reversing to `Coffee — Food & drinks` fixed that and broke the other half,
 * because only one of the two names can lead.
 *
 * AN `<optgroup>` MOVES THE PARENT OUT OF THE LABEL ENTIRELY. It is a heading
 * over the family, so the child's option text is its own name and typeahead
 * reaches it; the parent is still named, once, above rather than in front; and
 * it is still an option of its own inside its own heading, because "food, and I
 * have not said which kind" stays a first-class answer.
 *
 * THE CHEAP ANSWER, AND THAT IS THE ARGUMENT FOR IT. khipu-private#86 assumed a combobox —
 * an `<input>` over a listbox — which would have been the repository's first,
 * with a keyboard model, focus management and an ARIA surface all written from
 * scratch, and would have cost the OS picker on mobile for the most-used screen
 * in the app. This is a platform control doing what platform controls do.
 *
 * A CHILDLESS CATEGORY GETS NO HEADING. A group of one is furniture, and every
 * database that has never used the feature is entirely this case.
 */
function byParent(rows: Listed[]): CategoryOption[] {
  const hasChildren = new Set(
    rows.map((r) => r.category.parentId).filter((id): id is string => Boolean(id)),
  );

  return rows.map((r) => {
    const family = r.category.parentId ?? r.category.id;
    const head = rows.find((x) => x.category.id === family)?.category;
    /* Grouped only where a family exists: a parent with children, or a child
       whose parent is in this list. A child whose parent was narrowed away is
       offered under its own name and no heading — `nested` already labels it
       that way, for the same reason. */
    return hasChildren.has(family) && head
      ? { value: r.category.id, label: r.category.name, group: head.name }
      : { value: r.category.id, label: r.label };
  });
}

/**
 * The caller's list with each Parent category's children pulled in behind it,
 * every Subcategory named after its parent.
 *
 * THROUGH `lib/category-tree` AND NOT A NESTING OF ITS OWN. Eight surfaces are
 * asking the same question in eight worktrees; a second answer written here is
 * precisely what that module exists to prevent, and the first draft of this
 * ticket was about to write one. `flatten` keeps parents in the reader's order
 * with each parent's children behind it, and `pathLabel` is where
 * `Food & drinks › Coffee` is spelled — so the wording a picker shows and the
 * wording the Sankey shows cannot drift apart.
 *
 * `parentId` IS NORMALISED FIRST because the tree requires the field and this
 * component does not: absent and null are one answer, and `?? null` is where
 * they become one. The alternative was making every caller and every fixture
 * write `parentId: null` on rows that have never had a parent, which is a lot
 * of noise to say nothing.
 *
 * A CHILD WHOSE PARENT IS NOT IN THE LIST IS OFFERED UNDER ITS OWN NAME. That
 * is `parentIn`'s rule and it is load-bearing here: callers narrow — the row
 * picker by the sign of the amount, the merge dialog by what is being merged
 * away — so a parent can be missing while its child is not. Dropping the child
 * would take a Category out of the control; labelling it after a parent the
 * reader cannot see would name something that is not on the screen.
 */
function nested(categories: PickableCategory[]): Listed[] {
  const rows = categories.map((c) => ({ ...c, parentId: c.parentId ?? null }));
  return flatten(rows).map(({ category }) => ({
    category, label: pathLabel(rows, category.id),
  }));
}

/**
 * Grouped by Bucket, with everything else last.
 *
 * TWENTY IN ONE FLAT LIST IS A LIST NOBODY READS TO THE BOTTOM OF — the
 * subscriptions form's own reason, kept verbatim. Its trailing group is called
 * "Already set" rather than "Other", which reads oddly and is preserved anyway:
 * this is a prefactor, and renaming it would be a visible change smuggled in
 * under one that promises none.
 *
 * A SUBCATEGORY CANNOT BE SEPARATED FROM ITS PARENT BY THIS, and that is a
 * property of the model rather than of the code below: a Subcategory carries a
 * copy of its parent's Bucket and cannot override it, so the two always fall
 * into the same group and the nesting survives the regrouping intact.
 */
function grouped(rows: Listed[]): CategoryOption[] {
  return [
    ...OWN_GROUP.flatMap((b) => rows.filter((r) => r.category.bucket === b)
      .map((r) => ({ value: r.category.id, label: r.label, group: bucketLabel(b) }))),
    ...rows.filter((r) => !OWN_GROUP.includes(r.category.bucket))
      .map((r) => ({ value: r.category.id, label: r.label, group: "Already set" })),
  ];
}

/**
 * The Buckets that get a heading of their own. Everything else falls into
 * "Already set".
 *
 * NOT `SPEND_BUCKETS`, and the difference is `invest`. The registry's spending
 * list is fixed, variable AND invest, but the only picker that groups is the
 * subscriptions form, which offers investment categories solely because one was
 * already saved — so `invest` belongs under "Already set" there. Deriving this
 * from the registry would read better and would move a group.
 *
 * SAID ONCE, because it was said three times in the markup this replaces, and
 * lib/buckets.ts's own header is about what happens then: "A list that must be
 * extended in six places will be extended in five."
 */
const OWN_GROUP = ["fixed", "variable"];

export function CategoryPicker({
  value, onChange, categories, leading = [], groupByBucket, stray,
  disabled, className, label,
}: {
  /** The chosen Category's id, or one of the leading values. */
  value: string;
  onChange: (value: string) => void;
  /** Already narrowed by whatever rule the caller has. */
  categories: PickableCategory[];
  leading?: SuppliedOption[];
  groupByBucket?: boolean;
  stray?: SuppliedOption | null;
  disabled?: boolean;
  className?: string;
  /** Accessible name, where no visible `<label>` wraps the control. */
  label?: string;
}) {
  const options = categoryOptions({ categories, leading, groupByBucket, stray });

  /* Rendered in order, and an `optgroup` opens whenever the group changes.
     Building the groups as nested arrays would put the ungrouped leading
     options and the grouped body into two shapes the caller has to know about. */
  const out: React.ReactNode[] = [];
  let openGroup: string | undefined;
  let bucket: React.ReactNode[] = [];
  const flush = () => {
    if (openGroup !== undefined && bucket.length) {
      out.push(<optgroup key={`g-${openGroup}-${out.length}`} label={openGroup}>{bucket}</optgroup>);
    } else {
      out.push(...bucket);
    }
    bucket = [];
  };
  for (const o of options) {
    if (o.group !== openGroup) { flush(); openGroup = o.group; }
    bucket.push(<option key={o.value} value={o.value}>{o.label}</option>);
  }
  flush();

  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      data-slot="category-picker"
      onChange={(e) => onChange(e.target.value)}
      className={cn("rounded-lg border border-border bg-background", className)}
    >
      {out}
    </select>
  );
}
