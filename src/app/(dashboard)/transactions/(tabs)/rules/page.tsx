import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { RulesPanel } from "@/components/settings/RulesPanel";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getRulesPage } from "@/services/rules";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Transactions → Categories & rules. The categories, the rules and one count.

   IT WAS SETTINGS' SECOND PANEL AND MOVED HERE (ADR-0038). A Rule is how the
   Review queue gets emptied, so it lives one tab from the queue and the rows it
   filed; Settings is configuration only (ADR-0001). `/settings/rules` redirects
   here through `MOVED_ROUTES`, with the reader's query, so no page keeps the old
   path alive.

   IT LEADS WITH A FIGURE NOW, and Settings' title did not carry over. The page was
   on `TITLE_ROUTES` as configuration that reports nothing; under Transactions it is
   one reading of a section whose other tabs each open with a count, and a count of
   rules is a fact the page has all along (so no withheld state: none is a count of
   nothing, not a dash). The note names what is waiting on the reader, the model's
   Rules they have not confirmed, because that is the one thing here that moves
   what Transactions are filed under without anyone having looked.

   THE DRIFT FIGURE IS NOT READ HERE. It is the count of transactions the ruleset
   WOULD move if it ran now; `src/lib/rules.ts` § ruleDrift argues it must be read
   BEFORE any write so `saveRule` can tell this edit's doing from what the ruleset
   had been owed, and it was once the most expensive thing on the page (202 ms).
   `RulesPanel` asks `/internal/rules/drift` for it when it mounts, and
   `settings-cost.test.ts` still reads this page for the import.
--------------------------------------------------------------------------- */

export default async function TransactionsRulesPage() {
  const { categories, rules, transactionCount } = await getRulesPage(
    sessionContext(await currentScope()), undefined);
  /* THE SAME ROWS THE TABLE DRAWS, rather than a second read of the same table. */
  const cats = new Map(categories.map((c) => [c.id, c]));
  const ruleRows = rules.map((r) => ({
    id: r.id, priority: r.priority, pattern: r.pattern, marksInternal: r.marksInternal,
    author: r.author, confirmed: r.confirmed,
    /* THE ID AS WELL AS THE NAME, now that a rule can be edited here: the name
       is what the table prints and the id is what the editor's picker needs. */
    categoryId: r.categoryId,
    category: r.categoryId ? cats.get(r.categoryId)?.name ?? null : null,
    bucket: r.categoryId ? cats.get(r.categoryId)?.bucket ?? null : null,
  }));
  const unconfirmed = ruleRows.filter((r) => r.author === "model" && !r.confirmed).length;
  const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  return (
    <Page
      hero={
        <Hero
          label="Rules"
          value={ruleRows.length.toLocaleString()}
          note={[
            plural(categories.length, "category", "categories"),
            unconfirmed > 0 && `${plural(unconfirmed, "rule", "rules")} written by the model to confirm`,
          ].filter(Boolean).join(" · ")}
        />
      }
    >
      <RulesPanel categories={categories} rules={ruleRows} txCount={transactionCount} />
    </Page>
  );
}
