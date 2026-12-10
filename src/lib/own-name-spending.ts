import type { Scope } from "@/lib/scope";
import { lastDayOf } from "@/lib/income-links";
import { norm } from "@/lib/text-match";
import type { OwnNameSpend } from "@/lib/own-transfers";

/* ---------------------------------------------------------------------------
   WHICH VARIABLE CATEGORIES HOLD PAYMENTS TO THE OWNER'S OWN NAME, FOR THE ONE
   MONTH /cashflow IS SHOWING.

   ADR-0029 lets a Rule outrank the own-name guess, and that stands: a leg a Rule
   files under a Category is that Category's, not a transfer Khipu could not pair.
   The consequence is that a Category in the Variable Bucket whose Rule catches the
   owner's own name is counted as discretionary spending, and nothing on screen said
   so: a month's "all choice" could include the owner moving their own money.
   Netting is not touched; this only finds what the page should name.

   READ THROUGH THE TRANSACTION LIST'S OWN FILTER (one month, one Bucket) and not by
   walking every transaction the way the netting pass does: the Bucket filter already
   keeps internal moves out, so what comes back is what the month's Variable lines are
   made of, and a page that is about one month should read one month. The owner's name
   is matched in TypeScript, since "every word is the owner's" has no SQL form worth
   keeping in step with `transfers.ts`.

   COUNTED, NOT SUMMED. The rows can be in any currency and the month's figures are in
   the base one; adding raw amounts across them is the number that means nothing and
   looks fine. A count says how much there is to look at without claiming a figure.
--------------------------------------------------------------------------- */

const PAGE = 500;

/**
 * Whether a counterparty is the owner's own name, read the way netting reads it
 * (`ownNameLegsOf` in `transfers.ts`): two or more words, every one of them a word of
 * the owner's name, accents and case ignored. `own-name-spending.test.ts` asks both
 * about the same row, so the two cannot drift apart unnoticed.
 */
export function namesOwner(counterparty: string | null | undefined, ownerName: string): boolean {
  if (!counterparty) return false;
  const owner = new Set(norm(ownerName).split(" ").filter(Boolean));
  const words = norm(counterparty).split(" ").filter(Boolean);
  return owner.size > 0 && words.length >= 2 && words.every((w) => owner.has(w));
}

/**
 * The Variable Categories that hold payments to the owner's own name in `month`
 * (`YYYY-MM`), most payments first. `categoryNames` is id → name, so this does not
 * read the tree a second time. Empty when the owner has no name on file.
 */
export async function ownNameSpending(
  scope: Scope, month: string, categoryNames: ReadonlyMap<string, string>,
): Promise<OwnNameSpend[]> {
  const owner = (await scope.store.users.current())?.name;
  if (!owner || !/^\d{4}-\d{2}$/.test(month)) return [];

  const counts = new Map<string, number>();
  const query = {
    view: "all", q: null, categoryId: null, accountId: null,
    from: `${month}-01`, to: lastDayOf(month), direction: null, kind: null, bucket: "variable",
  } as const;
  for (let offset = 0; ; offset += PAGE) {
    const rows = await scope.store.reports.transactionPage(query, PAGE, offset);
    for (const t of rows) {
      if (t.categoryId && namesOwner(t.counterparty, owner)) {
        counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
      }
    }
    if (rows.length < PAGE) break;
  }

  return [...counts]
    .map(([categoryId, count]) => ({ categoryId, category: categoryNames.get(categoryId) ?? "Uncategorised", count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
}
