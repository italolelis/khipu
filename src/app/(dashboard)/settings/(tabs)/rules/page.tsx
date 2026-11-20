import { SettingsShell } from "@/components/settings/SettingsShell";
import { Page, PageTitle } from "@/components/ui/page";
import { RulesPanel } from "@/components/settings/RulesPanel";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Settings → Categories & rules. The categories, the rules and one count.

   THE DRIFT FIGURE IS NOT READ HERE. It is the count of transactions the ruleset
   WOULD move if it ran now; `src/lib/rules.ts` § ruleDrift argues it must be read
   BEFORE any write so `saveRule` can tell this edit's doing from what the ruleset
   had been owed, and it was once the most expensive thing on the page (202 ms).
   `RulesPanel` asks `/internal/rules/drift` for it when it mounts.
--------------------------------------------------------------------------- */

export default async function SettingsRulesPage() {
  const { categories, rules, transactionCount } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "rules" }), "rules");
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

  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <SettingsShell panel="rules" hint={`${categories.length} · ${rules.length}`}>
        <RulesPanel categories={categories} rules={ruleRows} txCount={transactionCount} />
      </SettingsShell>
    </Page>
  );
}
