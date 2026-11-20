import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   KHIPU'S OWN AI THROUGH ITS SERVICE (khipu-private#250). THE MODEL IS NEVER CALLED: the
   client module is replaced before anything imports it, so no test here can
   reach OpenRouter or bill anybody. `modelCalls` counts what would have been
   sent, which is how "a refused request called nothing" is asserted.

   The stub answers by the schema's name, so it also proves the Service hands
   the model the shape the tasks expect. The encryption key is injected so the
   credential store never creates a keyfile under data/.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

let modelCalls = 0;
/* While set, a model call waits on it, so a test can stand inside a running job. */
let gate: Promise<void> | null = null;
/* How many port transactions the observed store has open; `checkKey` records it. */
let openTransactions = () => 0;
const keyChecks: number[] = [];
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      if (gate) await gate;
      const base = { model: "stub/model", promptTokens: 10, completionTokens: 5, costUsd: 0.001, generationId: null };
      switch (o.schema.name) {
        case "rule_proposals":
          return { ...base, data: { proposals: [{
            kind: "contains", value: "COFFEE", category: "Coffee", bucket: "variable",
            confidence: "high", reasoning: "a coffee shop", matches: ["COFFEE SHOP"],
          }] } };
        case "category_assignments":
          return { ...base, data: { assignments: [{
            merchant: "COFFEE SHOP", category: "Coffee", confidence: "high", reasoning: "coffee",
          }] } };
        case "structure_proposals":
          return { ...base, data: { proposals: [{
            parent: "Food", children: ["Coffee", "Lunch"], confidence: "high", reasoning: "both food",
          }] } };
        default: throw new Error(`unexpected schema ${o.schema.name}`);
      }
    },
    listModels: async () => [{ id: "stub/a", name: "A", promptPrice: 0, contextLength: 1 }],
    checkKey: async (key: string) => {
      keyChecks.push(openTransactions());
      /* The one key OpenRouter refuses, so a replacement can be turned down. */
      if (key === "sk-refused") throw new Error("OpenRouter rejected the key (401).");
      return { label: "stub key", usage: 1.5, limit: null };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext, PermissionDenied, OperationRefused } = await import("@/services/operation");
const ai = await import("@/services/ai");
const { saveCredentials } = await import("@/lib/sources/credentials");

async function fresh(opts: { key?: boolean; categories?: boolean } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ai-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  const cats: Record<string, string> = {};
  if (opts.categories !== false) {
    for (const [name, slug, bucket] of [["Food", "food", "variable"], ["Coffee", "coffee", "variable"], ["Lunch", "lunch", "variable"]] as const) {
      cats[name] = (await scope.store.categories.create({ name, slug, bucket })).id;
    }
  }
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return { scope, ctx: sessionContext(scope), cats };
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

test("A RULE SUGGESTION IS A JOB WHOSE RESULT HOLDS THE PROPOSALS, AND IT WRITES NO RULE", async () => {
  const { scope, ctx } = await fresh();
  const job = await ai.requestRuleSuggestions(ctx, undefined);
  assert.equal(job.status, "running");
  const { job: done, result } = await finished(ctx, job.id);
  assert.equal(done.status, "done");
  const r = result as { ruleProposals: Array<{ pattern: string; category: string; verdict: { ok: boolean; reason: string } }>; costUsd: number };
  assert.equal(r.ruleProposals.length, 1);
  assert.equal(r.ruleProposals[0]!.pattern, "COFFEE");
  /* One row in the corpus makes any pattern over-broad: the verdict is carried, not hidden. */
  assert.equal(typeof r.ruleProposals[0]!.verdict.reason, "string");
  assert.deepEqual(await scope.store.rules.list(), [], "the model proposes; it wrote nothing");
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 1);
});

test("ACCEPTING A RULE PROPOSAL CREATES THE RULE AND THE CATEGORY, REFILES HISTORY, AND IS AUDITED ONCE", async () => {
  const { scope, ctx } = await fresh({ categories: false });
  const out = await ai.acceptRuleProposals(ctx, {
    proposals: [{ pattern: "COFFEE", category: "Coffee", bucket: "variable", reasoning: "a coffee shop" }],
  });
  assert.deepEqual([out.rulesAdded, out.categoriesCreated, out.recategorised], [1, 1, 1]);
  const [rule] = await scope.store.rules.list();
  assert.equal(rule!.note, "AI: a coffee shop");
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 0);
  assert.deepEqual((await scope.store.audit.list(10)).map((a) => [a.actor, a.operation]), [["SESSION", "acceptRuleProposals"]]);
});

test("A RULE ACCEPTANCE NEVER REWRITES THE BUCKET OF A CATEGORY THAT EXISTS", async () => {
  const { scope, ctx, cats } = await fresh();
  await ai.acceptRuleProposals(ctx, {
    proposals: [{ pattern: "COFFEE", category: "Coffee", bucket: "fixed", reasoning: "model chose a bucket" }],
  });
  assert.equal((await scope.store.categories.find(cats.Coffee!))!.bucket, "variable");
});

test("A DRY RUN OF AN ACCEPTANCE REPORTS THE COUNTS AND STORES NOTHING", async () => {
  const { scope, ctx } = await fresh();
  const out = await ai.acceptRuleProposals(ctx, {
    proposals: [{ pattern: "COFFEE", category: "Coffee", bucket: "variable", reasoning: "r" }],
  }, { dryRun: true });
  assert.equal(out.recategorised, 1);
  assert.deepEqual(await scope.store.rules.list(), []);
  assert.equal((await scope.store.reports.uncategorisedTransactions()).length, 1);
  assert.deepEqual(await scope.store.audit.list(10), []);
});

test("AN INVALID PATTERN OR BUCKET IS REFUSED AND NOTHING IS WRITTEN", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(ai.acceptRuleProposals(ctx, {
    proposals: [{ pattern: "  ", category: "Coffee", bucket: "variable", reasoning: "" }],
  }), OperationRefused);
  await assert.rejects(ai.acceptRuleProposals(ctx, {
    proposals: [{ pattern: "x", category: "Coffee", bucket: "bogus", reasoning: "" }],
  }), OperationRefused);
  assert.deepEqual(await scope.store.rules.list(), []);
});

test("ACCEPTED CATEGORY SUGGESTIONS ARE MARKED MANUAL SO A RULE RUN CANNOT WIPE THEM", async () => {
  const { scope, ctx, cats } = await fresh();
  const job = await ai.requestCategorySuggestions(ctx, undefined);
  const { result } = await finished(ctx, job.id);
  const props = (result as { categoryProposals: Array<{ merchant: string; categoryId: string }> }).categoryProposals;
  assert.equal(props[0]!.categoryId, cats.Coffee);

  const out = await ai.acceptCategorySuggestions(ctx, { picks: [{ merchant: props[0]!.merchant, categoryId: props[0]!.categoryId }] });
  assert.equal(out.filed, 1);
  const [tx] = await scope.store.transactions.list();
  assert.equal(tx!.categoryId, cats.Coffee);
  assert.equal(tx!.manualCategory, true);
});

test("A CATEGORY THAT IS NOT THE OWNER'S IS NOT FOUND, AND THE WHOLE ACCEPTANCE ROLLS BACK", async () => {
  const a = await fresh();
  const b = await fresh();
  await assert.rejects(
    ai.acceptCategorySuggestions(a.ctx, { picks: [{ merchant: "COFFEE SHOP", categoryId: b.cats.Coffee! }] }),
    /No such category/,
  );
  assert.equal((await a.scope.store.reports.uncategorisedTransactions()).length, 1);
});

test("A STRUCTURE SUGGESTION IS A JOB, AND ACCEPTING IT MOVES CATEGORIES WITHOUT TOUCHING A BUCKET", async () => {
  const { scope, ctx, cats } = await fresh();
  const job = await ai.requestStructureSuggestions(ctx, undefined);
  const { result } = await finished(ctx, job.id);
  const s = result as { structureProposals: Array<{ parent: { name: string }; bucket: string }> };
  assert.equal(s.structureProposals[0]!.parent.name, "Food");

  const out = await ai.acceptStructureProposals(ctx, { picks: [{ parent: "Food", children: ["Coffee", "Lunch"] }] });
  assert.equal(out.moved, 2);
  assert.equal((await scope.store.categories.find(cats.Coffee!))!.parentId, cats.Food);
  assert.equal((await scope.store.categories.find(cats.Coffee!))!.bucket, "variable");
});

test("A SUGGESTION THAT CANNOT RUN IS REFUSED BEFORE A JOB OR A MODEL CALL", async () => {
  const noKey = await fresh({ key: false });
  const before = modelCalls;
  await assert.rejects(ai.requestRuleSuggestions(noKey.ctx, undefined), /not connected/);
  assert.deepEqual(await noKey.scope.store.jobs.listRecent(10), []);

  const nothing = await fresh();
  const [tx] = await nothing.scope.store.transactions.list();
  await nothing.scope.store.transactions.reclassify(tx!.id, { categoryId: nothing.cats.Coffee!, manualCategory: true });
  await assert.rejects(ai.requestCategorySuggestions(nothing.ctx, undefined), /Nothing uncategorised/);
  assert.equal(modelCalls, before);
});

test("A DRY RUN OF A SUGGESTION CLAIMS NO JOB AND CALLS NO MODEL", async () => {
  const { scope, ctx } = await fresh();
  const before = modelCalls;
  const j = await ai.requestRuleSuggestions(ctx, undefined, { dryRun: true });
  assert.equal(j.status, "running");
  assert.equal(modelCalls, before);
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);
});

test("A SECOND SUGGESTION OF A KIND WHILE ONE RUNS IS REFUSED, SO A RETRY CANNOT BILL TWICE", async () => {
  const { ctx } = await fresh();
  const { JobBusy } = await import("@/services/jobs");
  let open!: () => void;
  gate = new Promise<void>((r) => { open = r; });
  const before = modelCalls;
  const first = await ai.requestRuleSuggestions(ctx, undefined);
  while (modelCalls === before) await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(ai.requestRuleSuggestions(ctx, undefined), JobBusy);
  assert.equal(modelCalls, before + 1);
  open(); gate = null;
  await finished(ctx, first.id);
});

test("A TOKEN NEEDS THE PERMISSIONS OF WHAT IT TOUCHES, NOT JUST khipu.ai.write", async () => {
  const { scope } = await fresh();
  const token = (permissions: Parameters<typeof Object>[0]) =>
    ({ scope, actor: { kind: "PAT" as const, id: "t", permissions } });
  const aiOnly = token(["khipu.ai.write"]);
  await assert.rejects(ai.requestRuleSuggestions(aiOnly, undefined), PermissionDenied);
  await assert.rejects(
    ai.acceptRuleProposals(aiOnly, { proposals: [{ pattern: "x", category: "c", bucket: "variable", reasoning: "" }] }),
    PermissionDenied,
  );
  const rulesOnly = token(["khipu.rules.write"]);
  await assert.rejects(
    ai.acceptRuleProposals(rulesOnly, { proposals: [{ pattern: "x", category: "c", bucket: "variable", reasoning: "" }] }),
    /khipu.categories.write/,
  );
  await assert.rejects(ai.previewSnapshot(token(["khipu.ai.read"]), undefined), PermissionDenied);
});

test("SAVING THE OPENROUTER KEY REFUSES EVERY TOKEN, AND MODELS ARE ORDINARY OPERATIONS", async () => {
  const { scope, ctx } = await fresh({ key: false });
  const everything = { scope, actor: { kind: "PAT" as const, id: "t", permissions: ["khipu.ai.write", "khipu.ai.read", "khipu.read"] as const } };
  await assert.rejects(ai.connectOpenRouter(everything, { apiKey: "sk-x" }), PermissionDenied);
  assert.equal(ai.connectOpenRouter.sessionOnly, true);

  const done = await ai.connectOpenRouter(ctx, { apiKey: " sk-x " });
  assert.equal(done.label, "stub key");
  assert.deepEqual((await ai.availableModels(everything, undefined)).map((m) => m.id), ["stub/a"]);

  const saved = await ai.saveAiModels(everything, { categoriseModels: [" a/b ", ""], adviseModels: ["c/d"] });
  assert.deepEqual(saved, { categoriseModels: ["a/b"], adviseModels: ["c/d"] });
  assert.deepEqual(await ai.getAiModels(everything, undefined), saved);
  await ai.saveAiModels(everything, { categoriseModels: ["z"], adviseModels: ["z"] }, { dryRun: true });
  assert.deepEqual(await ai.getAiModels(everything, undefined), saved, "a dry run stores nothing");
});

test("THE KEY IS CHECKED OVER THE NETWORK BEFORE ANY TRANSACTION OPENS, NOT INSIDE ONE", async () => {
  const { scope } = await fresh({ key: false });
  let open = 0, entered = 0;
  const store = new Proxy(scope.store, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop !== "transaction") return v;
      return async (fn: never) => {
        open++; entered++;
        try { return await (v as (f: never) => Promise<unknown>).call(target, fn); } finally { open--; }
      };
    },
  });
  openTransactions = () => open;
  keyChecks.length = 0;
  try {
    const out = await ai.connectOpenRouter(sessionContext({ ...scope, store }), { apiKey: "sk-y" });
    assert.equal(out.label, "stub key");
  } finally { openTransactions = () => 0; }
  assert.deepEqual(keyChecks, [0], "the HTTP key check ran while a port transaction was open");
  assert.ok(entered > 0, "the key was stored through a transaction, so the observer saw the write");
  assert.equal((await ai.availableModels(sessionContext(scope), undefined)).length, 1, "the key was stored");
});

test("A NEW KEY REPLACES THE OLD ONE, AND A REFUSED ONE LEAVES IT IN PLACE", async () => {
  /* The settings card offers "Replace key" on a connected card and sends the
     new key through this same Operation. What it promises the reader is that a
     mistyped replacement costs them nothing: the old key stays stored and the
     card stays connected, because the check runs before anything is written. */
  const { scope, ctx } = await fresh({ key: false });
  const { getCredentials, listConnections } = await import("@/lib/sources/credentials");
  const status = async () => (await listConnections(scope)).find((c) => c.sourceId === "openrouter")?.status;

  await ai.connectOpenRouter(ctx, { apiKey: "sk-first" });
  await ai.connectOpenRouter(ctx, { apiKey: "sk-second" });
  assert.equal((await getCredentials(scope, "openrouter"))?.apiKey, "sk-second");
  assert.equal(await status(), "connected");

  await assert.rejects(ai.connectOpenRouter(ctx, { apiKey: "sk-refused" }), OperationRefused);
  assert.equal((await getCredentials(scope, "openrouter"))?.apiKey, "sk-second", "a refused key overwrote the working one");
  assert.equal(await status(), "connected", "a refused key disconnected the card");
});

test("ANOTHER USER'S KEY IS NOT YOURS: NO KEY MEANS NO MODEL LIST", async () => {
  const a = await fresh();
  const b = await fresh({ key: false });
  assert.equal((await ai.availableModels(a.ctx, undefined)).length, 1);
  assert.deepEqual(await ai.availableModels(b.ctx, undefined), []);
});
