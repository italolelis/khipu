/* ---------------------------------------------------------------------------
   PROPOSING WORK EXPENSES, AS A BACKGROUND JOB (#62, spec #55, ADR-0037, ADR-0031).

   A MODEL PROPOSES, THE READER CONFIRMS, THE PACK COMPUTES. This job writes PROPOSALS
   only (`proposed`, unconfirmed, with the model's one sentence) and a `screened` memory
   for every other Transaction it sent. It writes no Work expense, no share and no
   figure; `confirmWorkExpense` in `./work-expenses.ts` is the reader's word.

   COST IS BOUNDED BY CONSTRUCTION, because the reader is billed for every call and
   nothing on screen shows a re-sent year:
     - it runs only when the reader presses the Assist, which states the count and an
       estimated cost first (`getWorkExpenseProposalPlan`). Never on a page load, never
       after a sync: nothing else in the code reaches `proposeWorkExpenses`.
     - only Transactions NEVER SENT BEFORE are sent. "Sent" is a row in `work_expenses`
       in any state, so a rejected proposal is never offered again and a Transaction the
       model named nothing for is not asked about a second time either (`screened`).
     - batches of `WORK_EXPENSE_BATCH`, at most `WORK_EXPENSE_RUN_CAP` Transactions a
       run; what is left waits for the next press, in a fixed order.
     - one model list, one session id and one prefix for every batch of a run, with the
       cache marker, so a provider reads the prefix once. `ai_calls` records the cached
       and cache-write tokens, so caching is measured, not assumed.

   A FAILED BATCH LOSES ONLY ITS OWN TRANSACTIONS. They are written nothing, so they
   still count as never sent and the next press asks again. A run fails as a whole only
   when EVERY batch failed, with the provider's own reason, because a "done" with
   nothing in it is the silence the classification job replaced.

   THE YEAR'S OCCUPATION MUST BE CONFIRMED. The profile's value is only an offer
   (`yearOccupation`): a 2022 run prepared under today's job is the guess the
   confirmation exists to refuse, so the run refuses before a job is claimed.

   WHAT A MODEL SAYS IS RE-CHECKED IN CODE: an id that is not in the batch, an item kind
   or Form line outside the pack's lists, or a second answer for one id is dropped.
--------------------------------------------------------------------------- */

import { getAiConfig, recordCall } from "@/lib/ai/config";
import { startPromptRun } from "@/lib/ai/prompt-template";
import {
  proposeWorkExpenseBatch, showPurchase, workExpenseFacts, workExpenseTemplate,
} from "@/lib/ai/work-expense-proposals";
import type { WorkExpenseCandidate } from "@/domain/reporting";
import { yearOccupation } from "@/lib/tax/occupation";
import type { Scope } from "@/lib/scope";
import { apiKeyOf, guarded } from "./ai";
import { defineJobOperation } from "./jobs";
import { defineOperation, OperationRefused, type Ctx } from "./operation";
import { workPackFor } from "./work-expenses";

export const WORK_EXPENSE_JOB_KIND = "ai-work-expenses";

/** Transactions per call: large, because the prefix is read once per run and a batch is mostly a list. */
export const WORK_EXPENSE_BATCH = 200;
/** The most Transactions one press sends, so a mistake cannot run up a large bill. The rest waits for the next press. */
export const WORK_EXPENSE_RUN_CAP = 600;

/* ---------------------- the estimate stated before a run ---------------------- */

/** Characters per token, the usual rough figure for mixed English and merchant text. Only an ESTIMATE. */
const CHARS_PER_TOKEN = 4;
/**
 * The ASSUMED list price of the default categorise model, per million tokens, in USD (input, output).
 * ASSUMED, NOT READ: no call to the provider's price list is made on a page view, and the reader may have configured
 * another model, so the Assist says "about" and names what it assumed. The measured figure is the `ai_calls` record.
 */
const ESTIMATE_USD_PER_MTOK = { input: 0.3, output: 2.5 } as const;
/** An answer names a few purchases out of many: one in ten at about this many tokens each, plus framing per batch. */
const ESTIMATE_CANDIDATE_SHARE = 0.1;
const ESTIMATE_TOKENS_PER_ANSWER = 80;
const ESTIMATE_OUTPUT_FRAMING = 30;

export type WorkExpenseProposalPlan = {
  year: number;
  /** A run can start: a model is connected, the occupation is confirmed and something is left to ask. */
  ready: boolean;
  /** The one reason it cannot, in words a reader can act on; null when ready. */
  blocked: string | null;
  connected: boolean;
  occupation: { confirmed: boolean; value: string | null; profile: string | null };
  /** Transactions of the year never sent before, whatever the cap. */
  eligible: number;
  /** How many the next press sends: the eligible ones up to the run cap. */
  sending: number;
  batches: number;
  cap: number;
  batchSize: number;
  /** USD, about; null when nothing would be sent. */
  estimatedCostUsd: number | null;
  /** The Form lines a proposal may name, to word a proposal's hint. */
  formLines: Array<{ key: string; plain: string }>;
};

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

async function connected(scope: Scope): Promise<{ ok: true; key: string } | { ok: false; reason: string }> {
  try {
    return { ok: true, key: await apiKeyOf(scope) };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, reason: e.message };
    throw e;
  }
}

function estimateUsd(prefixChars: number, candidates: WorkExpenseCandidate[], batches: number): number {
  const inputTokens = (batches * prefixChars + candidates.reduce((n, c) => n + showPurchase(c).length + 1, 0)) / CHARS_PER_TOKEN;
  const outputTokens = candidates.length * ESTIMATE_CANDIDATE_SHARE * ESTIMATE_TOKENS_PER_ANSWER + batches * ESTIMATE_OUTPUT_FRAMING;
  /* The prefix is billed in full by the first batch and cheaper after; counting it in full every time is the upper end. */
  return (inputTokens * ESTIMATE_USD_PER_MTOK.input + outputTokens * ESTIMATE_USD_PER_MTOK.output) / 1_000_000;
}

/** Everything a run, or the Assist before one, reads: the pack, the year's occupation, the facts and the candidates. */
async function prepare(scope: Scope, year: number) {
  const pack = await workPackFor(scope, year);
  const occupation = await yearOccupation(scope, year);
  const limit = pack.forms.limits?.find((l) => l.key === pack.prompt.limitKey && l.year === year);
  const lines = pack.forms.lines.filter((l) => l.kind === pack.prompt.lineKind);
  const candidates = await scope.store.reports.workExpenseCandidates(year, WORK_EXPENSE_RUN_CAP);
  const facts = occupation.kind === "confirmed"
    ? workExpenseFacts({
      country: pack.jurisdiction.name, year, currency: pack.jurisdiction.currency,
      limit: limit ? `${limit.amount} ${pack.jurisdiction.currency}` : `none is declared for ${year}`,
      kinds: pack.kinds, lines, occupation: occupation.value,
    })
    : null;
  return { pack, occupation, lines, candidates, facts };
}

async function plan(scope: Scope, year: number): Promise<WorkExpenseProposalPlan> {
  const { pack, occupation, lines, candidates, facts } = await prepare(scope, year);
  const key = await connected(scope);
  const sending = candidates.rows.length;
  const batches = Math.ceil(sending / WORK_EXPENSE_BATCH);
  let blocked: string | null = null;
  if (occupation.kind !== "confirmed") {
    blocked = `Confirm your occupation for ${year} first: Khipu reads it when it looks for work expenses.`;
  } else if (!key.ok) blocked = key.reason;
  else if (sending === 0) blocked = `Nothing in ${year} is left to look through.`;
  const prefixChars = facts ? workExpenseTemplate(pack.prompt).renderPrefix(facts).length : 0;
  return {
    year, ready: blocked === null, blocked, connected: key.ok,
    occupation: {
      confirmed: occupation.kind === "confirmed",
      value: occupation.kind === "confirmed" ? occupation.value : null,
      profile: occupation.kind === "confirmed" ? null : occupation.profile,
    },
    eligible: candidates.total, sending, batches, cap: WORK_EXPENSE_RUN_CAP, batchSize: WORK_EXPENSE_BATCH,
    estimatedCostUsd: sending === 0 ? null : estimateUsd(prefixChars, candidates.rows, batches),
    formLines: lines.map((l) => ({ key: l.key, plain: l.plain })),
  };
}

/**
 * What pressing "look for work expenses" would do for a Tax year, stated BEFORE it is pressed: how many Transactions it
 * would send, in how many batches, an estimated cost, and why it cannot run when it cannot. Reads only; calls no model.
 */
export const getWorkExpenseProposalPlan = defineOperation<{ year: number }, WorkExpenseProposalPlan>({
  name: "getWorkExpenseProposalPlan",
  permission: "khipu.tax.read",
  kind: "read",
  run: async (ctx: Ctx, { year }) => plan(ctx.scope, year),
});

/* ------------------------------- the job ------------------------------- */

/** What the job says when it ends: proposals, the batches that failed, and what is left for another press. */
function outcomeOf(proposed: number, unanswered: number, reason: string | null, left: number): string {
  const parts = [proposed > 0
    ? `${proposed} ${plural(proposed, "purchase", "purchases")} proposed. Review ${plural(proposed, "it", "them")} below: nothing counts until you confirm it.`
    : "Nothing looked like work equipment."];
  if (unanswered > 0) {
    parts.push(`${unanswered} ${plural(unanswered, "was", "were")} not answered (${reason}); ask again for ${plural(unanswered, "that one", "those")}.`);
  }
  if (left > 0) parts.push(`${left} more ${plural(left, "purchase is", "purchases are")} left for another press.`);
  return parts.join(" ");
}

/**
 * Look through a Tax year's purchases for likely work equipment, `WORK_EXPENSE_BATCH` at a time, beating "batch i of n" so
 * the screen can say how far it is. Writes PROPOSALS and the `screened` memory only, never over a row that exists.
 */
export const proposeWorkExpenses = guarded(
  defineJobOperation<{ year: number }>({
    name: "proposeWorkExpenses",
    permission: "khipu.ai.write",
    jobKind: WORK_EXPENSE_JOB_KIND,
    phase: "Looking through your purchases for work equipment…",
    work: async (scope, beat, { year }) => {
      const { pack, occupation, lines, candidates, facts } = await prepare(scope, year);
      if (occupation.kind !== "confirmed" || !facts) throw new OperationRefused(`The occupation for ${year} is not confirmed.`);
      const asked = candidates.rows;
      if (!asked.length) return { message: `Nothing in ${year} is left to look through.`, result: { proposed: 0 } };
      const cfg = await getAiConfig(scope);
      const apiKey = await apiKeyOf(scope);
      const run = startPromptRun(workExpenseTemplate(pack.prompt), facts);
      const kinds = new Set(pack.kinds.map((k) => k.key));
      const lineKeys = new Set(lines.map((l) => l.key));
      const batches: WorkExpenseCandidate[][] = [];
      for (let i = 0; i < asked.length; i += WORK_EXPENSE_BATCH) batches.push(asked.slice(i, i + WORK_EXPENSE_BATCH));

      let proposed = 0, unanswered = 0;
      const failures: string[] = [];
      for (const [i, batch] of batches.entries()) {
        await beat({ phase: `Looking through batch ${i + 1} of ${batches.length}`, done: i, total: batches.length });
        let r;
        try {
          r = await proposeWorkExpenseBatch({
            apiKey, models: cfg.categoriseModels, itemKinds: [...kinds], formLines: [...lineKeys],
            call: run.batch({ batch: batch.map(showPurchase).join("\n") }),
          });
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
          unanswered += batch.length;
          continue;
        }
        await recordCall(scope, "work-expenses", r, batch.length);
        const inBatch = new Map(batch.map((c) => [c.id, c]));
        const answered = new Map<number, { formLine: string; itemKind: string; basis: string }>();
        for (const p of r.proposals) {
          if (!inBatch.has(p.transactionId) || answered.has(p.transactionId)) continue;
          if (!kinds.has(p.itemKind) || !lineKeys.has(p.formLine)) continue;
          const basis = String(p.basis ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
          if (!basis) continue;
          answered.set(p.transactionId, { formLine: p.formLine, itemKind: p.itemKind, basis });
        }
        const now = new Date().toISOString();
        for (const c of batch) {
          /* NEVER OVER A ROW THAT APPEARED MEANWHILE: the reader may have marked it while the model read. The write is
             insert-only, in one statement: a `find` then `save` left a window (no transaction around the two) in which
             a confirm on Postgres was replaced by this job's `screened`. */
          const a = answered.get(c.id);
          const inserted = await scope.store.workExpenses.insertIfAbsent({
            transactionId: c.id, year, state: a ? "proposed" : "screened", itemKind: a?.itemKind ?? null,
            formLine: a?.formLine ?? null, workShare: null, usefulLifeYears: null, author: "MODEL",
            basis: a?.basis ?? null, runId: run.sessionId, setAt: now,
          });
          if (a && inserted) proposed++;
        }
      }
      if (failures.length === batches.length) throw new Error(failures[0]);
      await beat({ done: batches.length, total: batches.length });
      const left = Math.max(0, candidates.total - asked.length);
      return { message: outcomeOf(proposed, unanswered, failures[0] ?? null, left), result: { proposed, unanswered, left } };
    },
  }),
  ["khipu.tax.read", "khipu.transactions.read", "khipu.categories.read"],
  async (ctx, { year }) => {
    const p = await plan(ctx.scope, year);
    if (!p.ready) throw new OperationRefused(p.blocked ?? "Nothing to look through.");
  },
);
