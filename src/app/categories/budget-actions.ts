"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import type { CheckedBudget } from "@/lib/ai/validate";
import {
  acceptBudgets as accept, clearBudget, getBudgets, requestBudgetPlan, setBudget, suggestBudgets as suggest,
  type BudgetPlanResult,
} from "@/services/budgets";
import { awaitJobResult } from "@/services/ai";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE BUDGET ACTIONS, A CALLER OF THE SERVICE SINCE khipu-private#252 (ADR-0009). Each one
   resolves the session, calls an Operation in `src/services/budgets.ts` and
   shapes the answer for the form. The refusals and the model call live there, so
   the API and a unit test reach what the screen does.

   `currentScope()` IS CALLED IN EACH BODY, because `server-action-scope.test.ts`
   looks for it there.

   THE AI PLAN IS A JOB NOW, waited for in this process so the button still
   behaves as one click. The model only proposes: nothing is saved until
   `acceptBudgets`, which takes explicit ids and never "apply all".
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string } | { ok: false; message: string };

const fail = (e: unknown): Result => {
  if (e instanceof OperationRefused || e instanceof OperationNotFound) return { ok: false, message: e.message };
  return {
    ok: false,
    message: e instanceof Error ? e.message : "Something went wrong. Nothing was changed.",
  };
};

const paths = () => {
  revalidatePath("/");
  revalidatePath("/settings");
  revalidatePath("/transactions");
};

/** An empty box, zero or a non-number takes the budget off, as it always did on the page. */
export async function saveBudget(categoryId: string, monthly: number | null): Promise<Result> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    if (monthly === null || !Number.isFinite(monthly) || monthly <= 0) {
      await clearBudget(ctx, { categoryId });
      paths();
      return { ok: true, message: "Budget removed." };
    }
    await setBudget(ctx, { categoryId, monthly });
    paths();
    return { ok: true, message: "Budget saved." };
  } catch (e) { return fail(e); }
}

/** Suggested budgets from a trimmed mean of what actually happened. */
export async function suggestBudgets() {
  return (await suggest(sessionContext(await currentScope()), undefined)).suggestions;
}

export async function budgetOverview() {
  const { summary, stats } = await getBudgets(sessionContext(await currentScope()), undefined);
  return { summary, stats };
}

/** Ask a model for a budget plan. Nothing is saved; the result is a proposal accepted row by row. */
export async function aiProposeBudgets(): Promise<
  | { ok: true; headline: string; checked: CheckedBudget[]; planFlags: string[]; model: string; cost: number }
  | { ok: false; message: string }
> {
  const scope = await currentScope();
  const ctx = sessionContext(scope);
  try {
    const job = await requestBudgetPlan(ctx, undefined);
    const r = await awaitJobResult<BudgetPlanResult>(ctx, job);
    return {
      ok: true, headline: r.headline, checked: r.budgetProposals, planFlags: r.planFlags,
      model: r.model, cost: r.costUsd,
    };
  } catch (e) { return { ok: false, message: fail(e).message }; }
}

/** Accept a set of proposed budgets. Explicit ids only — never "apply all" server-side. */
export async function acceptBudgets(
  rows: Array<{ categoryId: string; monthly: number }>,
): Promise<Result> {
  const scope = await currentScope();
  try {
    const r = await accept(sessionContext(scope), { picks: rows });
    paths();
    const n = r.saved + r.removed;
    return { ok: true, message: `${n} budget${n === 1 ? "" : "s"} saved.` };
  } catch (e) { return fail(e); }
}
