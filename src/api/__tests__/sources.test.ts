import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { scopeFor, type Scope } from "@/lib/scope";
import { ADAPTERS } from "@/lib/sources/registry";
import { getCredentials, saveCredentials, setStatus } from "@/lib/sources/credentials";
import type { FetchResult, SourceAdapter, TestResult } from "@/lib/sources/types";
import { createDispatcher } from "@/api/dispatch";
import { handlers as apiHandlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";
import { phone } from "./phone";

/* ---------------------------------------------------------------------------
   SOURCES AND SYNCS OVER HTTP (khipu-private#248), through `callApi`, so every response is
   also checked against the spec. NO TEST HERE REACHES A BANK: the adapters are
   stubs pushed into the registry, and a stub can be held open, which is what
   makes "a second sync while one runs" something a test can stand inside.

   Pinned: `202` with `Location` and a job; a duplicate is `409 already-running`;
   `all` skips what runs and starts the rest; a dry run starts and stores nothing;
   disconnect is `204` and audited with the token that did it; a token belonging
   to one user sees none of another's connections; and storing credentials is for an
   App Session alone, whose key is written nowhere but the sealed Connection.
--------------------------------------------------------------------------- */

const PROBLEMS = "https://khipu.money/problems/";
const empty: FetchResult = { accounts: [], transactions: [], holdings: [], warnings: [] };

type Stub = { id: string; fetches: number; tests: number; hold(): void; release(): void };

/** `verdict`: what the bank answers a test with, or the error the adapter throws instead. */
function stub(verdict: TestResult | Error | false = { ok: true, detail: "Stub account" }): Stub {
  const id = `stub-${randomUUID().slice(0, 8)}`;
  let held = false;
  const s: Stub = { id, fetches: 0, tests: 0, hold: () => { held = true; }, release: () => { held = false; } };
  const adapter: SourceAdapter = {
    id, name: `Stub ${id}`, kind: "api", category: "bank",
    capabilities: {} as SourceAdapter["capabilities"], description: "A stub", setupHint: "",
    credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
    test: async () => {
      s.tests++;
      if (verdict instanceof Error) throw verdict;
      return verdict || { ok: false, error: "bad key" };
    },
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

/* --- #191: storing credentials, which only an App Session may do here --- */

/** Everything this process logs while `run` does, as one string. */
async function logged(run: () => Promise<unknown>): Promise<string> {
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => mock.method(console, m, () => {}));
  try { await run(); } finally { spies.forEach((s) => s.mock.restore()); }
  return spies.flatMap((s) => s.mock.calls).map((c) => inspect(c.arguments, { depth: 9 })).join("\n");
}

const SECRET = "secret-key-5678";
const put = (id: string, headers: Record<string, string>, query = "") =>
  callApi("PUT", `/api/connections/${id}${query}`, { headers, json: { credentials: { apiKey: SECRET } } });

test("AN APP SESSION CONNECTS A SOURCE, and the key is in no answer, log, audit row or stored reply", async () => {
  const { scope } = await owner();
  const s = stub();
  const app = await phone(scope);
  const headers = { ...app.headers, "Idempotency-Key": "retry-1" };

  let r!: Awaited<ReturnType<typeof put>>;
  const log = await logged(async () => { r = await put(s.id, headers); });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const body = r.body as { source_id: string; state: string; state_detail: string };
  assert.deepEqual([body.source_id, body.state, body.state_detail], [s.id, "CONNECTED", "Stub account"]);
  assert.equal((await getCredentials(scope, s.id))?.apiKey, SECRET, "a sync can open what was stored");

  const rows = await scope.store.audit.list(10);
  assert.deepEqual([rows[0].actor, rows[0].actorId, rows[0].operation, rows[0].target],
    ["APP_SESSION", app.id, "saveConnection", `connection:${s.id}`]);
  for (const said of [log, JSON.stringify(r.body), JSON.stringify(rows)]) assert.ok(!said.includes(SECRET));
  for (const op of ["connectSource", "saveConnection"]) {
    assert.equal(await scope.store.idempotency.find(op, "retry-1"), undefined, `${op} kept a record of the request`);
  }
});

test("A DRY RUN ASKS THE BANK AND STORES NOTHING", async () => {
  const { scope } = await owner();
  const s = stub();
  const r = await put(s.id, (await phone(scope)).headers, "?dry_run=true");
  assert.equal(r.status, 200);
  assert.equal((r.body as { dry_run?: boolean }).dry_run, true);
  assert.equal(r.headers.get("dry-run"), "true");
  assert.equal(s.tests, 1);
  assert.equal(await scope.store.connections.find(s.id), undefined);
});

test("A PAT OR AN AUTH0 TOKEN WITH EVERY PERMISSION IS 403, AND THE BANK IS NEVER ASKED", async () => {
  const permissions: Permission[] = ["khipu.read", "khipu.sources.read", "khipu.sources.write"];
  const { scope, headers } = await owner(permissions);
  const s = stub();
  const auth0 = createDispatcher({
    spec: loadSpec(), handlers: apiHandlers,
    authenticate: async () => ({ scope, actor: { kind: "AUTH0_TOKEN", clientId: "c", permissions } }),
  });
  const json = { credentials: { apiKey: SECRET } };
  for (const via of [undefined, auth0]) {
    const r = await callApi("PUT", `/api/connections/${s.id}`, { headers, json, via });
    assert.equal(r.status, 403);
    const problem = r.body as { type: string; detail: string; required_permission?: string };
    assert.equal(problem.type, `${PROBLEMS}forbidden`);
    assert.match(problem.detail, /signed-in session or the Khipu app/);
    assert.equal(problem.required_permission, undefined, "no Permission would have helped");
  }
  assert.equal(s.tests, 0);
  assert.equal(await scope.store.connections.find(s.id), undefined);
});

test("A REFUSED KEY IS 422 AND NOT STORED; a bank that repeats the key, or breaks, does not leak it", async () => {
  const { scope } = await owner();
  const { headers } = await phone(scope);
  /* What `fetch` itself says of a key pasted with a line break, and what a server that
     quotes the request back says: both reach `test()` as an error's message. */
  const quoting = stub({ ok: false, error: `invalid header value "${SECRET}"` });
  const throwing = stub(new Error(`socket closed sending ${SECRET}`));
  const refused = await put(quoting.id, headers);
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /Could not connect: invalid header value/);
  assert.ok(!JSON.stringify(refused.body).includes(SECRET));

  let broke!: Awaited<ReturnType<typeof put>>;
  const log = await logged(async () => { broke = await put(throwing.id, headers); });
  assert.equal(broke.status, 500);
  assert.match(log, /socket closed sending/, "the operator still learns what broke");
  assert.ok(!log.includes(SECRET) && !JSON.stringify(broke.body).includes(SECRET));

  for (const id of [quoting.id, throwing.id]) assert.equal(await scope.store.connections.find(id), undefined);
});

test("TESTING A STORED KEY RECORDS THE BANK'S ANSWER WITHOUT THE KEY", async () => {
  const { scope, headers } = await owner();
  const s = stub({ ok: false, error: "no such key: secret-key-1234" });
  await connect(scope, s);
  const r = await callApi("POST", `/api/connections/${s.id}/tests`, { headers });
  assert.match((r.body as { detail: string }).detail, /^no such key: /);
  assert.ok(!JSON.stringify(r.body).includes("secret-key-1234"));
  assert.ok(!(await scope.store.connections.find(s.id))?.statusDetail?.includes("secret-key-1234"));
});

test("A BODY THE CONTRACT REFUSES IS NAMED BY FIELD, NEVER BY VALUE; an unknown Source is 404", async () => {
  const { scope } = await owner();
  const { headers } = await phone(scope);
  const s = stub();
  for (const json of [{ apiKey: SECRET }, { credentials: SECRET }, { credentials: { apiKey: [SECRET] } }]) {
    const r = await callApi("PUT", `/api/connections/${s.id}`, { headers, json });
    assert.equal(r.status, 400);
    assert.ok(!JSON.stringify(r.body).includes(SECRET));
  }
  assert.equal((await put("nope", headers)).status, 404);
  assert.equal(s.tests, 0);
});

/* --- end #191 --- */

/* --- #206: the Sources that connect with a key. Expected by hand: a list derived the way
   the code derives it could never disagree with it. --- */

type Field = { name: string; label: string; required: boolean; secret: boolean; options?: string[] };
type Listed = { id: string; name: string; fields: Field[] };

test("EVERY SOURCE THAT TAKES A KEY IS LISTED WITH ITS FIELDS, and no file or Aggregator bank is", async () => {
  const { headers } = await owner(["khipu.sources.read"]);
  const r = await callApi("GET", "/api/sources", { headers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const items = (r.body as { items: Listed[] }).items.filter((s) => !s.id.startsWith("stub-"));
  const shape = Object.fromEntries(items.map((s) => [
    s.id, s.fields.map((f) => `${f.name}${f.required ? "" : "?"}${f.secret ? " secret" : ""}`),
  ]));
  assert.deepEqual(shape, {
    bunq: ["apiKey secret", "ownIbans?"],
    trading212: ["apiKey secret", "apiSecret? secret", "environment?"],
    kraken: ["apiKey secret", "apiSecret secret"],
    binance: ["apiKey secret", "apiSecret secret"],
  });
  const environment = items.find((s) => s.id === "trading212")!.fields.at(-1)!;
  assert.deepEqual([environment.label, environment.options], ["Environment", ["live", "demo"]]);
  assert.equal("options" in items.find((s) => s.id === "bunq")!.fields[1]!, false);
});

test("LISTING SOURCES NEEDS khipu.sources.read", async () => {
  const { headers } = await owner(["khipu.jobs.read"]);
  assert.equal((await callApi("GET", "/api/sources", { headers })).status, 403);
});

test("A VALUE OUTSIDE A FIELD'S OPTIONS IS REFUSED BEFORE THE BANK IS ASKED, never read as the default", async () => {
  const { scope } = await owner();
  const { headers } = await phone(scope);
  const s = stub();
  const adapter = ADAPTERS.find((a) => a.id === s.id)!;
  adapter.credentialFields!.push({ key: "environment", label: "Environment", type: "text", required: false, options: ["live", "demo"] });
  const send = (environment: string) => callApi("PUT", `/api/connections/${s.id}`, {
    headers, json: { credentials: { apiKey: SECRET, environment } },
  });
  const refused = await send("Demo");
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /Environment must be one of live, demo/);
  assert.equal(s.tests, 0);
  assert.equal((await send("demo")).status, 200);
});
/* --- end #206 --- */
