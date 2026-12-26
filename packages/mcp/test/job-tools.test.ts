import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE JOB TOOLS (khipu-private#275). NOTHING HERE REACHES A BANK OR A PRICE FEED: the sync
   adapter is a stub pushed into the registry and `syncPrices` is replaced BEFORE the harness
   is imported (the harness imports the route that reaches it), as the API's own jobs tests
   do. A held stub is what lets a test stand inside a running job.

   Proved: start + wait returns the result link; a wait never outlasts its bound and says
   the job is still running; a duplicate sync is an isError naming the running job; the
   four AI categorisation tools are gone (#178).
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
type Waited = { state: string; waited_seconds: number; job: Job };

const JOBS: Parameters<typeof startMcp>[0] = { permissions: ["khipu.sources.write", "khipu.portfolio.write", "khipu.jobs.read"] };

const AI: Parameters<typeof startMcp>[0] = {
  permissions: [
    "khipu.transactions.read", "khipu.categories.read", "khipu.jobs.read",
    "khipu.rules.write", "khipu.categories.write", "khipu.transactions.write", "khipu.rules.read",
  ],
};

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

test("THE CATEGORISATION TOOLS ARE GONE, EVEN FOR A TOKEN HOLDING EVERY PERMISSION THEY USED (#178)", async () => {
  /* Khipu calls no model (ADR-0043): an agent that wants help files the tail with
     `create_rule` instead. The token below holds every Permission the four tools ever
     asked for that still exists (`khipu.ai.*` was retired by #180), so their absence
     is the tools' and not the permission filter's. */
  const mcp = await startMcp(AI);
  try {
    const tools = (await mcp.client.listTools()).tools;
    const names = tools.map((t) => t.name);
    for (const n of ["suggest_rules", "suggest_categories", "accept_rule_suggestions", "accept_category_suggestions"]) {
      assert.ok(!names.includes(n), `${n} is still registered`);
    }
    assert.ok(names.includes("wait_for_job"));
    const wait = tools.find((t) => t.name === "wait_for_job")!;
    assert.doesNotMatch(JSON.stringify(wait), /suggest|proposal/i, "wait_for_job still promises a suggestion's proposals");
  } finally { await mcp.close(); }
});

test("THE TOOLS ARE LISTED ONLY TO A TOKEN THAT HOLDS THEIR PERMISSIONS", async () => {
  const mcp = await startMcp({ permissions: ["khipu.jobs.read"] });
  try {
    const names = (await mcp.client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("wait_for_job"));
    for (const n of ["start_sync", "refresh_prices"]) {
      assert.ok(!names.includes(n), n);
    }
  } finally { await mcp.close(); }
});
