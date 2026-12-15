import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE MODEL SORTS THE OBVIOUS (khipu-private#417, ADR-0031). THE MODEL IS NEVER CALLED: the
   client module is replaced before anything imports it, and `answer` is what the
   fake says. What is asserted is the code around it: which pattern becomes a
   Rule, which stays a proposal, and that no categorised row ever moves.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

type Proposal = {
  kind: "contains" | "regex"; value: string; category: string; bucket: string;
  confidence: "high" | "medium" | "low"; reasoning: string; matches: string[];
};
let answer: Proposal[] = [];
let modelCalls = 0;
/** When set, the fake model waits for it: the proof that nothing waits on the model. */
let gate: Promise<void> | null = null;
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async () => {
      modelCalls++;
      if (gate) await gate;
      return {
        model: "stub/model", promptTokens: 10, completionTokens: 5, costUsd: 0.001, generationId: null,
        data: { proposals: answer },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { scopeFor } = await import("@/lib/scope");
const { sessionContext, systemContext, PermissionDenied, OperationRefused } = await import("@/services/operation");
const ai = await import("@/services/ai");
const { saveCredentials } = await import("@/lib/sources/credentials");
const { saveProfile } = await import("@/lib/profile");
const { getNeedsReview } = await import("@/services/review");

const p = (value: string, category: string, confidence: Proposal["confidence"], matches: string[]): Proposal => ({
  kind: "contains", value, category, bucket: "variable", confidence, reasoning: "because", matches,
});

async function fresh() {
  answer = []; modelCalls = 0;
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sort-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  const cat = async (name: string, bucket: string) =>
    (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket })).id;
  const cats = { Food: await cat("Food", "variable"), Coffee: await cat("Coffee", "variable"), Salary: await cat("Salary", "income") };
  let n = 0;
  const tx = (description: string, amount: number, categoryId?: string, manual = false) =>
    scope.store.transactions.create({
      accountId: account.id, date: "2026-01-02", amount, description, externalId: `t${n++}`,
      ...(categoryId ? { categoryId } : {}), ...(manual ? { manualCategory: true } : {}),
    });
  /* Filler already filed, so a pattern is never "too broad" for the validator. */
  for (let i = 0; i < 30; i++) await tx(`SUPERMARKET ${i}`, -3, cats.Food);
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return { scope, cats, tx };
}

const byDescription = async (scope: Awaited<ReturnType<typeof fresh>>["scope"]) =>
  new Map((await scope.store.transactions.list()).map((t) => [t.description, t]));

test("ABOVE THE THRESHOLD A PATTERN BECOMES AN UNCONFIRMED MODEL RULE AND FILES ONLY THE UNCATEGORISED", async () => {
  const { scope, cats, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  await tx("COFFEE SHOP 2", -6);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1", "COFFEE SHOP 2"])];

  const out = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(out.rulesWritten, 1);
  assert.equal(out.filed, 2);
  assert.deepEqual(out.proposals, []);

  const rules = await scope.store.rules.list();
  assert.equal(rules.length, 1);
  assert.equal(rules[0]!.author, "model");
  assert.equal(rules[0]!.confirmed, false);
  const rows = await byDescription(scope);
  assert.equal(rows.get("COFFEE SHOP 1")!.categoryId, cats.Coffee);
  assert.equal(rows.get("COFFEE SHOP 2")!.categoryId, cats.Coffee);
  assert.equal(rows.get("COFFEE SHOP 1")!.ruleId, rules[0]!.id);
});

test("A PATTERN THAT WOULD RE-FILE ANYTHING CATEGORISED IS A PROPOSAL AND WRITES NOTHING", async () => {
  const { scope, cats, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  await tx("COFFEE BEANS ROASTERY", -12, cats.Food);   // by a rule or earlier sweep
  await tx("COFFEE MACHINE REPAIR", -80, cats.Food, true); // by hand
  answer = [p("COFFEE", "Coffee", "high", ["COFFEE SHOP 1"])];

  const out = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(out.rulesWritten, 0);
  assert.equal(out.filed, 0);
  assert.equal(out.proposals.length, 1);
  assert.match(out.proposals[0]!.reason, /already categorised/i);
  assert.deepEqual(await scope.store.rules.list(), []);
  const rows = await byDescription(scope);
  assert.equal(rows.get("COFFEE SHOP 1")!.categoryId, null);
  assert.equal(rows.get("COFFEE BEANS ROASTERY")!.categoryId, cats.Food);
  assert.equal(rows.get("COFFEE MACHINE REPAIR")!.categoryId, cats.Food);
});

test("BELOW THE THRESHOLD IS A PROPOSAL, AND THE THRESHOLD IS A PREFERENCE THAT MOVES THE SPLIT", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  await tx("GYM CLUB 1", -30);
  answer = [
    p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"]),
    p("GYM CLUB", "Coffee", "medium", ["GYM CLUB 1"]),
  ];

  const first = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(first.rulesWritten, 1);
  assert.deepEqual(first.proposals.map((x) => x.pattern), ["GYM CLUB"]);

  await saveProfile(scope, { preferences: { autoRuleConfidence: "medium" } });
  const second = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(second.rulesWritten, 1);
  assert.deepEqual(second.proposals, []);
  assert.equal((await scope.store.rules.list()).length, 2);
});

test("A RULE NEVER CREATES A CATEGORY, AND NEVER FILES A CREDIT AS SPENDING", async () => {
  const { scope, tx } = await fresh();
  await tx("PAYCHECK ACME", 2000);
  await tx("MYSTERY LTD", -9);
  answer = [
    p("PAYCHECK", "Coffee", "high", ["PAYCHECK ACME"]),      // credit into a spending category
    p("MYSTERY", "Brand New Category", "high", ["MYSTERY LTD"]),
  ];
  const before = (await scope.store.reports.categoryRows()).length;
  const out = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(out.rulesWritten, 0);
  assert.equal(out.proposals.length, 2);
  assert.equal((await scope.store.reports.categoryRows()).length, before);
});

test("THE RUN IS AUDITED AS SYSTEM WHEN THE APP STARTS IT", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];
  await ai.sortUncategorised(systemContext(scope), undefined);
  const rows = (await scope.store.audit.list(10)).filter((r) => r.operation === "sortUncategorised");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.actor, "SYSTEM");
});

test("AFTER AN IMPORT IT RUNS ONLY WHEN AI IS ON AND CONNECTED, AND A FAILURE NEVER ESCAPES", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];

  await saveProfile(scope, { preferences: { aiEnabled: false } });
  ai.sortAfterSync(sessionContext(scope));
  await ai.settledSorts();
  assert.equal(modelCalls, 0);

  await saveProfile(scope, { preferences: { aiEnabled: true } });
  ai.sortAfterSync(sessionContext(scope));
  await ai.settledSorts();
  assert.equal(modelCalls, 1);
  assert.equal((await scope.store.rules.list()).length, 1);

  // Nothing left to sort: no model call, no throw.
  ai.sortAfterSync(sessionContext(scope));
  await ai.settledSorts();
  assert.equal(modelCalls, 1);
});

test("THE PERMISSIONS: rules.write AND the model's companions", async () => {
  const { scope } = await fresh();
  const ctx = { scope, actor: { kind: "PAT" as const, id: "x", permissions: ["khipu.rules.write"] } };
  await assert.rejects(() => ai.sortUncategorised(ctx as never, undefined), PermissionDenied);
  assert.equal(modelCalls, 0);
  void sessionContext;
});

test("AN IMPORT NEVER WAITS ON THE MODEL: THE SORT STARTS, RETURNS, AND FINISHES ON ITS OWN", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];
  let release!: () => void;
  gate = new Promise<void>((r) => { release = r; });
  try {
    ai.sortAfterSync(sessionContext(scope)); // returns at once although the model has not answered
    ai.sortAfterSync(sessionContext(scope)); // a second event while one runs is not a second bill
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(modelCalls, 1);
    assert.deepEqual(await scope.store.rules.list(), [], "nothing is written before the model answers");
    release();
    await ai.settledSorts();
    assert.equal((await scope.store.rules.list()).length, 1);
  } finally { gate = null; release(); }
});

test("WHAT THE MODEL MAY NOT WRITE IS HELD FOR THE READER: STORED, LISTED, APPROVED OR DISMISSED", async () => {
  const { scope, cats, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  await tx("COFFEE BEANS ROASTERY", -12, cats.Food);   // makes "COFFEE" a re-file: held
  await tx("GYM CLUB 1", -30);
  answer = [
    p("COFFEE", "Coffee", "high", ["COFFEE SHOP 1"]),
    p("GYM CLUB", "Coffee", "medium", ["GYM CLUB 1"]),
  ];
  const out = await ai.sortUncategorised(systemContext(scope), undefined);
  assert.equal(out.proposals.length, 2);

  const queue = await getNeedsReview(sessionContext(scope), {});
  assert.deepEqual(queue.held.map((h) => h.pattern).sort(), ["COFFEE", "GYM CLUB"]);
  assert.match(queue.held.find((h) => h.pattern === "COFFEE")!.reason, /already categorised/i);

  // Dismissing writes nothing.
  await ai.resolveHeldProposals(sessionContext(scope), { patterns: ["COFFEE"], approve: false });
  assert.deepEqual((await scope.store.rules.list()), []);
  assert.deepEqual((await ai.heldProposals(scope)).map((h) => h.pattern), ["GYM CLUB"]);

  // Approving writes the reader's Rule, confirmed, and leaves the list.
  const done = await ai.resolveHeldProposals(sessionContext(scope), { patterns: ["GYM CLUB"], approve: true });
  assert.equal(done.rulesAdded, 1);
  const [rule] = await scope.store.rules.list();
  assert.equal(rule!.author, "reader");
  assert.equal(rule!.confirmed, true);
  assert.deepEqual(await ai.heldProposals(scope), []);
  await assert.rejects(
    () => ai.resolveHeldProposals(sessionContext(scope), { patterns: ["GYM CLUB"], approve: true }),
  );
});

test("A DRY RUN STORES NO RULE AND HOLDS NOTHING", async () => {
  const { scope, tx } = await fresh();
  await tx("GYM CLUB 1", -30);
  answer = [p("GYM CLUB", "Coffee", "medium", ["GYM CLUB 1"])];
  const out = await ai.sortUncategorised(systemContext(scope), undefined, { dryRun: true });
  assert.equal(out.proposals.length, 1);
  assert.deepEqual(await ai.heldProposals(scope), []);
  assert.deepEqual(await scope.store.rules.list(), []);
});

/* ------------- WHO MAY CAUSE A SORT, AND WHAT A RETRY COSTS (security audit) ------------- */

const tokenCtx = (scope: Awaited<ReturnType<typeof fresh>>["scope"], permissions: string[]) =>
  ({ scope, actor: { kind: "PAT" as const, id: "tok", permissions } }) as never;

test("AN IMPORT OR SYNC STARTED BY A TOKEN SORTS ONLY IF THAT TOKEN COULD HAVE STARTED THE SORT (X-f8d9e507f3, X-fe5c75a864)", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];
  await saveProfile(scope, { preferences: { aiEnabled: true } });

  for (const held of [
    ["khipu.imports.write"],
    ["khipu.sources.write"],
    ["khipu.imports.write", "khipu.rules.write", "khipu.ai.write"],          // no model-input reads
    ["khipu.imports.write", "khipu.ai.write", "khipu.transactions.read", "khipu.categories.read"], // no rules.write
  ]) {
    ai.sortAfterSync(tokenCtx(scope, held));
    await ai.settledSorts();
    assert.equal(modelCalls, 0, `${held.join(",")} caused a model call`);
    assert.deepEqual(await scope.store.rules.list(), []);
  }

  ai.sortAfterSync(tokenCtx(scope, [
    "khipu.imports.write", "khipu.rules.write", "khipu.ai.write", "khipu.transactions.read", "khipu.categories.read",
  ]));
  await ai.settledSorts();
  assert.equal(modelCalls, 1, "a token that holds every Permission of the sort may cause it");
  assert.equal((await scope.store.rules.list()).length, 1);
});

test("TWO SORTS AT ONCE ARE ONE MODEL CALL: the second is refused before it pays (F-a3cce69c8c)", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];
  let release!: () => void;
  gate = new Promise<void>((r) => { release = r; });
  try {
    const first = ai.sortUncategorised(sessionContext(scope), undefined);
    await new Promise((r) => setTimeout(r, 20));
    await assert.rejects(ai.sortUncategorised(sessionContext(scope), undefined), OperationRefused);
    /* …and so is the sort an import would start while one runs. */
    ai.sortAfterSync(sessionContext(scope));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(modelCalls, 1);
    release();
    await first;
  } finally { gate = null; release(); }
  // The guard is released: a later sort is allowed again.
  await tx("COFFEE SHOP 2", -6);
  await ai.sortUncategorised(sessionContext(scope), undefined);
  assert.equal(modelCalls, 2);
});

test("A RETRY WITH THE SAME Idempotency-Key IS THE STORED ANSWER AND PAYS NOTHING (F-a3cce69c8c)", async () => {
  const { scope, tx } = await fresh();
  await tx("COFFEE SHOP 1", -5);
  answer = [p("COFFEE SHOP", "Coffee", "high", ["COFFEE SHOP 1"])];
  const report: { replayed?: boolean } = {};
  const first = await ai.sortUncategorised(sessionContext(scope), undefined, { idempotencyKey: "k1" });
  assert.equal(modelCalls, 1);
  const again = await ai.sortUncategorised(sessionContext(scope), undefined, { idempotencyKey: "k1", report });
  assert.equal(modelCalls, 1, "the retry asked the model again");
  assert.equal(report.replayed, true);
  assert.deepEqual(again, first);
});
