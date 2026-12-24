/* ---------------------------------------------------------------------------
   THE WORDS OF THE WORK EXPENSE ASSIST (#62), apart from the component so a test
   reads exactly what a reader reads. The Assist must state, BEFORE it is pressed,
   how many purchases go to a model, what of them, about what it costs and that it
   writes proposals only. It says nothing of money coming back, savings or tax due
   (ADR-0036): the proposal is about what a purchase IS.
--------------------------------------------------------------------------- */

import type { WorkExpenseProposalPlan } from "@/services/work-expense-proposals";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** "about $0.02", never a bare number, and never less than a cent claimed as zero. */
export function costText(usd: number | null): string {
  if (usd === null) return "nothing";
  if (usd < 0.01) return "under 1 cent";
  return `about $${usd.toFixed(2)}`;
}

/** What pressing it does, in the Assist's own sentence. Exported so a test reads the words a reader reads. */
export function promiseOf(plan: WorkExpenseProposalPlan): string {
  if (plan.sending === 0) return `Nothing in ${plan.year} is left to look through.`;
  const batches = `${plan.batches} ${plural(plan.batches, "batch", "batches")}`;
  const more = plan.eligible > plan.sending ? ` ${plan.eligible - plan.sending} more wait for another press.` : "";
  return `Sends ${plan.sending} of your ${plan.year} ${plural(plan.sending, "purchase", "purchases")} (merchant, description, amount, date and category only) to a model in ${batches}, `
    + `${costText(plan.estimatedCostUsd)} at the default model's list price. It writes proposals only: nothing counts, and no figure changes, until you confirm one.${more}`;
}
