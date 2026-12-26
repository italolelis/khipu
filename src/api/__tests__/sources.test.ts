import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { ADAPTERS } from "@/lib/sources/registry";
import { saveCredentials, setStatus } from "@/lib/sources/credentials";
import type { FetchResult, SourceAdapter } from "@/lib/sources/types";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   SOURCES AND SYNCS OVER HTTP (khipu-private#248), through `callApi`, so every response is
   also checked against the spec. NO TEST HERE REACHES A BANK: the adapters are
   stubs pushed into the registry, and a stub can be held open, which is what
   makes "a second sync while one runs" something a test can stand inside.

   Pinned: `202` with `Location` and a job; a duplicate is `409 already-running`;
   `all` skips what runs and starts the rest; a dry run starts and stores nothing;
   disconnect is `204` and audited with the token that did it; a token belonging
   to one user sees none of another's connections; and storing credentials is not
   an operation of the API at all.
--------------------------------------------------------------------------- */

const PROBLEMS = "https://khipu.money/problems/";
const empty: FetchResult = { accounts: [], transactions: [], holdings: [], warnings: [] };

type Stub = { id: string; fetches: number; hold(): void; release(): void };

function stub(testOk = true): Stub {
  const id = `stub-${randomUUID().slice(0, 8)}`;
  let held = false;
  const s: Stub = { id, fetches: 0, hold: () => { held = true; }, release: () => { held = false; } };
  const adapter: SourceAdapter = {
    id, name: `Stub ${id}`, kind: "api", category: "bank",
    capabilities: {} as SourceAdapter["capabilities"], description: "A stub", setupHint: "",
    credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
    test: async () => (testOk ? { ok: true, detail: "Stub account" } : { ok: false, error: "bad key" }),
    fetch: async () => {
      s.fetches++;
      while (held) await new Promise((r) => setTimeout(r, 5));
      return empty;
    },
  };
  ADAPTERS.push(adapter);
  return s;
}

async function owner(permissions: Permission[] = ["khipu.sources.read", "khipu.sources.write", "khipu.jobs.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `src-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

async function connect(scope: Scope, s: Stub, status = "connected") {
  await saveCredentials(scope, s.id, { apiKey: "secret-key-1234" });
  await setStatus(scope, s.id, status, "ok", true);
}

type Wire = { id: string; kind: string; target: string | null; status: string; message: string | null; dry_run?: boolean };
type Started = { items: Wire[]; skipped: string[]; dry_run?: boolean };

async function settled(headers: Record<string, string>, id: string): Promise<Wire> {
  for (let i = 0; i < 300; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Wire).status !== "running") return r.body as Wire;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

const tokenRows = async (scope: Scope) => (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

test("CONNECTIONS ARE LISTED WITH THEIR STATE AND NO SECRET, AND ONLY THEIR OWNER'S", async () => {
  const a = await owner(); const b = await owner();
  const s1 = stub(); const s2 = stub();
  await connect(a.scope, s1, "configured");
  await connect(a.scope, s2, "connected");
  await saveCredentials(a.scope, "not-a-source", { apiKey: "sk-or-1" });

  const r = await callApi("GET", "/api/connections", { headers: a.headers });
  assert.equal(r.status, 200);
  const items = (r.body as { items: Array<{ source_id: string; state: string; source_name: string }> }).items;
  const mine = new Map(items.map((i) => [i.source_id, i]));
  assert.equal(mine.get(s1.id)?.state, "CONFIGURED");
  assert.equal(mine.get(s2.id)?.state, "CONNECTED");
  assert.equal(mine.has("not-a-source"), false, "a stored key that is no Source is not a bank");
  assert.ok(!JSON.stringify(r.body).includes("secret-key-1234"));

  const theirs = await callApi("GET", "/api/connections", { headers: b.headers });
  assert.deepEqual((theirs.body as { items: unknown[] }).items, []);
});

test("A SYNC IS 202 WITH A LOCATION, A SECOND WHILE IT RUNS IS 409, THEN THE JOB FINISHES", async () => {
  const { scope, tokenId, headers } = await owner();
  const s = stub(); s.hold();
  await connect(scope, s);

  const first = await callApi("POST", "/api/syncs", { headers, json: { source_id: s.id } });
  assert.equal(first.status, 202);
  const body = first.body as Started;
  assert.equal(body.items.length, 1);
  assert.equal(body.items[0].kind, "sync");
  assert.equal(body.items[0].target, s.id);
  assert.equal(first.headers.get("location"), `/api/jobs/${body.items[0].id}`);

  const again = await callApi("POST", "/api/syncs", { headers, json: { source_id: s.id } });
  assert.equal(again.status, 409);
  assert.equal((again.body as { type: string }).type, `${PROBLEMS}already-running`);

  const audit = await tokenRows(scope);
  assert.deepEqual(audit.map((r) => [r.actorId, r.operation, r.target]),
    [[tokenId, "requestSync", `job:${body.items[0].id}`]]);

  s.release();
  const done = await settled(headers, body.items[0].id);
  assert.equal(done.status, "done", done.message ?? "");
  assert.equal(s.fetches, 1, "the refused request pulled nothing");
});

test("SYNC ALL STARTS ONE JOB PER CONNECTED SOURCE, LISTS WHAT WAS RUNNING, AND POINTS AT /jobs", async () => {
  const { scope, headers } = await owner();
  const a = stub(); const b = stub();
  await connect(scope, a); await connect(scope, b);
  a.hold();

  const first = await callApi("POST", "/api/syncs", { headers, json: { all: true, range: "ALL" } });
  assert.equal(first.status, 202);
  const started = first.body as Started;
  assert.deepEqual(started.items.map((j) => j.target).sort(), [a.id, b.id].sort());
  assert.equal(first.headers.get("location"), "/api/jobs");
  await settled(headers, started.items.find((j) => j.target === b.id)!.id);

  const second = await callApi("POST", "/api/syncs", { headers, json: { all: true } });
  assert.equal(second.status, 202);
  assert.deepEqual((second.body as Started).skipped, [a.id]);

  const third = await callApi("POST", "/api/syncs", { headers, json: { source_id: a.id } });
  assert.equal(third.status, 409);
  a.release();
  await settled(headers, started.items.find((j) => j.target === a.id)!.id);
});

test("A SYNC BODY NAMES EXACTLY ONE OF source_id AND all", async () => {
  const { headers } = await owner();
  for (const json of [{}, { all: true, source_id: "bunq" }, { range: "ALL" }]) {
    const r = await callApi("POST", "/api/syncs", { headers, json });
    assert.equal(r.status, 400, JSON.stringify(json));
  }
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { all: false } })).status, 400);
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { all: true, range: "decade" } })).status, 400);
});

test("UNKNOWN IS 404, NOT CONNECTED AND NOTHING TO SYNC ARE 422", async () => {
  const { headers, scope } = await owner();
  const s = stub();
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { source_id: "nope" } })).status, 404);
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { source_id: s.id } })).status, 422);
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { all: true } })).status, 422);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
});

test("A SYNC DRY RUN STARTS NOTHING, LEAVES NO JOB AND NO AUDIT ROW, AND SAYS SO", async () => {
  const { scope, headers } = await owner();
  const s = stub();
  await connect(scope, s);
  const r = await callApi("POST", "/api/syncs?dry_run=true", { headers, json: { all: true } });
  assert.equal(r.status, 202);
  assert.equal((r.body as Started).dry_run, true);
  assert.equal(r.headers.get("dry-run"), "true");
  assert.equal((r.body as Started).items.length, 1);
  assert.equal(s.fetches, 0);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  assert.deepEqual(await tokenRows(scope), []);
});

test("A TEST ANSWERS 200 WITH THE VERDICT: A BAD KEY IS ok:false, NOT AN ERROR", async () => {
  const { scope, tokenId, headers } = await owner();
  const bad = stub(false); const good = stub();
  await connect(scope, bad); await connect(scope, good, "configured");

  const dry = await callApi("POST", `/api/connections/${bad.id}/tests?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.equal((await scope.store.connections.find(bad.id))?.status, "connected", "a dry run records nothing");

  const r = await callApi("POST", `/api/connections/${bad.id}/tests`, { headers });
  assert.equal(r.status, 200);
  const body = r.body as { ok: boolean; detail: string; connection: { state: string; last_tested_at: string } };
  assert.deepEqual([body.ok, body.detail, body.connection.state], [false, "bad key", "ERROR"]);
  assert.ok(body.connection.last_tested_at);
  assert.deepEqual((await tokenRows(scope)).map((x) => [x.actorId, x.operation, x.target]),
    [[tokenId, "recordConnectionTest", `connection:${bad.id}`]]);

  const ok = await callApi("POST", `/api/connections/${good.id}/tests`, { headers });
  assert.equal((ok.body as { connection: { state: string } }).connection.state, "CONNECTED");
});

test("A TEST OF AN UNCONNECTED OR UNKNOWN SOURCE IS 404", async () => {
  const { headers } = await owner();
  const s = stub();
  assert.equal((await callApi("POST", `/api/connections/${s.id}/tests`, { headers })).status, 404);
  assert.equal((await callApi("POST", "/api/connections/nope/tests", { headers })).status, 404);
});

test("DISCONNECT IS 200 AND AUDITED WITH THE TOKEN; A DRY RUN LEAVES IT; ANOTHER USER'S IS 404", async () => {
  const a = await owner(); const b = await owner();
  const s = stub();
  await connect(a.scope, s);

  assert.equal((await callApi("DELETE", `/api/connections/${s.id}`, { headers: b.headers })).status, 404);
  const dry = await callApi("DELETE", `/api/connections/${s.id}?dry_run=true`, { headers: a.headers });
  assert.equal(dry.status, 200);
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.ok(await a.scope.store.connections.find(s.id));

  assert.equal((await callApi("DELETE", `/api/connections/${s.id}`, { headers: a.headers })).status, 200);
  assert.equal(await a.scope.store.connections.find(s.id), undefined);
  assert.deepEqual((await tokenRows(a.scope)).map((x) => [x.actorId, x.operation, x.target]),
    [[a.tokenId, "disconnectSource", `connection:${s.id}`]]);
  assert.equal((await callApi("DELETE", `/api/connections/${s.id}`, { headers: a.headers })).status, 404);
});

test("EACH VERB NEEDS ITS PERMISSION: READ LISTS, WRITE CHANGES, NEITHER THE OTHER", async () => {
  const reader = await owner(["khipu.sources.read"]);
  const writer = await owner(["khipu.sources.write"]);
  const s = stub();
  await connect(reader.scope, s); await connect(writer.scope, s);

  assert.equal((await callApi("GET", "/api/connections", { headers: reader.headers })).status, 200);
  assert.equal((await callApi("GET", "/api/connections", { headers: writer.headers })).status, 403);
  for (const [method, path, json] of [
    ["POST", "/api/syncs", { all: true }],
    ["POST", `/api/connections/${s.id}/tests`, undefined],
    ["DELETE", `/api/connections/${s.id}`, undefined],
  ] as const) {
    assert.equal((await callApi(method, path, { headers: reader.headers, json })).status, 403, `${method} ${path}`);
  }
  assert.ok(await reader.scope.store.connections.find(s.id), "the refused delete removed nothing");
});

test("khipu.read COVERS THE LIST BUT NOT A SYNC", async () => {
  const { headers, scope } = await owner(["khipu.read"]);
  const s = stub(); await connect(scope, s);
  assert.equal((await callApi("GET", "/api/connections", { headers })).status, 200);
  assert.equal((await callApi("POST", "/api/syncs", { headers, json: { all: true } })).status, 403);
});

test("STORING CREDENTIALS HAS NO ROUTE: NOT A POST ON /connections, NOT A PUT", async () => {
  const { headers } = await owner(["khipu.read", "khipu.sources.write"]);
  for (const [method, path] of [["POST", "/api/connections"], ["PUT", "/api/connections/bunq"], ["POST", "/api/connections/bunq"]] as const) {
    const r = await callApi(method, path, { headers, json: { credentials: { apiKey: "x" } } });
    assert.ok(r.status === 404 || r.status === 405, `${method} ${path} answered ${r.status}`);
  }
});
