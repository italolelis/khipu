/* ---------------------------------------------------------------------------
   KHIPU'S OWN AI, AS A SERVICE (khipu-private#250). The three suggestions run as jobs, their
   proposals come back as the job's stored result, and accepting a proposal is an
   ordinary write. `app/ai/actions.ts`, the settings card and the API all reach
   this file.

   THE THREE `request…Suggestions` JOBS ONLY PROPOSE (AGENTS.md § Non-negotiables; ADR-0011 says this
   rule binds Khipu's own calls and not a token's holder). `sortUncategorised`, below, is the one
   exception, and writes only unconfirmed model Rules (ADR-0031). Nothing in the three
   `request…Suggestions` jobs writes a Category, a Rule or a Transaction: the work
   reads the uncategorised tail, asks the model, validates what came back in code
   and stores the proposals. The only write is the `ai_calls` metering row. A
   Rule, a Category or a filing lands in the `accept…` Operations, which a human
   (or the owner's token) calls with the proposals they chose, and which
   re-check them rather than trusting what arrives.

   THE MODEL IS NEVER ASKED FOR A BUCKET FOR STRUCTURE, and a rule proposal's
   `bucket` is only ever used to NAME the bucket of a Category that does not
   exist yet: `upsertCategoryByName` finds an existing one and never rewrites it.

   WHY THE SUGGESTIONS ARE JOBS. A model call takes tens of seconds; an HTTP
   client that times out and retries would bill the owner twice (ADR-0009 §
   "Anything slow … is a job"). One suggestion of a kind runs at a time per user
   (single flight on the job kind), so a retry is `already-running` and not a
   second call. The server action starts the same job and waits for it in the
   process, so the screen behaves as it always did.

   PERMISSIONS, AND WHY EACH ONE HAS COMPANIONS.
     - The three suggestions are `khipu.ai.write`: they spend the owner's money
       and send merchant strings to a third party. They ALSO need
       `khipu.transactions.read` and `khipu.categories.read`, because the job
       result carries merchant labels and category names; a token that cannot
       read transactions must not be able to read them through a proposal.
     - Accepting is guarded by what it CHANGES, not by `khipu.ai.write`: it does
       not call a model. Rule proposals need `khipu.rules.write` and
       `khipu.categories.write` (a rule can name a Category that is then
       created), category suggestions need `khipu.transactions.write`, and
       structure needs `khipu.categories.write`. Otherwise `ai.write` would be a
       back door to the rules and categories permissions.
     - The two snapshot previews are `khipu.read`, not `khipu.ai.read`: the text
       is the figures brief — balances, holdings — that would be sent, so it needs
       to be readable only by whoever may read all of it.
     - Saving the OpenRouter key is `sessionOnly` (ADR-0010: a credential handed
       to an agent passes through a model's context) and is not in the spec.

   A PRECONDITION THAT CANNOT BE MET REFUSES BEFORE A JOB IS CLAIMED. "OpenRouter
   is not connected" and "nothing uncategorised" are 422s with no job and no model
   call, rather than a `202` followed by a failure.
--------------------------------------------------------------------------- */
import { listCategories } from "@/lib/categories";
import { checkKey, listModels, type ModelInfo } from "@/lib/ai/client";
import { getAiConfig, recordCall, setAiConfig } from "@/lib/ai/config";
import { previewAdvicePrompt } from "@/lib/ai/advice";
import { portfolioSnapshot } from "@/lib/ai/portfolio-brief";
import {
  assignCategories, proposeRules, proposeStructure, type RuleProposal,
} from "@/lib/ai/tasks";
import {
  validateProposal, type CheckedStructure, type Verdict,
} from "@/lib/ai/validate";
import { applyStructure, checkStructure, type StructurePick } from "@/lib/ai/structure";
import { upsertCategoryByName } from "@/lib/categories";
import { applyRules, checkPattern, readRuleGuard } from "@/lib/rules";
import { refile } from "@/lib/refile";
import { invalidate } from "@/lib/cache";
import { planAutoRules } from "@/lib/ai/auto-rules";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { getProfile } from "@/lib/profile";
import { BUCKETS } from "@/lib/schema";
import { getCredentials, saveCredentials, setStatus } from "@/lib/sources/credentials";
import type { Scope } from "@/lib/scope";
import { finish as finishJob, recentJobs, start as startJob } from "@/lib/jobs";
import { MODEL_RULE_PRIORITY } from "@/lib/rules";
import { plural } from "@/lib/format";
import { assertAiEnabled } from "./ai-switch";
import { defineJobOperation, getJob, getJobResult, type JobView } from "./jobs";
import { IDEMPOTENCY_TTL_SECONDS } from "./operation";
import {
  assertMay, defineOperation, systemContext, OperationNotFound, OperationRefused, PermissionDenied,
  isFirstParty, type Ctx, type Operation, type Permission, type RunOptions,
} from "./operation";

/** The credential name of the model provider; Review asks the same question of it. */
export const AI_PROVIDER = "openrouter";
const AI = AI_PROVIDER;

/** The job kinds, which are also what single flight is keyed on. */
export const AI_JOB_KINDS = {
  rules: "ai-rules", categories: "ai-categories", structure: "ai-structure",
  /** Not a job that runs: the row that holds what a sort left for the reader (`HeldProposal`). */
  sorted: "ai-sort",
} as const;

/* ------------------------------ the proposals ------------------------------ */

export type RuleSuggestion = RuleProposal & { verdict: Verdict };

export type CategorySuggestion = {
  merchant: string;
  categoryId: string;
  categoryName: string;
  /** So the suggestion is dotted in the colour its category has everywhere else. */
  bucket: string;
  confidence: "high" | "medium" | "low";
  reasoning: string;
  /** How many uncategorised rows this would file. */
  count: number;
};

export type RuleSuggestionResult = { ruleProposals: RuleSuggestion[]; model: string; costUsd: number };
export type CategorySuggestionResult = {
  categoryProposals: CategorySuggestion[]; model: string; costUsd: number; warnings: string[];
};
export type StructureSuggestionResult = {
  structureProposals: CheckedStructure[]; flags: string[]; model: string; costUsd: number;
};

/* ------------------------------- the helpers ------------------------------- */

/** The key, or a refusal a reader can act on. */
export async function apiKeyOf(scope: Scope): Promise<string> {
  await assertAiEnabled(scope); // the master switch, before the key is even read (ai-switch.ts)
  let creds;
  try { creds = await getCredentials(scope, AI); } catch (e) {
    throw new OperationRefused(e instanceof Error ? e.message : "OpenRouter's key cannot be read.");
  }
  if (!creds?.apiKey) throw new OperationRefused("OpenRouter is not connected.");
  return creds.apiKey;
}

const merchantKey = (r: { counterparty: string | null; description: string }) =>
  (r.counterparty ?? r.description).slice(0, 60);

/** The uncategorised tail grouped by merchant, most frequent first. Refuses when empty. */
async function tail(scope: Scope, limit: number) {
  const rows = await scope.store.reports.uncategorisedTransactions();
  if (!rows.length) throw new OperationRefused("Nothing uncategorised.");
  const by = new Map<string, { count: number; sample: string; sign: number }>();
  for (const r of rows) {
    const k = merchantKey(r);
    const cur = by.get(k);
    if (cur) cur.count++;
    else by.set(k, { count: 1, sample: r.description.slice(0, 70), sign: Math.sign(r.amount) });
  }
  return [...by.entries()]
    .map(([label, v]) => ({ label, ...v }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/**
 * Wrap a job Operation with what `defineJobOperation` cannot say: companion
 * Permissions, and a precondition that refuses BEFORE the job is claimed. The
 * wrapper checks first, so a refused caller costs no job row and no model call.
 */
export function guarded<I>(
  op: Operation<I, JobView>,
  also: readonly Permission[],
  precheck: (ctx: Ctx, input: I) => Promise<void>,
): Operation<I, JobView> {
  const call = async (ctx: Ctx, input: I, options?: RunOptions): Promise<JobView> => {
    /* The Operation's own Permission first, so the message names what is missing
       in the order a reader would fix it, and a companion is never reported for a
       caller who lacks the main one. */
    assertMay(ctx, op.operationName, op.permission);
    for (const p of also) assertMay(ctx, op.operationName, p);
    await precheck(ctx, input);
    return op(ctx, input, options);
  };
  return Object.assign(call, {
    operationName: op.operationName, permission: op.permission, kind: op.kind,
    sessionOnly: op.sessionOnly,
  });
}

export const READS: readonly Permission[] = ["khipu.transactions.read", "khipu.categories.read"];

/* ---------------------------- the three suggestions ------------------------ */

async function ruleWork(scope: Scope): Promise<{ message: string; result: RuleSuggestionResult }> {
  const apiKey = await apiKeyOf(scope);
  const merchants = (await tail(scope, 120)).map(({ label, count }) => ({ label, count }));
  const cfg = await getAiConfig(scope);
  const existingCategories = (await scope.store.reports.categoryRows())
    .map((c) => ({ name: c.name, bucket: c.bucket }));
  const r = await proposeRules({ apiKey, models: cfg.categoriseModels, merchants, existingCategories });
  await recordCall(scope, "categorise", r, merchants.length);

  /* Deterministic check against the real corpus. Cheaper, faster and more
     reliable than asking a second model whether the first one was sensible. */
  const corpus = (await scope.store.reports.transactionText())
    .map((t) => `${t.counterparty ?? ""} ${t.description}`);
  const ruleProposals = r.data.proposals
    .map((p) => ({ ...p, verdict: validateProposal(p, corpus) }))
    .filter((x) => !(x.verdict.severity === "block" && !x.verdict.ok));
  return {
    message: `${ruleProposals.length} rule${ruleProposals.length === 1 ? "" : "s"} proposed.`,
    result: { ruleProposals, model: r.model, costUsd: r.costUsd },
  };
}

/**
 * Ask the model for RULES covering the uncategorised tail. Nothing is written.
 * Only merchant strings leave the machine: no amounts, dates or account names.
 */
export const requestRuleSuggestions = guarded(
  defineJobOperation<void>({
    name: "requestRuleSuggestions",
    permission: "khipu.ai.write",
    jobKind: AI_JOB_KINDS.rules,
    phase: "Asking the model for rules…",
    work: (scope) => ruleWork(scope),
  }),
  READS,
  async (ctx) => { await apiKeyOf(ctx.scope); await tail(ctx.scope, 1); },
);

async function categoryWork(scope: Scope): Promise<{ message: string; result: CategorySuggestionResult }> {
  const apiKey = await apiKeyOf(scope);
  const categories = await scope.store.reports.categoryRows();
  if (!categories.length) throw new OperationRefused("There are no categories yet to file anything into.");
  const merchants = await tail(scope, 120);
  const cfg = await getAiConfig(scope);
  const r = await assignCategories({
    apiKey, models: cfg.categoriseModels,
    merchants: merchants.map(({ label, count, sample }) => ({ label, count, sample })),
    categories: categories.map((c) => ({ name: c.name, bucket: c.bucket })),
  });
  await recordCall(scope, "categorise", r, merchants.length);

  const byName = new Map(categories.map((c) => [c.name, c]));
  const categoryProposals: CategorySuggestion[] = [];
  for (const a of r.data.assignments) {
    const cat = byName.get(a.category);
    const m = merchants.find((x) => x.label === a.merchant);
    if (!cat || !m) continue;
    /* THE SIGN IS CHECKED HERE, not trusted from the model. Filing a credit under
       a spending category moves it to the wrong side of the cashflow entirely, and
       the row still looks ordinary in the list. */
    if ((m.sign > 0) !== (cat.bucket === "income")) continue;
    categoryProposals.push({
      merchant: a.merchant, categoryId: cat.id, categoryName: cat.name, bucket: cat.bucket,
      confidence: a.confidence, reasoning: a.reasoning, count: m.count,
    });
  }
  return {
    message: `${categoryProposals.length} suggestion${categoryProposals.length === 1 ? "" : "s"} made.`,
    result: { categoryProposals, model: r.model, costUsd: r.costUsd, warnings: r.warnings },
  };
}

/** Suggest a category for what is still uncategorised, from the list that exists. */
export const requestCategorySuggestions = guarded(
  defineJobOperation<void>({
    name: "requestCategorySuggestions",
    permission: "khipu.ai.write",
    jobKind: AI_JOB_KINDS.categories,
    phase: "Asking the model for categories…",
    work: (scope) => categoryWork(scope),
  }),
  READS,
  async (ctx) => {
    await apiKeyOf(ctx.scope);
    if (!(await ctx.scope.store.reports.categoryRows()).length) {
      throw new OperationRefused("There are no categories yet to file anything into.");
    }
    await tail(ctx.scope, 1);
  },
);

async function structureWork(scope: Scope): Promise<{ message: string; result: StructureSuggestionResult }> {
  const apiKey = await apiKeyOf(scope);
  const rows = await listCategories(scope);
  if (rows.length < 2) throw new OperationRefused("There are too few categories for a grouping to mean anything.");
  const byId = new Map(rows.map((c) => [c.id, c]));

  /* The uncategorised tail may be empty here: structure is still worth proposing
     over the categories alone, unlike the two filings. */
  const unfiled = await scope.store.reports.uncategorisedTransactions();
  const counts = new Map<string, number>();
  for (const r of unfiled) counts.set(merchantKey(r), (counts.get(merchantKey(r)) ?? 0) + 1);
  const merchants = [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 60);

  const cfg = await getAiConfig(scope);
  const r = await proposeStructure({
    apiKey, models: cfg.categoriseModels,
    categories: rows.map((c) => ({
      name: c.name, bucket: c.bucket, parent: c.parentId ? byId.get(c.parentId)?.name ?? null : null,
    })),
    merchants,
  });
  await recordCall(scope, "categorise", r, r.data.proposals.length);

  /* Checked against the tree, not against a second model: does the parent exist,
     can it take children, do the buckets already agree. */
  const { checked, flags } = await checkStructure(scope, r.data.proposals);
  return {
    message: `${checked.length} grouping${checked.length === 1 ? "" : "s"} proposed.`,
    result: { structureProposals: checked, flags, model: r.model, costUsd: r.costUsd },
  };
}

/** Propose Subcategories under existing parents, or new parents over existing Categories. */
export const requestStructureSuggestions = guarded(
  defineJobOperation<void>({
    name: "requestStructureSuggestions",
    permission: "khipu.ai.write",
    jobKind: AI_JOB_KINDS.structure,
    phase: "Asking the model for groupings…",
    work: (scope) => structureWork(scope),
  }),
  READS,
  async (ctx) => {
    await apiKeyOf(ctx.scope);
    if ((await listCategories(ctx.scope)).length < 2) {
      throw new OperationRefused("There are too few categories for a grouping to mean anything.");
    }
  },
);

/* ------------------------- waiting, for the server action ------------------ */

const POLL_MS = 250;
/** Longer than a heartbeat can keep a dead job alive (`STALE_AFTER_SECONDS` is 120). */
const WAIT_LIMIT_MS = 5 * 60_000;

/**
 * Wait IN PROCESS for a job to finish and return its result. For the server
 * action only: it keeps the screen's one-click behaviour while the work is a job.
 * It reads through the Operations, so the session's own Permissions apply.
 */
export async function awaitJobResult<T>(ctx: Ctx, job: JobView): Promise<T> {
  const started = Date.now();
  for (;;) {
    const now = await getJob(ctx, { id: job.id });
    if (now.status === "done") return (await getJobResult(ctx, { id: job.id })).result as T;
    if (now.status !== "running") throw new OperationRefused(now.message ?? "The model call failed.");
    if (Date.now() - started > WAIT_LIMIT_MS) throw new OperationRefused("The model call took too long.");
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/* ------------------------- the model sorts the obvious --------------------- */

export type SortProposal = RuleSuggestion & { reason: string };
export type SortOutcome = {
  /** Model Rules written, unconfirmed, and applied to the gap. */
  rulesWritten: number;
  /** Uncategorised Transactions those Rules filed. */
  filed: number;
  /** Everything held back, each with why: for Needs review and for the API. */
  proposals: SortProposal[];
  model: string;
  costUsd: number;
};

/**
 * WHAT STAYS OF A HELD PROPOSAL: enough to write the Rule if the reader approves
 * it (`category` and `bucket` NAME the Category, as `acceptRuleProposals` takes
 * them) and to say why it was held. Stored as the result of a job row of kind
 * `ai-sort`, the same store the three suggestions already use, so no table was
 * added; the cost is the job result's 24 hours, after which Needs review stops
 * offering them and the next sort proposes afresh.
 */
export type HeldProposal = {
  pattern: string; category: string; bucket: string;
  confidence: "high" | "medium" | "low"; reasoning: string; reason: string;
};

/** What the planning half hands the writing half: decided in code, model already paid for. */
type SortPlan = {
  writes: Array<{ pattern: string; categoryId: string; reasoning: string; matchedIds: number[] }>;
  proposals: SortProposal[];
  held: HeldProposal[];
  model: string;
  costUsd: number;
};

/**
 * THE PLANNING HALF: reads, asks the model, validates, decides. NOTHING IS
 * WRITTEN HERE except the `ai_calls` metering row, and it runs OUTSIDE any
 * Operation transaction (operation.ts: "Nothing networked belongs inside": on
 * SQLite the outermost transaction is exclusive and every other request waits
 * for it, here for the length of a model call).
 */
async function planSort(scope: Scope): Promise<SortPlan> {
  const apiKey = await apiKeyOf(scope);
  const merchants = (await tail(scope, 120)).map(({ label, count }) => ({ label, count }));
  const cfg = await getAiConfig(scope);
  const categories = await scope.store.reports.categoryRows();
  const r = await proposeRules({
    apiKey, models: cfg.categoriseModels, merchants,
    existingCategories: categories.map((c) => ({ name: c.name, bucket: c.bucket })),
  });
  await recordCall(scope, "categorise", r, merchants.length);

  const [transactions, gapRows, rules, profile] = await Promise.all([
    scope.store.transactions.list(), scope.store.reports.uncategorisedTransactions(),
    scope.store.rules.list(), getProfile(scope),
  ]);
  const corpus = transactions.map((t) => `${t.counterparty ?? ""} ${t.description}`);
  const checked = r.data.proposals.map((p) => ({ ...p, verdict: validateProposal(p, corpus) }));
  /* A pattern the validator blocks is dropped, as in the suggestions; one it
     only warns about (too broad, too short) is a proposal and never a write. */
  const usable = checked.filter((x) => !(x.verdict.severity === "block" && !x.verdict.ok));
  const clean = usable.filter((x) => x.verdict.ok);
  const warned: SortProposal[] = usable.filter((x) => !x.verdict.ok)
    .map((x) => ({ ...x, reason: x.verdict.reason }));

  const manual = new Set(transactions.filter((t) => t.manualCategory).map((t) => t.id));
  const gap = new Set(gapRows.map((t) => t.id).filter((id) => !manual.has(id)));
  const plan = planAutoRules({
    proposals: clean, categories, gap,
    transactions: transactions.map((t) => ({
      id: t.id, description: t.description, counterparty: t.counterparty,
      accountId: t.accountId, categoryId: t.categoryId, amount: t.amount,
    })),
    threshold: profile.preferences.autoRuleConfidence ?? DEFAULT_PREFERENCES.autoRuleConfidence,
    existingPatterns: new Set(rules.map((x) => x.pattern.trim().toLowerCase())),
  });

  const proposals: SortProposal[] = [
    ...plan.propose.map((x) => ({
      ...x.proposal, reason: x.reason,
      verdict: clean.find((u) => u.pattern === x.proposal.pattern)!.verdict,
    })),
    ...warned,
  ];
  return {
    writes: plan.write.map((w) => ({
      pattern: w.proposal.pattern.trim(), categoryId: w.categoryId,
      reasoning: w.proposal.reasoning, matchedIds: w.matchedIds,
    })),
    proposals,
    held: proposals.map((p) => ({
      pattern: p.pattern, category: p.category, bucket: p.bucket,
      confidence: p.confidence, reasoning: p.reasoning, reason: p.reason,
    })),
    model: r.model, costUsd: r.costUsd,
  };
}

/**
 * THE WRITING HALF: a short transaction, no network. It is the Operation that is
 * audited (as `sortUncategorised`, naming the Actor), so a dry run rolls back the
 * Rules and the held list and an idempotent replay is the stored outcome.
 *
 * APPLIED TO THE CHECKED ROWS ONLY, through the whole ruleset so the reader's
 * Rules still outrank the model's. A row is re-read before it is filed, because
 * the model call took seconds and the reader may have filed it meanwhile.
 */
const writeSort = defineOperation<SortPlan, SortOutcome>({
  name: "sortUncategorised",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  changed: (out) => out.rulesWritten > 0,
  run: async (ctx, plan) => {
    const scope = ctx.scope;
    let filed = 0;
    if (plan.writes.length) {
      for (const w of plan.writes) {
        await scope.store.rules.create({
          pattern: w.pattern, categoryId: w.categoryId, matchField: "description",
          priority: MODEL_RULE_PRIORITY, note: `AI: ${w.reasoning}`, author: "model", confirmed: false,
        });
      }
      const all = await scope.store.rules.list();
      /* The ADR-0025 guard binds a model's Rule exactly as it binds the reader's:
         a Category for spending never lands on a Security, movement or broker row. */
      const guard = await readRuleGuard(scope);
      const changes: Array<{ id: number; categoryId: string | null; ruleId: number | null }> = [];
      for (const id of new Set(plan.writes.flatMap((w) => w.matchedIds))) {
        const t = await scope.store.transactions.find(id);
        if (!t || t.manualCategory || t.categoryId) continue;
        const hit = applyRules(all, t, guard);
        if (hit?.categoryId) changes.push({ id: t.id, categoryId: hit.categoryId, ruleId: hit.ruleId });
      }
      await scope.store.transactions.applyCategories(changes);
      filed = changes.length;
      invalidate();
    }
    await storeHeld(scope, plan.held);
    return {
      rulesWritten: plan.writes.length, filed, proposals: plan.proposals, model: plan.model, costUsd: plan.costUsd,
    };
  },
});

/**
 * The reader's model, sorting what is uncategorised (ADR-0031): ask the model for
 * patterns over the UNCATEGORISED tail, write the confident ones as model Rules
 * and hold the rest as proposals that Needs review lists for approval.
 *
 * THE MODEL NEVER FILES A TRANSACTION. It names a pattern; `planAutoRules` decides
 * in code whether that pattern may be written (see its header for the five
 * conditions), and the Rule is then applied through the same matcher as every
 * other Rule. THE APPLY IS NOT THE SWEEP: it touches only the Transactions the
 * pattern was checked against, so a drifted history elsewhere is not quietly
 * restated by an automatic step. A re-file, a Bucket and a new Category stay the
 * reader's.
 *
 * SHAPE: `planSort` (model, outside any transaction) then `writeSort` (a short
 * write). Declared with the Permissions of the whole, and the companions the
 * model's reads need, checked BEFORE anything is paid for. A `dry_run` still asks
 * the model, because a preview of "what would it write" cannot be had without the
 * answer; only the writes are rolled back.
 *
 * Callable by the reader, by a token with `khipu.rules.write` and the model's
 * companions, and by the app after an import (`sortAfterSync`), where the Actor
 * is SYSTEM and the audit row says so.
 */
/* ONE SORT PER USER AT A TIME, AND A RETRY IS THE STORED ANSWER (F-a3cce69c8c).
   `planSort` is the paid half and runs before `writeSort`, whose wrapper is where
   `Idempotency-Key` and the rollback live, so a retry used to pay for a second model
   call before the replay was noticed, and a double click paid twice. Both are
   decided HERE, before the call: the in-flight set refuses a second sort (as the
   three suggestions' single flight does), and a stored key is answered from the
   store. The set is also what keeps `sortAfterSync` from billing beside a sort the
   reader or a token started.

   SINGLE-FLIGHT IS PER PROCESS: the set lives in this process's memory, so two app
   processes (two replicas, or a restart overlapping the old one) can each start a
   sort for the same user and each pay for one model call. A cross-process guard would
   need a shared store, which this install does not otherwise require. */
const sortsInFlight = new Set<string>();

export const sortUncategorised: Operation<void, SortOutcome> = Object.assign(
  async (ctx: Ctx, _input: void, options?: RunOptions): Promise<SortOutcome> => {
    assertMay(ctx, "sortUncategorised", "khipu.rules.write");
    for (const p of ["khipu.ai.write", ...READS] as const) assertMay(ctx, "sortUncategorised", p);
    if (sortsInFlight.has(ctx.scope.userId)) {
      throw new OperationRefused("A sort is already running. Wait for it rather than starting another.");
    }
    sortsInFlight.add(ctx.scope.userId);
    try {
      const key = options?.idempotencyKey;
      if (key !== undefined && !options?.dryRun) {
        const stored = await ctx.scope.store.idempotency.find(writeSort.operationName, key);
        if (stored && stored.createdAt > Math.floor(Date.now() / 1000) - IDEMPOTENCY_TTL_SECONDS) {
          if (options?.report) options.report.replayed = true;
          return JSON.parse(stored.response) as SortOutcome;
        }
      }
      return await writeSort(ctx, await planSort(ctx.scope), options);
    } finally {
      sortsInFlight.delete(ctx.scope.userId);
    }
  },
  {
    operationName: writeSort.operationName, permission: writeSort.permission, kind: writeSort.kind,
    sessionOnly: writeSort.sessionOnly,
  },
);

/* ------------------------- the proposals held for review ------------------- */

/** The one row that holds the list, or undefined before the first sort. Jobs are a feed, so look through it. */
async function heldRow(scope: Scope) {
  return (await recentJobs(scope, 50)).find((j) => j.kind === AI_JOB_KINDS.sorted && j.status === "done");
}

/**
 * Replace the held list with this sort's (a sort reassesses the whole gap, so the
 * latest wins). ONE ROW IS REWRITTEN, NOT A NEW ONE ADDED: rows of one second tie
 * on start time and "the latest" would be a coin toss.
 */
async function storeHeld(scope: Scope, held: HeldProposal[]): Promise<void> {
  const id = (await heldRow(scope))?.id
    ?? (await startJob(scope, AI_JOB_KINDS.sorted, null, "Holding proposals for review")).id;
  await finishJob(scope, id, "done", `${plural(held.length, "proposal")} held for review.`, { held });
}

/** The latest sort's proposals that the reader has not acted on; none once they have expired. */
export async function heldProposals(scope: Scope): Promise<HeldProposal[]> {
  const latest = await heldRow(scope);
  if (!latest?.result) return [];
  return (JSON.parse(latest.result) as { held: HeldProposal[] }).held;
}

/**
 * The reader approves or dismisses held proposals, by pattern. APPROVING WRITES A
 * READER'S RULE (through `acceptRuleProposals`, the same writer and the same
 * re-checks as accepting a suggestion) and applies it across history: that is the
 * "re-file" the model alone may not do, and the reader chose it. Dismissing only
 * forgets them. Either way they leave the held list. UI only: an agent that wants
 * a held pattern as a Rule sends it to `acceptRuleProposals`.
 */
export const resolveHeldProposals = defineOperation<
  { patterns: string[]; approve: boolean }, { rulesAdded: number; recategorised: number; remaining: number }
>({
  name: "resolveHeldProposals",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  changed: (out) => out.rulesAdded > 0,
  run: async (ctx, { patterns, approve }) => {
    if (!patterns.length) throw new OperationRefused("Choose at least one proposal.");
    const held = await heldProposals(ctx.scope);
    const picked = held.filter((h) => patterns.includes(h.pattern));
    if (!picked.length) throw new OperationNotFound("Those proposals are not held any more.");
    let out = { rulesAdded: 0, recategorised: 0 };
    if (approve) {
      out = await acceptRuleProposals(ctx, {
        proposals: picked.map((h) => ({
          pattern: h.pattern, category: h.category, bucket: h.bucket, reasoning: h.reasoning,
        })),
      });
    }
    const remaining = held.filter((h) => !patterns.includes(h.pattern));
    await storeHeld(ctx.scope, remaining);
    return { rulesAdded: out.rulesAdded, recategorised: out.recategorised, remaining: remaining.length };
  },
});

/**
 * The event half (ADR-0008): after an import or a sync, sort what arrived. Runs as
 * SYSTEM, only when AI is on, OpenRouter is connected and something is
 * uncategorised, and NEVER throws: the import already succeeded and a model that
 * is down must not fail it.
 *
 * IT DOES NOT WAIT. The caller has committed its write; the model takes tens of
 * seconds, and an import or a sync that waited on it would hold the reader (or the
 * job's single-flight lock) for that long. The sort is started and left to finish
 * on its own, ONE PER USER AT A TIME: two sources finishing together would
 * otherwise bill two model calls over the same gap. `settledSorts` is for tests
 * and for a process that is about to exit.
 */
const sorting = new Map<string, Promise<void>>();

/**
 * AND ONLY ON BEHALF OF AN ACTOR THAT COULD HAVE ASKED FOR THE SORT (X-f8d9e507f3,
 * X-fe5c75a864). The sort runs as SYSTEM, which holds every Permission, so the
 * `caused` Actor is the only place the token's list is still known: a token that holds
 * `khipu.imports.write` and not `khipu.rules.write` and `khipu.ai.write` must not be
 * able to spend the owner's model budget and write Rules by importing a file whose
 * text it chose. A session and the app itself always may.
 */
export function sortAfterSync(caused: Ctx): void {
  const scope = caused.scope;
  if (sorting.has(scope.userId)) return;
  try {
    for (const p of ["khipu.rules.write", "khipu.ai.write", ...READS] as const) assertMay(caused, "sortUncategorised", p);
  } catch (e) {
    if (e instanceof PermissionDenied) return;
    throw e;
  }
  const run = (async () => {
    try {
      if (!(await getProfile(scope)).preferences.aiEnabled) return;
      if (!(await getCredentials(scope, AI))?.apiKey) return;
      if (!(await scope.store.reports.uncategorisedTransactions()).length) return;
      await sortUncategorised(systemContext(scope), undefined);
    } catch { /* a convenience; the import is the job */ }
  })().finally(() => sorting.delete(scope.userId));
  sorting.set(scope.userId, run);
}

/** Resolves when every sort `sortAfterSync` started has finished. */
export async function settledSorts(): Promise<void> {
  await Promise.all([...sorting.values()]);
}

/* --------------------------------- accepting ------------------------------- */

export type AcceptedRule = { pattern: string; category: string; bucket: string; reasoning: string };

/** Persist approved proposals as real rules, then re-apply across history. */
export const acceptRuleProposals = defineOperation<
  { proposals: AcceptedRule[] },
  { rulesAdded: number; categoriesCreated: number; recategorised: number }
>({
  name: "acceptRuleProposals",
  permission: "khipu.rules.write",
  kind: "write",
  target: () => "rules",
  changed: (out) => out.rulesAdded > 0,
  run: async (ctx, { proposals }) => {
    assertMay(ctx, "acceptRuleProposals", "khipu.categories.write");
    if (!proposals.length) throw new OperationRefused("Choose at least one proposal.");
    const buckets: readonly string[] = BUCKETS;
    for (const p of proposals) {
      const v = checkPattern(p.pattern);
      if (!v.ok) throw new OperationRefused(v.reason);
      if (!p.category.trim()) throw new OperationRefused("A rule needs a category.");
      if (!buckets.includes(p.bucket)) {
        throw new OperationRefused(`Unknown bucket. Choose one of ${buckets.join(", ")}.`);
      }
    }

    let categoriesCreated = 0;
    for (const p of proposals) {
      /* Take the surrogate id BACK from the upsert: `categories.id` is a UUID and
         only `slug` derives from the name, so stamping the slug into
         `rules.category_id` produced a reference matching no row and every
         transaction read as uncategorised. AND FINDING ONE NEVER REWRITES IT: this
         once conflict-updated `bucket` with a value the MODEL chose and silently
         re-bucketed an existing category's whole history. */
      let category;
      try { category = await upsertCategoryByName(ctx.scope, p.category, p.bucket); } catch (e) {
        throw new OperationRefused(e instanceof Error ? e.message : String(e));
      }
      if (category.created) categoriesCreated++;
      await ctx.scope.store.rules.create({
        pattern: p.pattern.trim(), categoryId: category.id,
        matchField: "description", priority: MODEL_RULE_PRIORITY, note: `AI: ${p.reasoning}`,
      });
    }
    return { rulesAdded: proposals.length, categoriesCreated, recategorised: await refile(ctx.scope) };
  },
});

/**
 * Apply accepted category suggestions. Nothing is written before this is called.
 *
 * ACCEPTED SUGGESTIONS ARE MARKED MANUAL. Not to flatter the model: a category
 * with no rule behind it would be wiped by the next `reapplyRules`, which sets a
 * row to whatever the rules say and null when they say nothing. The user accepted
 * it, so it is a human decision and gets the protection of one made by hand.
 */
export const acceptCategorySuggestions = defineOperation<
  { picks: Array<{ merchant: string; categoryId: string }> },
  { filed: number }
>({
  name: "acceptCategorySuggestions",
  permission: "khipu.transactions.write",
  kind: "write",
  target: () => "transactions",
  changed: (out) => out.filed > 0,
  run: async (ctx, { picks }) => {
    if (!picks.length) throw new OperationRefused("Choose at least one suggestion.");
    const unfiled = await ctx.scope.store.reports.uncategorisedTransactions();
    let filed = 0;
    for (const p of picks) {
      if (!(await ctx.scope.store.categories.find(p.categoryId))) {
        throw new OperationNotFound("No such category.");
      }
      const rows = unfiled.filter((t) => merchantKey(t) === p.merchant);
      for (const t of rows) {
        /* `manualCategory: true` IS THE POINT OF THIS WRITE; see above. */
        await ctx.scope.store.transactions.reclassify(t.id, { categoryId: p.categoryId, manualCategory: true });
        filed++;
      }
    }
    return { filed };
  },
});

/**
 * Apply the structure the reader accepted.
 *
 * NAMES ARRIVE, NOT IDS AND NOT A BUCKET. `applyStructure` re-resolves them
 * against the tree as it is now and re-runs the same validator, so a panel left
 * open while the categories screen was used in another tab cannot post a grouping
 * that has stopped being legal. A pick that has gone stale is reported in
 * `refused` and the rest still apply.
 */
export const acceptStructureProposals = defineOperation<
  { picks: StructurePick[] },
  { created: number; moved: number; refused: string[] }
>({
  name: "acceptStructureProposals",
  permission: "khipu.categories.write",
  kind: "write",
  target: () => "categories",
  changed: (out) => out.created + out.moved > 0,
  run: async (ctx, { picks }) => {
    if (!picks.length) throw new OperationRefused("Choose at least one grouping.");
    return applyStructure(ctx.scope, picks);
  },
});

/* --------------------------------- models ---------------------------------- */

export type AiModelSelection = { categoriseModels: string[]; adviseModels: string[] };

export const getAiModels = defineOperation({
  name: "getAiModels",
  permission: "khipu.ai.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<AiModelSelection> => {
    const cfg = await getAiConfig(ctx.scope);
    return { categoriseModels: cfg.categoriseModels, adviseModels: cfg.adviseModels };
  },
});

/** Choose the models, first preferred and the rest fallbacks. Replaces both lists. */
export const saveAiModels = defineOperation<AiModelSelection, AiModelSelection>({
  name: "saveAiModels",
  permission: "khipu.ai.write",
  kind: "write",
  target: () => "ai-models",
  run: async (ctx, input) => {
    const clean = (l: string[]) => l.map((x) => x.trim()).filter(Boolean);
    const next = await setAiConfig(ctx.scope, {
      categoriseModels: clean(input.categoriseModels), adviseModels: clean(input.adviseModels),
    });
    return { categoriseModels: next.categoriseModels, adviseModels: next.adviseModels };
  },
});

/** The models OpenRouter offers for structured output; empty when no key is stored. */
export const availableModels = defineOperation({
  name: "availableModels",
  permission: "khipu.ai.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<ModelInfo[]> => {
    let creds;
    try { creds = await getCredentials(ctx.scope, AI); } catch { return []; }
    if (!creds?.apiKey) return [];
    try { return await listModels(creds.apiKey); } catch { return []; }
  },
});

/* -------------------------------- the key ---------------------------------- */

/**
 * Store an OpenRouter key that `connectOpenRouter` has already verified. The
 * write half of the pair, `sessionOnly` for the same reason (ADR-0010).
 */
export const saveOpenRouterKey = defineOperation<{ apiKey: string; detail: string }, { sealed: true }>({
  name: "saveOpenRouterKey",
  permission: "khipu.ai.write",
  kind: "write",
  sessionOnly: true,
  target: () => "ai-key",
  run: async (ctx, { apiKey, detail }) => {
    await saveCredentials(ctx.scope, AI, { apiKey });
    await setStatus(ctx.scope, AI, "connected", detail, true);
    return { sealed: true };
  },
});

/**
 * Verify and store the OpenRouter key. SESSION ONLY and not in the spec: a
 * credential handed to an agent passes through a model's context (ADR-0010).
 * Refusals are returned as `OperationRefused` so the action can say them.
 *
 * THE KEY CHECK IS AN HTTP CALL, SO IT RUNS BEFORE THE TRANSACTION, not inside
 * one: the same split as `connectSource` / `saveConnection`. Inside the write
 * Operation it held the exclusive SQLite unit (khipu-private#175), so every other request
 * waited on OpenRouter, and on Postgres it held a pooled connection with a
 * transaction open across the round trip. The Actor is checked first, so a
 * token cannot use the check to probe a key.
 */
export const connectOpenRouter = Object.assign(
  async (
    ctx: Ctx, input: { apiKey: string }, options: RunOptions = {},
  ): Promise<{ label: string }> => {
    if (!isFirstParty(ctx.actor)) {
      throw new PermissionDenied("connectOpenRouter can only be done from a signed-in session.");
    }
    assertMay(ctx, "connectOpenRouter", "khipu.ai.write");
    const key = input.apiKey.trim();
    if (!key) throw new OperationRefused("API key is required.");
    let info;
    try { info = await checkKey(key); } catch (e) {
      throw new OperationRefused(e instanceof Error ? e.message : String(e));
    }
    await saveOpenRouterKey(ctx, {
      apiKey: key, detail: `${info.label} · $${info.usage.toFixed(2)} used`,
    }, { dryRun: options.dryRun });
    return { label: info.label };
  },
  { operationName: "connectOpenRouter", permission: "khipu.ai.write" as const, kind: "write" as const, sessionOnly: true },
);

/* ------------------------------ the snapshots ------------------------------ */

/** Exactly what the analysis transmits, for the settings disclosure. See `lib/ai/advice.ts`. */
export const previewSnapshot = defineOperation({
  name: "previewSnapshot",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<{ snapshot: string }> => ({
    snapshot: await previewAdvicePrompt(ctx.scope),
  }),
});

/** The allocation table on its own, a subset of the above. */
export const previewPortfolioSnapshot = defineOperation({
  name: "previewPortfolioSnapshot",
  permission: "khipu.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<{ snapshot: string }> => ({
    snapshot: await portfolioSnapshot(ctx.scope),
  }),
});
