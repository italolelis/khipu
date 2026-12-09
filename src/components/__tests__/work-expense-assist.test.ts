import assert from "node:assert/strict";
import { test } from "node:test";
import { costText, promiseOf } from "@/components/tax/work-expense-promise";
import type { WorkExpenseProposalPlan } from "@/services/work-expense-proposals";

/* ---------------------------------------------------------------------------
   THE ASSIST STATES WHAT PRESSING IT DOES BEFORE IT IS PRESSED (#62, spec #55
   story 36, AGENTS.md § Every page opens with its figure): the count of purchases,
   what of them is sent, an estimated cost, and that it writes proposals only. And
   it never uses refund, saving or tax-due wording (ADR-0036).
--------------------------------------------------------------------------- */

const plan = (over: Partial<WorkExpenseProposalPlan> = {}): WorkExpenseProposalPlan => ({
  year: 2025, ready: true, blocked: null, connected: true,
  occupation: { confirmed: true, value: "Nurse", profile: null },
  eligible: 240, sending: 240, batches: 2, cap: 600, batchSize: 200, estimatedCostUsd: 0.034, formLines: [], ...over,
});

test("THE PROMISE STATES THE COUNT, WHAT IS SENT, THE ESTIMATED COST AND THAT IT WRITES PROPOSALS ONLY", () => {
  const text = promiseOf(plan());
  assert.match(text, /240 of your 2025 purchases/);
  assert.match(text, /merchant, description, amount, date and category only/);
  assert.match(text, /2 batches/);
  assert.match(text, /about \$0\.03/);
  assert.match(text, /writes proposals only/);
  assert.match(text, /nothing counts/);
});

test("WHAT THE RUN CAP LEAVES FOR ANOTHER PRESS IS SAID", () => {
  assert.match(promiseOf(plan({ eligible: 700, sending: 600, batches: 3 })), /100 more wait for another press/);
});

test("ONE PURCHASE IS SAID IN THE SINGULAR, AND NOTHING LEFT IS SAID PLAINLY", () => {
  assert.match(promiseOf(plan({ eligible: 1, sending: 1, batches: 1, estimatedCostUsd: 0.001 })), /1 of your 2025 purchase \(.*1 batch,/);
  assert.equal(promiseOf(plan({ sending: 0, eligible: 0, batches: 0, estimatedCostUsd: null })), "Nothing in 2025 is left to look through.");
});

test("A COST UNDER A CENT IS NOT CLAIMED AS ZERO, AND NO FIGURE IS NaN", () => {
  assert.equal(costText(0.004), "under 1 cent");
  assert.equal(costText(null), "nothing");
  assert.equal(costText(1.236), "about $1.24");
  assert.doesNotMatch(promiseOf(plan()), /NaN|undefined|Infinity/);
});

test("NO REFUND, SAVING OR TAX-DUE WORDING", () => {
  const forbidden = /refund|saving|saves?\b|saved|tax due|tax owed|\bowe|rebate|reimburs|money back|payback|erstattung|ersparnis/i;
  for (const p of [plan(), plan({ eligible: 700, sending: 600 }), plan({ sending: 0, eligible: 0, estimatedCostUsd: null })]) {
    assert.doesNotMatch(promiseOf(p), forbidden);
  }
});
