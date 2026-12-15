/* ---------------------------------------------------------------------------
   BUDGETS, AS A SERVICE (khipu-private#252). `app/categories/budget-actions.ts`, the Budget
   page and the API reach the same Operations, so what a plan "leaves over" and
   which budgets cannot be met are one definition on the screen and for an agent.

   `getBudgets` RETURNS THE DOMAIN, NOT THE WIRE, as `getNetWorth` does: the
   summary (`budgetSummary`, income minus budgeted, with the contradictions the
   sub-limits make), the Category tree, the observed stats and the budgets the
   committed charges already exceed. Whether a figure is KNOWN or WITHHELD is
   the handler's decision about what to say.

   A BUDGET IS AN AMOUNT ABOVE ZERO, and removing one is its own Operation.
   `lib/categories.setBudget` collapses null, NaN and zero into "take it off
   file"; that stays true for the page (`saveBudget` there maps an empty box to
   a removal), but on the wire "set it to 0" and "delete it" would be two
   spellings of one act, so the API has one of each and `setBudget` here refuses
   a figure it could not defend as a budget.

   THE MODEL STILL ONLY PROPOSES. `requestBudgetPlan` is a job (a model call
   takes tens of seconds, and a client that retries a timeout would bill the
   owner twice; ADR-0009) and its result is the validated proposals. The only
   write is the `ai_calls` metering row. Budgets land in `acceptBudgets`, with
   the figures the reader chose, which re-checks the Categories rather than
   trusting what arrives. It has never been "apply all" server-side.

   PERMISSIONS.
     - `khipu.budgets.read` / `.write` for the budgets themselves.
     - `requestBudgetPlan` is `khipu.ai.write` (it spends the owner's money and
       sends category totals, income and the profile brief to a third party) and
       ALSO needs `khipu.budgets.read`, `khipu.transactions.read` and
       `khipu.categories.read`, because the result carries what the spend was.
       `acceptBudgets` is guarded by what it CHANGES, `khipu.budgets.write`,
       never by `ai.write`, so the AI permission is no back door to budgets.
     - `suggestBudgets` is a deterministic read from spending history, so it
       needs `khipu.transactions.read` too: a token that cannot read what was
       spent must not learn it through a "suggestion".
--------------------------------------------------------------------------- */
import {
  budgetPrefill, budgetSummary, categoryStats, listCategories, proposeBudgets, setBudget as storeBudget,
} from "@/lib/categories";
import { getAiConfig, recordCall } from "@/lib/ai/config";
import { proposeBudgetPlan } from "@/lib/ai/tasks";
import { validateBudgetPlan, type CheckedBudget } from "@/lib/ai/validate";
import { budgetsUnderPressure } from "@/lib/planning";
import { getProfile, profileBrief } from "@/lib/profile";
import { hasCredentials } from "@/lib/sources/credentials";
import { TYPICAL_MIN_MONTHS } from "@/lib/budget-limits";
import type { Scope } from "@/lib/scope";
import { defineJobOperation } from "./jobs";
import { apiKeyOf, guarded } from "./ai";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, type Ctx, type Permission,
} from "./operation";

export const BUDGET_JOB_KIND = "ai-budgets";

export type BudgetsData = {
  summary: Awaited<ReturnType<typeof budgetSummary>>;
  categories: Awaited<ReturnType<typeof listCategories>>;
  stats: Awaited<ReturnType<typeof categoryStats>>;
  pressure: Awaited<ReturnType<typeof budgetsUnderPressure>>;
  /** Each Category's 12-month average, or why there is none. Offered, never written (khipu-private#422). */
  prefill: Awaited<ReturnType<typeof budgetPrefill>>;
  /** Whether a model key is stored, so the screen knows whether to offer the AI plan. */
  aiConnected: boolean;
};

const SPEND_READS: readonly Permission[] = ["khipu.transactions.read"];

/** The plan, what it is measured against, and the budgets the committed charges already break. */
export const getBudgets = defineOperation({
  name: "getBudgets",
  permission: "khipu.budgets.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<BudgetsData> => {
    /* WHAT WAS SPENT, so what reads it is needed (F-fda9143376): the summary's observed income and
       typical spend, the per-category history and the prefill are all derived from Transactions,
       and `suggestBudgets` below refuses a token that cannot read them for the same reason. */
    for (const p of SPEND_READS) assertMay(ctx, "getBudgets", p);
    return {
      summary: await budgetSummary(ctx.scope),
      categories: await listCategories(ctx.scope),
      stats: await categoryStats(ctx.scope),
      pressure: await budgetsUnderPressure(ctx.scope),
      prefill: await budgetPrefill(ctx.scope),
      aiConnected: await hasCredentials(ctx.scope, "openrouter"),
    };
  },
});

export type BudgetSuggestion = { categoryId: string; name: string; monthly: number; months: number };

/** The suggestions with the currency they are in, so no amount travels without one. */
export type BudgetSuggestions = { currency: string; suggestions: BudgetSuggestion[] };

/** Average closed-month spending, rounded to 5, nesting inside parents. Not saved. */
export const suggestBudgets = defineOperation({
  name: "suggestBudgets",
  permission: "khipu.budgets.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<BudgetSuggestions> => {
    for (const p of SPEND_READS) assertMay(ctx, "suggestBudgets", p);
    const [suggestions, profile] = await Promise.all([proposeBudgets(ctx.scope), getProfile(ctx.scope)]);
    return { currency: profile.currency, suggestions };
  },
});

/** A category of this user's, or `OperationNotFound`: not found, or not yours, with no way to tell. */
async function owned(ctx: Ctx, categoryId: string): Promise<void> {
  if (!(await ctx.scope.store.categories.find(categoryId))) throw new OperationNotFound("No such category.");
}

const positive = (n: number) => typeof n === "number" && Number.isFinite(n) && n > 0;

/** Give a Category a monthly budget, replacing the one it had. */
export const setBudget = defineOperation<
  { categoryId: string; monthly: number }, { categoryId: string; monthly: number; currency: string }
>({
  name: "setBudget",
  permission: "khipu.budgets.write",
  kind: "write",
  target: (i) => `budget:${i.categoryId}`,
  run: async (ctx, { categoryId, monthly }) => {
    if (!positive(monthly)) {
      throw new OperationRefused("A budget is an amount above zero. To take one off, remove it.");
    }
    await owned(ctx, categoryId);
    await storeBudget(ctx.scope, categoryId, monthly);
    return { categoryId, monthly, currency: (await getProfile(ctx.scope)).currency };
  },
});

/** Take a Category's budget off file. Removing one that is not there is not an error. */
export const clearBudget = defineOperation<{ categoryId: string }, { categoryId: string; removed: boolean }>({
  name: "clearBudget",
  permission: "khipu.budgets.write",
  kind: "write",
  target: (i) => `budget:${i.categoryId}`,
  changed: (out) => out.removed,
  run: async (ctx, { categoryId }) => {
    await owned(ctx, categoryId);
    const had = (await ctx.scope.store.reports.budgetLines()).some((b) => b.categoryId === categoryId);
    if (had) await storeBudget(ctx.scope, categoryId, null);
    return { categoryId, removed: had };
  },
});

export type BudgetPick = { categoryId: string; monthly: number };

/**
 * Save the budgets the reader accepted, all or none. A figure of 0 takes that
 * Category's budget off file, as it always has on the page; a negative or
 * non-finite one is refused rather than quietly collapsed to a removal.
 */
export const acceptBudgets = defineOperation<{ picks: BudgetPick[] }, { saved: number; removed: number }>({
  name: "acceptBudgets",
  permission: "khipu.budgets.write",
  kind: "write",
  target: () => "budgets",
  changed: (out) => out.saved + out.removed > 0,
  run: async (ctx, { picks }) => {
    if (!picks.length) throw new OperationRefused("Choose at least one budget.");
    const seen = new Set<string>();
    for (const p of picks) {
      if (typeof p.monthly !== "number" || !Number.isFinite(p.monthly) || p.monthly < 0) {
        throw new OperationRefused("A budget is an amount of zero or more.");
      }
      if (seen.has(p.categoryId)) throw new OperationRefused("A category is named twice.");
      seen.add(p.categoryId);
      await owned(ctx, p.categoryId);
    }
    let saved = 0, removed = 0;
    for (const p of picks) {
      await storeBudget(ctx.scope, p.categoryId, p.monthly);
      if (p.monthly > 0) saved++; else removed++;
    }
    return { saved, removed };
  },
});

/* ------------------------------ the AI plan ------------------------------- */

export type BudgetPlanResult = {
  headline: string;
  budgetProposals: CheckedBudget[];
  planFlags: string[];
  model: string;
  costUsd: number;
};

/** What the model is shown, or the refusal that says why there is nothing to show. */
async function planInputs(scope: Scope) {
  const summary = await budgetSummary(scope);
  const stats = (await categoryStats(scope)).filter((c) => c.months >= TYPICAL_MIN_MONTHS);
  if (!stats.length) throw new OperationRefused("Not enough categorised history yet to propose anything.");
  if (summary.expectedIncome <= 0) {
    throw new OperationRefused("No income found, so there is nothing to budget against.");
  }
  return { summary, stats };
}

async function planWork(scope: Scope): Promise<{ message: string; result: BudgetPlanResult }> {
  const apiKey = await apiKeyOf(scope);
  const { summary, stats } = await planInputs(scope);
  const cfg = await getAiConfig(scope);
  const r = await proposeBudgetPlan({
    apiKey, models: cfg.adviseModels, stats,
    income: summary.expectedIncome, currency: summary.currency,
    targetSavingsRate: summary.targetSavingsRate,
    profileBrief: profileBrief(await getProfile(scope)),
  });
  await recordCall(scope, "advise", r, stats.length);

  /* Checked against the same figures the model was given: a category it invented
     is dropped, a figure outside the observed range is flagged, and whether the
     plan fits the income is computed here and not taken on trust. */
  const { checked, planFlags } = validateBudgetPlan(r.proposals, stats, {
    income: summary.expectedIncome, targetSavingsRate: summary.targetSavingsRate,
  });
  return {
    message: `${checked.length} budget${checked.length === 1 ? "" : "s"} proposed.`,
    result: { headline: r.headline, budgetProposals: checked, planFlags, model: r.model, costUsd: r.costUsd },
  };
}

/** Ask the model for a budget plan. Nothing is saved; the proposals are the job's result. */
export const requestBudgetPlan = guarded(
  defineJobOperation<void>({
    name: "requestBudgetPlan",
    permission: "khipu.ai.write",
    jobKind: BUDGET_JOB_KIND,
    phase: "Asking the model for a budget plan…",
    work: (scope) => planWork(scope),
  }),
  ["khipu.budgets.read", "khipu.transactions.read", "khipu.categories.read"],
  async (ctx) => { await apiKeyOf(ctx.scope); await planInputs(ctx.scope); },
);
