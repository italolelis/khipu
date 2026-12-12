import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   JOBS OVER HTTP (khipu-private#247), through `callApi`, so every response is also checked
   against the spec. This is the file later slow Operations copy: it pins the
   202-and-job pattern.

     - the request answers `202` with `Location` at the job, the work not awaited;
     - a second request while one runs is `409 already-running`, not a second pull;
     - a finished job links to its result for 24 hours and then the result is gone;
     - a dry run starts nothing and leaves no job row;
     - one user never sees another's job.

   `syncPrices` is replaced, because the real one calls the network. It is held
   open by a promise the test releases, which is what makes "while one runs"
   something a test can stand inside. The mock is installed BEFORE the harness is
   imported: the harness imports the route, which imports the Operation, which
   imports the module being replaced.
--------------------------------------------------------------------------- */

/* A permit per finished refresh. `release()` may run before the job reaches
   `syncPrices` (the work starts after a heartbeat write), so it banks a permit
   rather than resolving a promise that does not exist yet. */
let permits = 0;
const release = () => { permits++; };
let calls = 0;
/* A test that fails before its own `release()` would leave the held refresh polling
   for ever, and the open timer keeps the process (and every file queued behind it)
   alive until the runner gives up. Whatever happened, let the last one finish. */
after(() => { permits = Number.MAX_SAFE_INTEGER; });
/* Every OTHER export is the real one: the read model imports helpers from the
   same module, and a mock that offers only `syncPrices` breaks them at link time. */
const realSync = await import("@/lib/prices/sync");
mock.module("@/lib/prices/sync", {
  namedExports: {
    ...realSync,
    syncPrices: async () => {
      calls++;
      while (permits === 0) await new Promise((r) => setTimeout(r, 5));
      permits--;
      return { securities: 3, resolved: 1, unresolved: [{ name: "X", reason: "no ticker" }],
        pricesWritten: 10, fxWritten: 2, holdingsValued: 5, warnings: [], conflicts: [] };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");

const PROBLEMS = "https://khipu.money/problems/";

/* `portfolio.read` because a job row carries the data of what it worked on: reading a
   `prices` job's message or result, or dismissing it, needs the kind's own read
   Permission beside `jobs.*` (JOB_KIND_ACCESS in services/jobs.ts). */
async function owner(permissions: Parameters<typeof createToken>[1]["permissions"] =
  ["khipu.jobs.read", "khipu.jobs.write", "khipu.portfolio.write", "khipu.portfolio.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `j-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

type Wire = {
  id: string; kind: string; status: string; message: string | null; result_href: string | null;
  started_at: string; finished_at: string | null; dry_run?: boolean;
};

async function settled(headers: Record<string, string>, id: string): Promise<Wire> {
  for (let i = 0; i < 200; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Wire).status !== "running") return r.body as Wire;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

test("A PRICE REFRESH IS 202 WITH A LOCATION, A SECOND WHILE IT RUNS IS REFUSED, THEN IT FINISHES WITH A RESULT", async () => {
  const { scope, headers } = await owner();
  const first = await callApi("POST", "/api/price-refreshes", { headers });
  assert.equal(first.status, 202);
  const job = first.body as Wire;
  assert.equal(job.status, "running");
  assert.equal(first.headers.get("location"), `/api/jobs/${job.id}`);
  assert.equal(job.result_href, null);

  const again = await callApi("POST", "/api/price-refreshes", { headers });
  assert.equal(again.status, 409);
  assert.equal((again.body as { type: string }).type, `${PROBLEMS}already-running`);
  assert.equal(calls, 1, "the refused request started nothing");

  const audit = (await scope.store.audit.list(10)).filter((r) => r.actor === "PAT");
  assert.deepEqual(audit.map((r) => [r.operation, r.target]), [["requestPriceRefresh", `job:${job.id}`]]);

  release();
  const done = await settled(headers, job.id);
  assert.equal(done.status, "done");
  assert.equal(done.message, "1 newly resolved · 5 positions revalued · 1 without a price source");
  assert.equal(done.result_href, `/api/jobs/${job.id}/result`);

  const result = await callApi("GET", done.result_href!, { headers });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    positions_revalued: 5, newly_resolved: 1, without_price_source: 1, conflicts: [],
  });

  const list = await callApi("GET", "/api/jobs", { headers });
  assert.deepEqual((list.body as { items: Wire[] }).items.map((j) => j.id), [job.id]);
});

test("THE RESULT IS KEPT 24 HOURS AND THEN IT IS GONE, LINK AND PAYLOAD", async () => {
  const { scope, headers } = await owner();
  const started = await callApi("POST", "/api/price-refreshes", { headers });
  const id = (started.body as Wire).id;
  release();
  const done = await settled(headers, id);
  assert.ok(done.result_href);

  const stored = await scope.store.jobs.find(Number(id));
  const kept = stored!.resultExpiresAt! - stored!.finishedAt!;
  assert.equal(kept, 24 * 60 * 60);

  await scope.store.jobs.expireResults(stored!.resultExpiresAt! + 1);
  const after = await callApi("GET", `/api/jobs/${id}`, { headers });
  assert.equal(after.status, 200);
  assert.equal((after.body as Wire).result_href, null);
  const gone = await callApi("GET", `/api/jobs/${id}/result`, { headers });
  assert.equal(gone.status, 404);
});

test("DRY RUN STARTS NOTHING AND LEAVES NO JOB", async () => {
  const { scope, headers } = await owner();
  const before = calls;
  const r = await callApi("POST", "/api/price-refreshes?dry_run=true", { headers });
  assert.equal(r.status, 202);
  assert.equal((r.body as Wire).dry_run, true);
  assert.equal(calls, before);
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);
  assert.deepEqual((await scope.store.audit.list(10)).filter((x) => x.actor === "PAT"), []);
});

test("A JOB IS ITS OWNER'S: ANOTHER USER SEES NEITHER THE LIST NOR THE JOB", async () => {
  const a = await owner();
  const b = await owner();
  const started = await callApi("POST", "/api/price-refreshes", { headers: a.headers });
  const id = (started.body as Wire).id;
  release();
  await settled(a.headers, id);

  assert.deepEqual(((await callApi("GET", "/api/jobs", { headers: b.headers })).body as { items: unknown[] }).items, []);
  assert.equal((await callApi("GET", `/api/jobs/${id}`, { headers: b.headers })).status, 404);
  assert.equal((await callApi("GET", `/api/jobs/${id}/result`, { headers: b.headers })).status, 404);
  assert.equal((await callApi("DELETE", `/api/jobs/${id}`, { headers: b.headers })).status, 404);
});

test("A TOKEN WITHOUT THE PERMISSION IS REFUSED", async () => {
  const { headers } = await owner(["khipu.jobs.read"]);
  const r = await callApi("POST", "/api/price-refreshes", { headers });
  assert.equal(r.status, 403);
});

test("A FINISHED JOB CAN BE DISMISSED, A RUNNING ONE CANNOT", async () => {
  const { headers } = await owner();
  const started = await callApi("POST", "/api/price-refreshes", { headers });
  const id = (started.body as Wire).id;
  const running = await callApi("DELETE", `/api/jobs/${id}`, { headers });
  assert.equal(running.status, 422);

  release();
  await settled(headers, id);
  const dry = await callApi("DELETE", `/api/jobs/${id}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.equal((await callApi("GET", `/api/jobs/${id}`, { headers })).status, 200);
  assert.equal((await callApi("DELETE", `/api/jobs/${id}`, { headers })).status, 200);
  assert.equal((await callApi("GET", `/api/jobs/${id}`, { headers })).status, 404);
});

test("AN ID THAT IS NOT A NUMBER IS A 404, NOT A CRASH", async () => {
  const { headers } = await owner();
  assert.equal((await callApi("GET", "/api/jobs/not-a-job", { headers })).status, 404);
});
