import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE JOB AND AI TOOLS (khipu-private#275). NOTHING HERE REACHES A BANK, A PRICE FEED OR A MODEL:
   the sync adapter is a stub pushed into the registry, `syncPrices` and the model client
   are replaced BEFORE the harness is imported (the harness imports the route that reaches
   them), as the API's own jobs and ai tests do. A held stub is what lets a test stand
   inside a running job.

   Proved: start + wait returns the result link; a wait never outlasts its bound and says
   the job is still running; a duplicate sync is an isError naming the running job; an AI
   tool with no model connected is an isError and started nothing; an acceptance preview
   changes nothing and its confirm commits once.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "cd".repeat(32);

let permits = 0;
const release = () => { permits++; };
const realSync = await import("@/lib/prices/sync");
mock.module("@/lib/prices/sync", {
  namedExports: {
    ...realSync,
    syncPrices: async () => {
      while (permits === 0) await new Promise((r) => setTimeout(r, 5));
      permits--;
      return { securities: 3, resolved: 1, unresolved: [], pricesWritten: 10, fxWritten: 2, holdingsValued: 5, warnings: [], conflicts: [] };
    },
  },
} as Parameters<typeof mock.module>[1]);

let modelCalls = 0;
const realAi = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...realAi,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      const base = { model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.002, generationId: null };
      switch (o.schema.name) {
        case "rule_proposals":
          return { ...base, data: { proposals: [{
            kind: "contains", value: "COFFEE", category: "Coffee", bucket: "variable",
            confidence: "high", reasoning: "a coffee shop", matches: ["COFFEE SHOP"],
          }] } };
        case "category_assignments":
          return { ...base, data: { assignments: [{ merchant: "COFFEE SHOP", category: "Coffee", confidence: "high", reasoning: "r" }] } };
        default: throw new Error(`unexpected schema ${o.schema.name}`);
      }
    },
  },
} as Parameters<typeof mock.module>[1]);

const { startMcp, textOf } = await import("./harness");
const { ADAPTERS } = await import("@/lib/sources/registry");
const { saveCredentials, setStatus } = await import("@/lib/sources/credentials");
type Harness = Awaited<ReturnType<typeof startMcp>>;
type SourceAdapter = (typeof ADAPTERS)[number];

type Stub = { id: string; hold(): void; release(): void };

function stub(): Stub {
  const id = `stub-${randomUUID().slice(0, 8)}`;
  let held = false;
  ADAPTERS.push({
    id, name: `Stub ${id}`, kind: "api", category: "bank",
    capabilities: {} as SourceAdapter["capabilities"], description: "A stub", setupHint: "",
    credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
    test: async () => ({ ok: true, detail: "Stub account" }),
    fetch: async () => {
      while (held) await new Promise((r) => setTimeout(r, 5));
      return { accounts: [], transactions: [], holdings: [], warnings: [] };
    },
  } as SourceAdapter);
  return { id, hold: () => { held = true; }, release: () => { held = false; } };
}

const connect = async (mcp: Harness, s: Stub) => {
  await saveCredentials(mcp.scope, s.id, { apiKey: "secret-key-1234" });
  await setStatus(mcp.scope, s.id, "connected", "ok", true);
};

type Job = { id: string; kind: string; status: string; result_href?: string };
type Waited = { state: string; waited_seconds: number; job: Job; result?: Record<string, unknown> };

const JOBS: Parameters<typeof startMcp>[0] = { permissions: ["khipu.sources.write", "khipu.portfolio.write", "khipu.jobs.read"] };

const AI: Parameters<typeof startMcp>[0] = {
  permissions: [
    "khipu.ai.write", "khipu.transactions.read", "khipu.categories.read", "khipu.jobs.read",
    "khipu.rules.write", "khipu.categories.write", "khipu.transactions.write", "khipu.rules.read",
  ],
};

async function seedAi(mcp: Harness, key = true) {
  const { scope } = mcp;
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  const coffee = await scope.store.categories.create({ name: "Coffee", slug: "coffee", bucket: "variable" });
  if (key) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  return { coffee: coffee.id };
}

test("START A SYNC, THEN WAIT: THE JOB FINISHES", async () => {
  const mcp = await startMcp(JOBS);
  try {
    const s = stub(); await connect(mcp, s);
    const started = await mcp.callTool("start_sync", { source_id: s.id });
    assert.notEqual(started.isError, true, textOf(started));
    const { jobs, skipped } = started.structuredContent as { jobs: Job[]; skipped: string[] };
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.kind, "sync");
    assert.deepEqual(skipped, []);
    assert.match(textOf(started), /wait_for_job/);

    const done = await mcp.callTool("wait_for_job", { id: jobs[0]!.id });
    const w = done.structuredContent as Waited;
    assert.equal(w.state, "FINISHED");
    assert.equal(w.job.status, "done");
  } finally { await mcp.close(); }
});

test("start_sync NAMES EXACTLY ONE OF source_id AND all", async () => {
  const mcp = await startMcp(JOBS);
  try {
    assert.equal((await mcp.callTool("start_sync", {})).isError, true);
    assert.equal((await mcp.callTool("start_sync", { source_id: "x", all: true })).isError, true);
  } finally { await mcp.close(); }
});

test("A DUPLICATE SYNC IS AN ERROR NAMING THE RUNNING JOB, NOT A RETRY", async () => {
  const mcp = await startMcp(JOBS);
  try {
    const s = stub(); s.hold(); await connect(mcp, s);
    const first = await mcp.callTool("start_sync", { source_id: s.id });
    const id = (first.structuredContent as { jobs: Job[] }).jobs[0]!.id;
    const before = mcp.requests.filter((r) => r === "POST /api/syncs").length;

    const again = await mcp.callTool("start_sync", { source_id: s.id });
    assert.equal(again.isError, true);
    assert.match(textOf(again), /already running/i);
    assert.match(textOf(again), new RegExp(`job ${id}\\b`));
    assert.equal(mcp.requests.filter((r) => r === "POST /api/syncs").length, before + 1, "asked once, not retried");
    s.release();
    await mcp.callTool("wait_for_job", { id });
  } finally { await mcp.close(); }
});

test("A WAIT NEVER OUTLASTS ITS BOUND AND SAYS THE JOB IS STILL RUNNING; THEN THE LINK", async () => {
  const mcp = await startMcp(JOBS);
  try {
    const started = await mcp.callTool("refresh_prices");
    assert.notEqual(started.isError, true, textOf(started));
    const id = (started.structuredContent as { job: Job }).job.id;

    const waiting = await mcp.callTool("wait_for_job", { id, max_seconds: 3 });
    const a = waiting.structuredContent as Waited;
    assert.equal(a.state, "STILL_RUNNING");
    assert.ok(a.waited_seconds >= 3 && a.waited_seconds <= 3.5, String(a.waited_seconds));
    assert.ok(!("result_href" in a.job));
    assert.match(textOf(waiting), /still running/i);
    assert.ok(mcp.sleeps.reduce((x, y) => x + y, 0) <= 3000);

    // The hard cap: a model asking for ten minutes gets one.
    const before = mcp.sleeps.length;
    const capped = await mcp.callTool("wait_for_job", { id, max_seconds: 600 });
    assert.equal((capped.structuredContent as Waited).state, "STILL_RUNNING");
    assert.ok(mcp.sleeps.slice(before).reduce((x, y) => x + y, 0) <= 60_000);

    release();
    const done = await mcp.callTool("wait_for_job", { id });
    const b = done.structuredContent as Waited;
    assert.equal(b.state, "FINISHED");
    assert.equal(b.job.result_href, `/api/jobs/${id}/result`);
    assert.match(textOf(done), new RegExp(`/api/jobs/${id}/result`));
  } finally { await mcp.close(); }
});

test("A SECOND PRICE REFRESH WHILE ONE RUNS IS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp(JOBS);
  try {
    const first = await mcp.callTool("refresh_prices");
    const id = (first.structuredContent as { job: Job }).job.id;
    const again = await mcp.callTool("refresh_prices");
    assert.equal(again.isError, true);
    assert.match(textOf(again), new RegExp(`job ${id}\\b`));
    release();
    await mcp.callTool("wait_for_job", { id });
  } finally { await mcp.close(); }
});

test("AI TOOLS ARE REFUSED CLEANLY WHEN NO MODEL IS CONNECTED, AND START NOTHING", async () => {
  const mcp = await startMcp(AI);
  try {
    await seedAi(mcp, false);
    const before = modelCalls;
    for (const tool of ["suggest_rules", "suggest_categories"]) {
      const r = await mcp.callTool(tool);
      assert.equal(r.isError, true, tool);
      assert.match(textOf(r), /not connected/i);
    }
    assert.deepEqual(await mcp.scope.store.jobs.listRecent(5), []);
    assert.equal(modelCalls, before);
  } finally { await mcp.close(); }
});

test("SUGGEST RULES, WAIT FOR THE PROPOSALS, ACCEPT: A PREVIEW CHANGES NOTHING, A CONFIRM COMMITS ONCE", async () => {
  const mcp = await startMcp(AI);
  try {
    await seedAi(mcp);
    const started = await mcp.callTool("suggest_rules");
    assert.notEqual(started.isError, true, textOf(started));
    const id = (started.structuredContent as { job: Job }).job.id;
    const done = (await mcp.callTool("wait_for_job", { id })).structuredContent as Waited;
    assert.equal(done.state, "FINISHED");
    const proposals = done.result!.rule_proposals as { pattern: string; category: string; bucket: string; reasoning: string }[];
    assert.equal(proposals.length, 1);
    assert.deepEqual(await mcp.scope.store.rules.list(), [], "suggesting wrote nothing");

    const args = { proposals: proposals.map((p) => ({ pattern: p.pattern, category: p.category, bucket: p.bucket })) };
    const preview = await mcp.callTool("accept_rule_suggestions", args);
    assert.notEqual(preview.isError, true, textOf(preview));
    const p = preview.structuredContent as { status: string; confirmation: string; result: { rules_added: number; recategorised: number } };
    assert.equal(p.status, "PREVIEW");
    assert.equal(p.result.rules_added, 1);
    assert.equal(p.result.recategorised, 1);
    assert.deepEqual(await mcp.scope.store.rules.list(), [], "a preview stored no rule");
    assert.equal((await mcp.scope.store.reports.uncategorisedTransactions()).length, 1);

    const committed = await mcp.callTool("accept_rule_suggestions", { ...args, confirm: p.confirmation });
    assert.equal((committed.structuredContent as { status: string }).status, "COMMITTED");
    assert.equal((await mcp.scope.store.rules.list()).length, 1);
    assert.equal((await mcp.scope.store.reports.uncategorisedTransactions()).length, 0);

    await mcp.callTool("accept_rule_suggestions", { ...args, confirm: p.confirmation });
    assert.equal((await mcp.scope.store.rules.list()).length, 1, "the same confirmation wrote nothing more");
  } finally { await mcp.close(); }
});

test("SUGGEST CATEGORIES, WAIT, ACCEPT A PICK: PREVIEW CHANGES NOTHING, CONFIRM FILES ONCE", async () => {
  const mcp = await startMcp(AI);
  try {
    await seedAi(mcp);
    const started = await mcp.callTool("suggest_categories");
    assert.notEqual(started.isError, true, textOf(started));
    const id = (started.structuredContent as { job: Job }).job.id;
    const done = (await mcp.callTool("wait_for_job", { id })).structuredContent as Waited;
    assert.equal(done.state, "FINISHED");
    const proposals = done.result!.category_proposals as { merchant: string; category_id: string }[];
    assert.equal(proposals.length, 1);

    const args = { picks: proposals.map((p) => ({ merchant: p.merchant, category_id: p.category_id })) };
    const preview = await mcp.callTool("accept_category_suggestions", args);
    assert.notEqual(preview.isError, true, textOf(preview));
    const p = preview.structuredContent as { status: string; confirmation: string; result: { filed: number } };
    assert.equal(p.status, "PREVIEW");
    assert.equal(p.result.filed, 1);
    assert.equal((await mcp.scope.store.reports.uncategorisedTransactions()).length, 1, "a preview filed nothing");

    await mcp.callTool("accept_category_suggestions", { ...args, confirm: p.confirmation });
    assert.equal((await mcp.scope.store.reports.uncategorisedTransactions()).length, 0);
    const again = await mcp.callTool("accept_category_suggestions", { ...args, confirm: p.confirmation });
    assert.notEqual(again.isError, true);
  } finally { await mcp.close(); }
});

test("THE TOOLS ARE LISTED ONLY TO A TOKEN THAT HOLDS THEIR PERMISSIONS", async () => {
  const mcp = await startMcp({ permissions: ["khipu.jobs.read"] });
  try {
    const names = (await mcp.client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("wait_for_job"));
    for (const n of ["start_sync", "refresh_prices", "suggest_rules", "suggest_categories", "accept_rule_suggestions", "accept_category_suggestions"]) {
      assert.ok(!names.includes(n), n);
    }
  } finally { await mcp.close(); }
});
