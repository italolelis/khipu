import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   SUGGESTED GOALS THROUGH THEIR SERVICE (khipu-private#288). THE MODEL IS NEVER CALLED: the
   client module is replaced before anything imports it, and `reply` is what the
   stub says, so each test chooses what a model "answered" and the validator is
   what is under test. `modelCalls` is how "a refusal, or an unchanged input,
   called nothing" is asserted.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

let modelCalls = 0;
let prompts: string[] = [];
let schemas: Array<{ name: string; schema: Record<string, unknown> }> = [];
const BOTH = [{ id: "emergency", reason: "a buffer first" }, { id: "long-horizon", reason: "then grow it" }];
let reply: Array<{ id: string; reason: string; target?: number }> = BOTH;
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { user: string; schema: { name: string; schema: Record<string, unknown> } }) => {
      modelCalls++;
      prompts.push(o.user);
      schemas.push(o.schema);
      return {
        model: "stub/model", promptTokens: 10, completionTokens: 5, costUsd: 0.001, generationId: null,
        data: { proposals: reply },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext, PermissionDenied, OperationRefused } = await import("@/services/operation");
const { suggestGoals, getGoalSuggestions, acceptGoalSuggestion } = await import("@/services/goal-suggestions");
const { saveCredentials } = await import("@/lib/sources/credentials");
const { saveProfile } = await import("@/lib/profile");
const { createGoal, updateGoal, deleteGoal } = await import("@/services/goals");
const { getGoalSuggestionsPanel } = await import("@/services/goal-suggestions");

const lastMonths = (n: number) => {
  const d = new Date();
  return Array.from({ length: n }, (_, i) => {
    const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1 - i, 10));
    return m.toISOString().slice(0, 10);
  });
};

/** Three closed months: 3000 in, 1000 fixed, 500 variable. Living 1500, so the buffer is 9000. */
async function fresh(opts: { key?: boolean; history?: boolean } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `goals-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.balances.record({ accountId: account.id, date: "2026-01-02", balance: 1000 });
  if (opts.history !== false) {
    const cat = async (name: string, slug: string, bucket: "income" | "fixed" | "variable") =>
      (await scope.store.categories.create({ name, slug, bucket })).id;
    const [salary, rent, food] = [await cat("Salary", "salary", "income"), await cat("Rent", "rent", "fixed"), await cat("Food", "food", "variable")];
    let n = 0;
    for (const date of lastMonths(3)) {
      for (const [categoryId, amount] of [[salary, 3000], [rent, -1000], [food, -500]] as const) {
        const t = await scope.store.transactions.create({
          accountId: account.id, date, amount, description: `row ${n}`, externalId: `t${n++}`,
        });
        await scope.store.transactions.reclassify(t.id, { categoryId, manualCategory: true });
      }
    }
  }
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return { scope, ctx: sessionContext(scope) };
}

async function finished(ctx: ReturnType<typeof sessionContext>, id: string) {
  const { getJob, getJobResult } = await import("@/services/jobs");
  for (let i = 0; i < 400; i++) {
    const j = await getJob(ctx, { id });
    if (j.status !== "running") return { job: j, result: j.hasResult ? (await getJobResult(ctx, { id })).result : null };
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("never finished");
}

type Result = {
  proposals: Array<{ id: string; target: number; name: string; reason: string }>;
  dropped: string[]; rejected: string | null; currency: string;
};
const run = async (ctx: ReturnType<typeof sessionContext>) => {
  const job = await suggestGoals(ctx, undefined);
  const out = await finished(ctx, job.id);
  assert.equal(out.job.status, "done", out.job.message ?? "");
  return out.result as Result;
};
const reset = (r = reply) => { modelCalls = 0; prompts = []; schemas = []; reply = r; };

test("A SUGGESTION IS A JOB WHOSE FIGURES ARE THE LADDER'S, AND IT CREATES NO GOAL", async () => {
  reset();
  const { scope, ctx } = await fresh();
  const r = await run(ctx);
  assert.equal(r.rejected, null);
  assert.deepEqual(r.proposals.map((p) => [p.id, p.name, p.target, p.reason]),
    [["emergency", "Emergency fund", 9000, "a buffer first"], ["long-horizon", "Long-term savings", 150000, "then grow it"]]);
  assert.equal((await scope.store.goals.list()).length, 0, "the model proposed; it wrote nothing");
  assert.equal(modelCalls, 1);
});

test("THE PROMPT CARRIES THE CANDIDATE TABLE AND THE PROFILE; THE SCHEMA HAS NO FIGURE, ONLY IDS AND REASONS", async () => {
  reset();
  const { ctx } = await fresh();
  await saveProfile(ctx.scope, { preferences: { dependants: 2, riskTolerance: "aggressive" } });
  await run(ctx);
  assert.match(prompts[0]!, /id: emergency \| Emergency fund \| emergency \| target 13500 EUR/);
  assert.match(prompts[0]!, /at €1,500 a month/);
  assert.match(prompts[0]!, /risk tolerance: aggressive/);
  assert.match(prompts[0]!, /depending on their income: 2/);
  const items = (schemas[0]!.schema.properties as { proposals: { items: { required: string[]; properties: Record<string, { enum?: string[] }> } } })
    .proposals.items;
  assert.deepEqual(items.required.sort(), ["id", "reason"]);
  assert.deepEqual(Object.keys(items.properties).sort(), ["id", "reason"]);
  assert.ok(items.properties.id!.enum!.includes("emergency"));
});

test("THE PROMPT CARRIES THE ADVICE SNAPSHOT SETTINGS DISCLOSES, BYTE FOR BYTE, AND THE RULED-OUT KINDS", async () => {
  reset();
  const { previewAdvicePrompt, adviceInputsHash } = await import("@/lib/ai/advice");
  const { ladderHash } = await import("@/lib/goals/proposals");
  const { scope, ctx } = await fresh();
  await run(ctx);
  const snapshot = await previewAdvicePrompt(scope);
  assert.ok(snapshot.length > 0);
  assert.ok(prompts[0]!.includes(snapshot), "the very text previewAdvicePrompt returns, unaltered");
  assert.match(prompts[0]!, /Ruled out by software/);
  assert.match(prompts[0]!, /- tax-advantaged: Khipu does not know where you pay tax/);
  /* the stored key is the candidates exactly plus the snapshot's own input hash */
  const row = await scope.store.advice.find("goal-suggestions");
  const { computeLadder } = await import("@/lib/ai/goal-suggestions");
  const l = await computeLadder(scope);
  assert.ok(!("withheld" in l));
  assert.equal(row!.inputsHash, ladderHash(l.candidates, l.profile, await adviceInputsHash(scope)));
});

test("THE RESULT CARRIES THE NOT-APPLICABLE REASONS FOR THE PANEL, FRESH AND FROM THE CACHE", async () => {
  reset();
  const { ctx } = await fresh();
  const r = await run(ctx) as Result & { notApplicable: Array<{ kind: string; reason: string }> };
  assert.ok(r.notApplicable.some((n) => n.kind === "tax-advantaged"));
  assert.ok((await getGoalSuggestions(ctx, undefined))!.notApplicable.some((n) => n.kind === "tax-advantaged"));
});

test("THE SCHEMA ASKS FOR min(3, candidates) PROPOSALS", async () => {
  reset();
  const { ctx } = await fresh();
  await run(ctx);
  const p = (schemas[0]!.schema.properties as { proposals: { minItems?: number } }).proposals;
  assert.equal(p.minItems, 2, "two candidates exist, so two are required");
  const { goalSchema } = await import("@/lib/ai/goal-proposals");
  assert.equal((goalSchema(["a", "b", "c", "d"]).schema.properties.proposals as { minItems?: number }).minItems, 3);
});

test("AN INVENTED FIGURE AND AN UNKNOWN ID ARE DROPPED BEFORE THE READER SEES THEM", async () => {
  reset([
    { id: "emergency", reason: "buffer" },
    { id: "long-horizon", reason: "grow", target: 1 },
    { id: "moon-fund", reason: "invented" },
  ]);
  const { ctx } = await fresh();
  const r = await run(ctx);
  /* Two of three were dropped, so one survives against a minimum of two: the set is refused. */
  assert.match(r.rejected!, /2 suggestions were expected and 1 survived/);
  assert.equal(r.dropped.length, 2);
});

test("AN EMERGENCY FUND THAT IS NOT FIRST REJECTS THE SET, NOTHING IS STORED, AND THE PREVIOUS SET SURVIVES", async () => {
  reset([{ id: "emergency", reason: "buffer" }, { id: "long-horizon", reason: "grow" }]);
  const { ctx } = await fresh();
  await run(ctx);
  const before = await getGoalSuggestions(ctx, undefined);
  assert.equal(before!.proposals.length, 2);

  await saveProfile(ctx.scope, { preferences: { dependants: 1 } });
  reset([{ id: "long-horizon", reason: "grow" }, { id: "emergency", reason: "buffer" }]);
  const r = await run(ctx);
  assert.ok(r.rejected);
  assert.deepEqual(r.proposals, []);
  const after = await getGoalSuggestions(ctx, undefined);
  assert.deepEqual(after!.proposals.map((p) => p.target), [9000, 150000], "the rejected set did not replace the stored one");
  assert.equal(after!.stale, true, "and the stored one is stale, because the profile moved");
});

test("UNCHANGED INPUTS ARE ANSWERED FROM THE STORED SET WITHOUT A MODEL CALL; A MOVED ONE IS STALE UNTIL ASKED AGAIN", async () => {
  reset([{ id: "emergency", reason: "buffer" }, { id: "long-horizon", reason: "grow" }]);
  const { ctx } = await fresh();
  await run(ctx);
  assert.equal(modelCalls, 1);
  assert.equal((await getGoalSuggestions(ctx, undefined))!.stale, false);

  await run(ctx);
  assert.equal(modelCalls, 1, "nothing moved, so nothing was billed");

  await saveProfile(ctx.scope, { preferences: { dependants: 1 } });
  assert.equal((await getGoalSuggestions(ctx, undefined))!.stale, true);
  assert.equal(modelCalls, 1, "reading never calls a model");
  await run(ctx);
  assert.equal(modelCalls, 2);
  assert.equal((await getGoalSuggestions(ctx, undefined))!.stale, false);
});

test("A GOAL THAT NOW EXISTS MOVES THE LADDER, SO THE STORED SET IS STALE", async () => {
  reset([{ id: "emergency", reason: "buffer" }, { id: "long-horizon", reason: "grow" }]);
  const { ctx } = await fresh();
  await run(ctx);
  await createGoal(ctx, { name: "Long-term savings", target: 9000, targetDate: null, fundedBy: [] });
  assert.equal((await getGoalSuggestions(ctx, undefined))!.stale, true);
});

test("NOTHING GENERATED IS NULL, NOT AN EMPTY SET", async () => {
  const { ctx } = await fresh();
  assert.equal(await getGoalSuggestions(ctx, undefined), null);
});

test("WITH NO AI KEY, NO JOB IS CLAIMED AND THE REFUSAL SAYS WHAT IS MISSING", async () => {
  reset();
  const { scope, ctx } = await fresh({ key: false });
  await assert.rejects(suggestGoals(ctx, undefined), (e: unknown) =>
    e instanceof OperationRefused && /OpenRouter is not connected/.test(e.message));
  assert.equal(modelCalls, 0);
  const { recentJobs } = await import("@/lib/jobs");
  assert.equal((await recentJobs(scope, 5)).length, 0);
});

test("WITH NO CLOSED MONTH OF CASHFLOW THERE IS NO LADDER, AND THE REFUSAL SAYS SO", async () => {
  reset();
  const { ctx } = await fresh({ history: false });
  await assert.rejects(suggestGoals(ctx, undefined), (e: unknown) =>
    e instanceof OperationRefused && /no closed month of cashflow/.test(e.message));
  assert.equal(modelCalls, 0);
});

test("AI SWITCHED OFF REFUSES BEFORE A JOB", async () => {
  reset();
  const { ctx } = await fresh();
  await saveProfile(ctx.scope, { preferences: { aiEnabled: false } });
  await assert.rejects(suggestGoals(ctx, undefined), (e: unknown) =>
    e instanceof OperationRefused && /switched off/.test(e.message));
  assert.equal(modelCalls, 0);
});

test("A TOKEN WITH ai.write BUT NOT goals.read CANNOT START ONE", async () => {
  reset();
  const { scope } = await fresh();
  const ctx = { scope, actor: { kind: "PAT" as const, id: "t", permissions: ["khipu.ai.write" as const] } };
  await assert.rejects(suggestGoals(ctx, undefined), PermissionDenied);
  assert.equal(modelCalls, 0);
});

test("ACCEPTING CREATES THE GOAL FROM THE CANDIDATE AS IT IS NOW, NOT FROM THE STORED PROPOSAL", async () => {
  reset([{ id: "emergency", reason: "buffer" }, { id: "long-horizon", reason: "grow" }]);
  const { scope, ctx } = await fresh();
  await run(ctx);
  assert.equal((await getGoalSuggestions(ctx, undefined))!.proposals[0]!.target, 9000);

  await saveProfile(ctx.scope, { preferences: { dependants: 1 } }); // 9000 -> 11250
  const made = await acceptGoalSuggestion(ctx, { candidateId: "emergency" });
  const goals = await scope.store.goals.list();
  assert.equal(goals.length, 1);
  assert.equal(goals[0]!.id, made.id);
  assert.equal(goals[0]!.name, "Emergency fund");
  assert.equal(goals[0]!.target, 11250, "the new figure, not the stored 9000");
  assert.ok(goals[0]!.targetDate, "dated from the candidate");
  assert.equal((await scope.store.goals.funding()).length, 0, "no funding source");
});

test("ACCEPTING A CANDIDATE THAT NO LONGER EXISTS REFUSES WITH A REASON AND CREATES NOTHING", async () => {
  reset();
  const { scope, ctx } = await fresh();
  await assert.rejects(acceptGoalSuggestion(ctx, { candidateId: "moon-fund" }), (e: unknown) =>
    e instanceof OperationRefused && /no longer applies/.test(e.message));
  assert.equal((await scope.store.goals.list()).length, 0);
});

test("A STORED SET IS STALE WHEN A FIGURE MOVES BY A CENT", async () => {
  const { ladderHash } = await import("@/lib/goals/proposals");
  const c = { id: "emergency", kind: "emergency" as const, name: "Emergency fund", target: 9000, by: "2027-01-01", currency: "EUR", basis: [] };
  const profile = { riskTolerance: "balanced", horizonYears: 10, dependants: 0 };
  assert.notEqual(ladderHash([c], profile, "s"), ladderHash([{ ...c, target: 9000.01 }], profile, "s"));
  assert.notEqual(ladderHash([c], profile, "s"), ladderHash([{ ...c, by: "2027-01-02" }], profile, "s"));
});

test("EMERGENCY FIRST BINDS ACCEPTS: ANOTHER CANDIDATE IS REFUSED WHILE THE BUFFER IS UNMET", async () => {
  reset();
  const { scope, ctx } = await fresh();
  await assert.rejects(acceptGoalSuggestion(ctx, { candidateId: "long-horizon" }), (e: unknown) =>
    e instanceof OperationRefused && /emergency fund first/.test(e.message));
  assert.equal((await scope.store.goals.list()).length, 0);
  // Accepting the emergency candidate itself is what is allowed.
  await acceptGoalSuggestion(ctx, { candidateId: "emergency" });
  assert.equal((await scope.store.goals.list()).length, 1);
});

test("A GOAL CREATED BY HAND IS NOT BOUND BY EMERGENCY FIRST", async () => {
  reset();
  const { scope, ctx } = await fresh();
  await createGoal(ctx, { name: "Holiday", target: 2000, targetDate: null, fundedBy: [] });
  assert.equal((await scope.store.goals.list()).length, 1);
});

test("ACCEPTING THE EMERGENCY FUND TAKES IT UP: NOT OFFERED AGAIN, THE LOCK IS LIFTED, DELETING IT RESTORES BOTH", async () => {
  reset();
  const { scope, ctx } = await fresh();
  assert.equal((await getGoalSuggestionsPanel(ctx, undefined)).emergencyTakenUp, false);
  const made = await acceptGoalSuggestion(ctx, { candidateId: "emergency" });
  assert.equal((await scope.store.goals.find(made.id))!.purpose, "emergency");
  assert.equal((await getGoalSuggestionsPanel(ctx, undefined)).emergencyTakenUp, true);

  // Re-read: no emergency candidate, so a second accept refuses and another candidate is allowed.
  await assert.rejects(acceptGoalSuggestion(ctx, { candidateId: "emergency" }), (e: unknown) =>
    e instanceof OperationRefused && /no longer applies/.test(e.message));
  const other = await acceptGoalSuggestion(ctx, { candidateId: "long-horizon" });
  assert.equal((await scope.store.goals.list()).length, 2, "no duplicate emergency Goal");

  await deleteGoal(ctx, { id: made.id });
  await deleteGoal(ctx, { id: other.id });
  assert.equal((await getGoalSuggestionsPanel(ctx, undefined)).emergencyTakenUp, false);
  await assert.rejects(acceptGoalSuggestion(ctx, { candidateId: "long-horizon" }), (e: unknown) =>
    e instanceof OperationRefused && /emergency fund first/.test(e.message));
  await acceptGoalSuggestion(ctx, { candidateId: "emergency" });
});

test("EDITING A GOAL NEVER CLEARS ITS PURPOSE", async () => {
  reset();
  const { scope, ctx } = await fresh();
  const made = await acceptGoalSuggestion(ctx, { candidateId: "emergency" });
  await updateGoal(ctx, { id: made.id, change: { name: "Safety net", target: 5000 } });
  assert.equal((await scope.store.goals.find(made.id))!.purpose, "emergency");
});
