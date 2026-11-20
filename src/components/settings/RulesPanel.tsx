"use client";
import { Section } from "@/components/ui/section";
import { CategoriesTable } from "@/components/settings/CategoriesTable";
import { RulesTable, type RuleRow } from "@/components/settings/RulesTable";
import type { CategoryRow } from "@/lib/categories";
import { useDeferredRead } from "@/lib/use-deferred-read";

/* ---------------------------------------------------------------------------
   Categories & rules, and the one figure on it the page refuses to compute.

   WHY THERE IS A PANEL COMPONENT AT ALL. `/settings` renders one panel at a
   time — `SettingsShell` mounts only the reading the hash names — but the page
   FUNCTION had already awaited every panel's data before the browser said which
   one that was. `ruleDrift` walks 150 rules over 10,000 transactions in
   JavaScript, because a pattern is a JavaScript regular expression and
   `src/domain/rules.ts` records why the match cannot move into SQL; khipu-private#188
   measured it at 202 ms of a 350 ms page, paid in full by a reader who opened
   Preferences.

   MOUNTING IS THE SIGNAL THE SERVER DOES NOT HAVE. A hash never reaches the
   server, so "only compute it for the panel that needs it" cannot be decided
   during the render — but this component only exists once the reader has asked
   for this reading, so its own mount is exactly that decision, made in the one
   place that can make it.

   THE TABLES THEMSELVES STILL TAKE THEIR ROWS AS PROPS. Categories and rules
   are 14 ms and 3 ms, they are the substance of the panel rather than a badge
   on it, and a list that arrives after the table would trade a measurable cost
   for a visible flicker. What is deferred here is the one read that is
   expensive AND ornamental until something is wrong.
--------------------------------------------------------------------------- */

export function RulesPanel({
  categories, rules, txCount,
}: {
  categories: CategoryRow[];
  rules: RuleRow[];
  txCount: number;
}) {
  /* THE FIGURE IS RE-READ AFTER EVERY WRITE THE TABLE MAKES, which is what
     `onWrote` is for: `router.refresh()` re-runs the server components and this
     value does not come from one. Re-applying the ruleset to history is a click
     whose entire purpose is to change this number. */
  const { value, error, reload } = useDeferredRead<{ drift: number }>("/internal/rules/drift");

  return (
    <>
      {/* THE GUARANTEE SURVIVED AND THE MECHANISM DID NOT, which is the line
          khipu-private#105 draws: "nothing is lost by accident" is a promise about a
          destructive control and stays; "asks where its history should go and
          shows you exactly what will move before it moves" describes HOW, and
          `ConfirmMerge` does exactly that at the moment it matters — with the
          rows named, which is more than a sentence up here can manage. */}
      <Section
        title="Categories"
        description="Rename, merge or remove a category. Nothing is lost by accident — a delete shows what would move first."
      >
        <CategoriesTable initial={categories} />
      </Section>
      <RulesTable
        rules={rules} txCount={txCount} categories={categories}
        drift={value?.drift ?? null} driftFailed={error} onWrote={reload}
      />
    </>
  );
}
