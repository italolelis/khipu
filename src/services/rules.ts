/* ---------------------------------------------------------------------------
   RULES, AS A SERVICE (khipu-private#246). The body of `app/rules/actions.ts` moved here
   unchanged in behaviour, so the Rules table, the drift hint and an agent's
   HTTP call all reach the same code and the same audit row (ADR-0009).

   THE DELETE PREVIEW IS `deleteRule` WITH `dryRun`, as `deleteAccount`'s is: the
   impact is read inside the write's transaction and the wrapper puts everything
   back. Likewise "save and say what moved": `createRule`, `updateRule` and
   `reapplyRules` return the counts the real call produced, so a dry run answers
   how many transactions a pattern WOULD re-file without re-filing one.

   NO COLUMN SAYS WHICH TOKEN MADE A RULE, AND NONE WAS ADDED. ADR-0011 wants a
   record of which Actor wrote a thing; for a Rule that record is the audit row
   (`createRule`/`updateRule`, target `rule:<id>`, `actorId` the token's id),
   which already survives the rule being edited and is the one list "what did
   this token do" reads. A `created_by` column would be a second copy of it that
   an edit by someone else would have to decide whether to overwrite.

   REFUSALS ARE `OperationRefused`; a rule, category or account that is not the
   owner's is `OperationNotFound`. A rule pointing at ANOTHER USER'S category
   would resolve that user's category name in the delete dialog
   (`src/lib/rules.ts` § ruleImpact), so the ids a write names are looked up
   through this scope first.
--------------------------------------------------------------------------- */
import { refile } from "@/lib/refile";
import { listCategories, upsertCategoryByName } from "@/lib/categories";
import {
  checkPattern, deleteRule as removeRule, listRules as listStored, SEED_RULES,
  ruleDrift as driftOf, ruleImpact, saveRule, type RuleImpact, type Verdict,
} from "@/lib/rules";
import type { StoredRule } from "@/domain/store";
import type { RuleAuthor } from "@/domain/rules";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export const MATCH_FIELDS = ["description", "description only", "counterparty only"] as const;

export type RuleSaved = {
  rule: StoredRule;
  /** Transactions re-filed by the sweep every write runs. */
  recategorised: number;
  /** How many of those the ruleset already owed before this edit. */
  alreadyAdrift: number;
};

/* ---------------------------------- reads --------------------------------- */

/** Every rule, lowest priority number first (the order they apply in). */
export const listRules = defineOperation({
  name: "listRules",
  permission: "khipu.rules.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<StoredRule[]> =>
    [...(await listStored(ctx.scope))].sort((a, b) => a.priority - b.priority || a.id - b.id),
});

/**
 * Is this pattern one the matcher can use? It CONSTRUCTS the pattern and never
 * runs it on a subject, so there is no backtracking to provoke.
 */
export const validateRulePattern = defineOperation({
  name: "validateRulePattern",
  permission: "khipu.rules.read",
  kind: "read",
  run: async (_ctx: Ctx, input: { pattern: string }): Promise<Verdict> => checkPattern(input.pattern),
});

/** How many transactions the ruleset would move if it ran right now. */
export const getRuleDrift = defineOperation({
  name: "getRuleDrift",
  permission: "khipu.rules.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<{ drift: number }> => ({ drift: await driftOf(ctx.scope) }),
});

/** The categories a rule may point at, for the editor's dropdown. */
export const listRuleCategories = defineOperation({
  name: "listRuleCategories",
  permission: "khipu.rules.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void) =>
    (await listCategories(ctx.scope)).map((c) => ({
      id: c.id, name: c.name, bucket: c.bucket, parentId: c.parentId, sortOrder: c.sortOrder,
    })),
});

/**
 * The Categories and rules tab's read: the categories, the rules in the order they
 * apply, and how many transactions there are (the table's "of N" denominator).
 *
 * IT WAS SETTINGS' `rules` PANEL, and moved here with the page (ADR-0038) so
 * `getSettings` stays a read of configuration only. THE RULES ARE SORTED HERE FOR
 * DISPLAY and not in the repository: `src/domain/rules.ts` § list returns INSERTION
 * order on purpose, because `applyRules` sorts by priority itself over twelve
 * thousand rows and an `ORDER BY priority` in the query would look like the
 * guarantee and get that sort deleted. THE DRIFT IS NOT READ HERE, for the reason
 * in `app/(dashboard)/transactions/(tabs)/rules/page.tsx`.
 */
export const getRulesPage = defineOperation({
  name: "getRulesPage",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void) => {
    const [categories, rules, counts] = await Promise.all([
      listCategories(ctx.scope), listStored(ctx.scope), ctx.scope.store.reports.counts(),
    ]);
    return {
      categories,
      /* Priority, then id, as `listRules` above: two rules at one priority keep a stable order. */
      rules: [...rules].sort((a, b) => a.priority - b.priority || a.id - b.id),
      transactionCount: counts.transactions,
    };
  },
});

/* --------------------------------- writes --------------------------------- */

export type RuleFields = {
  pattern: string;
  categoryId: string | null;
  priority: number;
  marksInternal: boolean;
  matchField?: string;
  accountId?: string | null;
  /** `reader` (default) | `model`. See ADR-0031. */
  author?: RuleAuthor;
  confirmed?: boolean;
};

export const AUTHORS = ["reader", "model"] as const;

/** What every write checks before touching anything. */
async function check(ctx: Ctx, d: RuleFields): Promise<void> {
  const v = checkPattern(d.pattern);
  if (!v.ok) throw new OperationRefused(v.reason);
  if (d.matchField !== undefined && !(MATCH_FIELDS as readonly string[]).includes(d.matchField)) {
    throw new OperationRefused(`match_field must be one of: ${MATCH_FIELDS.join(", ")}.`);
  }
  if (d.author !== undefined && !(AUTHORS as readonly string[]).includes(d.author as string)) {
    throw new OperationRefused(`author must be one of: ${AUTHORS.join(", ")}.`);
  }
  if (!Number.isFinite(d.priority)) throw new OperationRefused("A rule needs a numeric priority.");
  if (d.categoryId && !d.marksInternal && !(await ctx.scope.store.categories.find(d.categoryId))) {
    throw new OperationNotFound("No such category.");
  }
  if (d.accountId && !(await ctx.scope.store.accounts.find(d.accountId))) {
    throw new OperationNotFound("No such account.");
  }
}

async function saved(ctx: Ctx, id: number | null, draft: RuleFields): Promise<RuleSaved> {
  const r = await saveRule(ctx.scope, id, draft);
  const recategorised = await refile(ctx.scope);
  const rule = await ctx.scope.store.rules.find(r.id);
  if (!rule) throw new Error(`Rule ${r.id} vanished inside its own transaction.`);
  return { rule, recategorised, alreadyAdrift: r.alreadyAdrift };
}

/** Create a rule, then re-file the history it now covers. */
export const createRule = defineOperation<RuleFields, RuleSaved>({
  name: "createRule",
  permission: "khipu.rules.write",
  kind: "write",
  target: (_i, out) => `rule:${out.rule.id}`,
  run: async (ctx, input) => {
    await check(ctx, input);
    return saved(ctx, null, input);
  },
});

/** Change a rule: the members of `patch` replace the stored ones, the rest stay. */
export const updateRule = defineOperation<{ id: number; patch: Partial<RuleFields> }, RuleSaved>({
  name: "updateRule",
  permission: "khipu.rules.write",
  kind: "write",
  target: (i) => `rule:${i.id}`,
  run: async (ctx, { id, patch }) => {
    const current = await ctx.scope.store.rules.find(id);
    if (!current) throw new OperationNotFound("No such rule.");
    const draft: RuleFields = {
      pattern: patch.pattern ?? current.pattern,
      categoryId: patch.categoryId !== undefined ? patch.categoryId : current.categoryId,
      priority: patch.priority ?? current.priority,
      marksInternal: patch.marksInternal ?? current.marksInternal,
      matchField: patch.matchField ?? current.matchField,
      accountId: patch.accountId !== undefined ? patch.accountId : current.accountId,
      author: patch.author ?? current.author,
      confirmed: patch.confirmed ?? current.confirmed,
    };
    await check(ctx, draft);
    return saved(ctx, id, draft);
  },
});

/**
 * The reader accepts a Rule as it stands (khipu-private#418, ADR-0031). A model's Rule is
 * unconfirmed until the reader acts on it; this is the "it is right" act, and the
 * Rule leaves Needs review. No sweep: confirming changes who vouches for the
 * Rule, not what it matches, so no Transaction moves. An edit that should also
 * confirm goes through `updateRule` with `confirmed: true`. Confirming a Rule that
 * is already confirmed is a no-op, so a double click is not an error.
 */
export const confirmRule = defineOperation<{ id: number }, { rule: StoredRule }>({
  name: "confirmRule",
  permission: "khipu.rules.write",
  kind: "write",
  target: (i) => `rule:${i.id}`,
  run: async (ctx, { id }) => {
    const current = await ctx.scope.store.rules.find(id);
    if (!current) throw new OperationNotFound("No such rule.");
    if (current.confirmed) return { rule: current };
    return { rule: await ctx.scope.store.rules.update(id, { confirmed: true }) };
  },
});

export type RuleDeleted = { impact: RuleImpact; recategorised: number; alreadyAdrift: number };

/**
 * Remove a rule and release what it was filing. With `dryRun` this IS the
 * preview: `impact` is what the rule was the reason for.
 */
export const deleteRule = defineOperation<{ id: number }, RuleDeleted>({
  name: "deleteRule",
  permission: "khipu.rules.write",
  kind: "write",
  target: (i) => `rule:${i.id}`,
  run: async (ctx, { id }) => {
    if (!(await ctx.scope.store.rules.find(id))) throw new OperationNotFound("No such rule.");
    const impact = await ruleImpact(ctx.scope, id);
    const r = await removeRule(ctx.scope, id);
    return { impact, recategorised: await refile(ctx.scope), ...r };
  },
});

/**
 * Bring history back in line with the ruleset: `npm run rules -- apply`, which
 * nobody remembered to run. A hand-set category is never touched.
 */
export const reapplyRules = defineOperation({
  name: "reapplyRules",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  /* Audited whatever the count: a flag's author or a row's Rule can be written with nothing to count. */
  run: async (ctx: Ctx, _input: void): Promise<{ recategorised: number }> => ({
    recategorised: await refile(ctx.scope),
  }),
});

/* ------------------------------ the command line --------------------------- */

/**
 * Install the starter set, skipping any pattern already present: `npm run rules
 * -- seed`. The existence check is one `list()` read whole, not a query per
 * pattern — rules grow by human effort, so the set is small by construction.
 * No sweep: a starter rule files what comes next, and `reapplyRules` is the
 * explicit way to re-derive history.
 */
export const seedStarterRules = defineOperation({
  name: "seedStarterRules",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  changed: (out: { added: number }) => out.added > 0,
  run: async (ctx: Ctx, _input: void): Promise<{ added: number; alreadyPresent: number }> => {
    const existing = new Set((await ctx.scope.store.rules.list()).map((r) => r.pattern));
    let added = 0;
    for (const r of SEED_RULES) {
      if (existing.has(r.pattern)) continue;
      const categoryId = r.category
        ? (await upsertCategoryByName(ctx.scope, r.category, r.bucket ?? "variable")).id
        : null;
      await ctx.scope.store.rules.create({
        pattern: r.pattern, matchField: "description", categoryId,
        marksInternal: r.marksInternal ?? false, priority: r.priority ?? 100, note: r.note,
      });
      added++;
    }
    return { added, alreadyPresent: SEED_RULES.length - added };
  },
});

/**
 * A rule by Category NAME, creating the Category if there is none: `npm run
 * rules -- add`. Through `upsertCategoryByName`, never a bucket rewrite, because
 * a Category's children carry a copy of its bucket and restating one from
 * outside the app would leave them on the old one. NO SWEEP, unlike `createRule`,
 * which is what the screen uses; the command line has always left re-filing to
 * `reapplyRules`, and adding behaviour to a script is not what moving it is for.
 */
export const addRuleByCategoryName = defineOperation({
  name: "addRuleByCategoryName",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  run: async (
    ctx: Ctx, input: { pattern: string; category: string; bucket: string },
  ): Promise<{ category: string; bucket: string }> => {
    const categoryId = (await upsertCategoryByName(ctx.scope, input.category, input.bucket)).id;
    await ctx.scope.store.rules.create({
      pattern: input.pattern, categoryId, matchField: "description", priority: 50,
    });
    return { category: input.category, bucket: input.bucket };
  },
});
