import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   PROPERTY OVER HTTP (khipu-private#254), through `callApi`, so every response is also
   checked against the spec. What is proved:

     - a property, its costs and its valuations are created, read, changed and
       removed, each write answering the way the account writes do (201 with
       `Location`, merge patch, 204) and audited with the token that made it;
     - `dry_run` answers what the real call answers and leaves the store and the
       audit log as they were; an `Idempotency-Key` replays;
     - EVERY FIGURE IS KNOWN OR WITHHELD, the whole body walked for a hole;
     - A MANUAL VALUATION THAT A COMPUTED ONE DISAGREES WITH REACHES THE WIRE AS
       A CONFLICT, and the property is still carried at the manual one;
     - researching a value is a job: 202 with `Location`, a result, and nothing
       saved by researching;
     - one user never sees, changes or researches another's property.

   The two things that would reach out are replaced: the model call and the
   credential store (whose encryption key lives in `data/`, which a test must
   not touch). The mocks are installed BEFORE the harness is imported, because
   the harness imports the route, which imports the Operation.
--------------------------------------------------------------------------- */

let keyConnected = false;
let researchCalls = 0;
let researchReply: { value: number | null; basis: string } = { value: 300000, basis: "Published comparable sales in the district" };

const realCredentials = await import("@/lib/sources/credentials");
mock.module("@/lib/sources/credentials", {
  namedExports: {
    ...realCredentials,
    getCredentials: async () => (keyConnected ? { apiKey: "test-key" } : undefined),
    hasCredentials: async () => keyConnected,
  },
} as Parameters<typeof mock.module>[1]);

const realTasks = await import("@/lib/ai/tasks");
mock.module("@/lib/ai/tasks", {
  namedExports: {
    ...realTasks,
    researchValuation: async () => {
      researchCalls++;
      return {
        model: "test/model", promptTokens: 1, completionTokens: 1, costUsd: 0.001,
        rateDropped: [] as string[],
        proposal: {
          value: researchReply.value, low: null, high: null, asOf: "2026-02-01",
          confidence: "medium" as const, basis: researchReply.basis, url: null, dropped: [] as string[],
        },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { assertNoHoles } = await import("./figure-guard");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");

const PROBLEMS = "https://khipu.money/problems/";
const MERGE = "application/merge-patch+json";
const ALL = ["khipu.property.read", "khipu.property.write", "khipu.jobs.read"] as const;

async function owner(permissions: string[] = [...ALL]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `p-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" },
    name: "agent", permissions: permissions as Parameters<typeof createToken>[1]["permissions"],
  });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(100)).filter((r) => r.actor === "PAT");

const flat = { name: "Flat", country_code: "DE", purchase_price: 400000, contract_date: "2025-06-01" };

type Fig = { status: string; value?: { amount: number; currency: string } | number; reason?: string };
type Prop = {
  id: number; name: string; currency: string; status: string; value_basis: string;
  at_cost: Fig; value: Fig; base_value: Fig; base_currency: string; debt: Fig;
  conflicts: Array<{ manual: { id: number }; computed: { id: number; method: string }; difference_pct: Fig; message: string }>;
  dry_run?: boolean; address?: string; chosen_valuation_id?: number;
};

async function withProperty(extra: Record<string, unknown> = {}) {
  const o = await owner();
  const r = await callApi("POST", "/api/properties", { headers: o.headers, json: { ...flat, ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...o, id: (r.body as Prop).id };
}

const amount = (f: Fig) => (f.value as { amount: number }).amount;

/* ------------------------------- properties ------------------------------- */

test("CREATE ANSWERS 201 WITH LOCATION, FIGURES ARE KNOWN AND CARRY THEIR CURRENCY, AND ONE AUDIT ROW NAMES THE TOKEN", async () => {
  const { scope, tokenId, headers } = await owner();
  const r = await callApi("POST", "/api/properties", { headers, json: flat });
  assert.equal(r.status, 201);
  const p = r.body as Prop;
  assert.equal(r.headers.get("location"), `/api/properties/${p.id}`);
  assert.equal(p.status, "HELD");
  assert.equal(p.currency, "EUR", "the country's own currency by default");
  assert.deepEqual(p.at_cost, { status: "KNOWN", value: { amount: 400000, currency: "EUR" }, provenance: "REPORTED" });
  assert.equal(p.value_basis, "COST");
  assert.ok(!("dry_run" in p) && !("address" in p), "absent is absent, never null");

  const rows = await changes(scope);
  assert.deepEqual(rows.map((x) => [x.actor, x.actorId, x.operation, x.target]),
    [["PAT", tokenId, "createProperty", `property:${p.id}`]]);

  const read = await callApi("GET", `/api/properties/${p.id}`, { headers });
  assert.equal(read.status, 200);
  assertNoHoles(read.body);
  const list = await callApi("GET", "/api/properties", { headers });
  assertNoHoles(list.body);
  assert.equal((list.body as { items: Prop[] }).items.length, 1);
  assert.equal((await changes(scope)).length, 1, "reads append nothing");
});

test("A PROPERTY IN A CURRENCY WITH NO STORED RATE HAS ITS BASE FIGURES WITHHELD, WITH THE REASON", async () => {
  const { headers, id } = await withProperty({ currency: "BRL" });
  const r = await callApi("GET", `/api/properties/${id}`, { headers });
  assertNoHoles(r.body);
  const p = r.body as Prop;
  assert.equal(p.at_cost.status, "KNOWN");
  assert.equal(p.base_value.status, "WITHHELD");
  assert.match(p.base_value.reason ?? "", /no exchange rate is stored for BRL/);
  const list = (await callApi("GET", "/api/properties", { headers })).body as { unconvertible: Array<{ currency: string }> };
  assert.deepEqual(list.unconvertible.map((u) => u.currency), ["BRL"]);
});

test("DRY RUN: THE SAME BODY PLUS THE MARKER, AND NOTHING STORED OR LOGGED", async () => {
  const { scope, headers } = await owner();
  const dry = await callApi("POST", "/api/properties?dry_run=true", { headers, json: flat });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as Prop).dry_run, true);
  assert.equal((await scope.store.properties.list()).length, 0);
  assert.equal((await changes(scope)).length, 0);
});

test("A REFUSAL IS 422 WITH THE SENTENCE, EVEN ON A DRY RUN", async () => {
  const { headers } = await owner();
  const r = await callApi("POST", "/api/properties?dry_run=true", { headers, json: { ...flat, country_code: " " } });
  assert.equal(r.status, 422);
  assert.equal((r.body as { type: string }).type, `${PROBLEMS}refused`);
  assert.match((r.body as { detail: string }).detail, /needs a country/);
  /* A date that is not a date never reaches the Operation: the contract says so. */
  assert.equal((await callApi("POST", "/api/properties", { headers, json: { ...flat, contract_date: "2025-02-31" } })).status, 400);
});

test("SAME IDEMPOTENCY-KEY REPLAYS: ONE PROPERTY, ONE AUDIT ROW", async () => {
  const { scope, headers } = await owner();
  const h = { ...headers, "idempotency-key": "prop-1" };
  const first = await callApi("POST", "/api/properties", { headers: h, json: flat });
  const second = await callApi("POST", "/api/properties", { headers: h, json: flat });
  assert.deepEqual(second.body, first.body);
  assert.equal(second.headers.get("idempotent-replayed"), "true");
  assert.equal((await scope.store.properties.list()).length, 1);
  assert.equal((await changes(scope)).length, 1);
});

test("PATCH IS A MERGE PATCH: null CLEARS AN OPTIONAL MEMBER, A REQUIRED ONE CANNOT BE CLEARED", async () => {
  const { headers, id } = await withProperty({ address: "Example Street 1" });
  const patch = (body: unknown, query = "") =>
    callApi("PATCH", `/api/properties/${id}${query}`, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

  assert.equal(((await callApi("GET", `/api/properties/${id}`, { headers })).body as Prop).address, "Example Street 1");
  const renamed = await patch({ name: "Renamed", address: null });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as Prop).name, "Renamed");
  assert.ok(!("address" in (renamed.body as Prop)));
  assert.equal((await patch({ name: null })).status, 400);
  assert.equal((await patch({ colour: "red" })).status, 400);

  const dry = await patch({ name: "Preview" }, "?dry_run=true");
  assert.deepEqual([(dry.body as Prop).name, (dry.body as Prop).dry_run], ["Preview", true]);
  assert.equal(((await callApi("GET", `/api/properties/${id}`, { headers })).body as Prop).name, "Renamed");
});

test("DELETE IS 200, A DRY RUN KEEPS IT, AND THEN IT IS 404", async () => {
  const { headers, id, scope } = await withProperty();
  const dry = await callApi("DELETE", `/api/properties/${id}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.equal((await scope.store.properties.list()).length, 1);
  assert.equal((await callApi("DELETE", `/api/properties/${id}`, { headers })).status, 200);
  assert.equal((await callApi("GET", `/api/properties/${id}`, { headers })).status, 404);
});

/* ---------------------------------- costs --------------------------------- */

test("A PAID COST IS INCURRED AND COUNTS TOWARD AT COST; AN UNPAID ONE IS COMMITTED AND DOES NOT", async () => {
  const { scope, headers, id } = await withProperty();
  const paid = await callApi("POST", `/api/properties/${id}/costs`, {
    headers, json: { kind: "transfer-tax", amount: 26000, paid_on: "2025-07-01" },
  });
  assert.equal(paid.status, 201);
  const cost = paid.body as { id: number; state: string; purpose: string; amount: { amount: number; currency: string } };
  assert.equal(paid.headers.get("location"), `/api/properties/${id}/costs/${cost.id}`);
  assert.deepEqual([cost.state, cost.purpose, cost.amount], ["INCURRED", "ACQUISITION", { amount: 26000, currency: "EUR" }]);

  await callApi("POST", `/api/properties/${id}/costs`, { headers, json: { kind: "notary", amount: 3000, due_on: "2030-01-01" } });
  const p = (await callApi("GET", `/api/properties/${id}`, { headers })).body as Prop & { committed_costs: Fig };
  assert.equal(amount(p.at_cost), 426000);
  assert.equal(amount(p.committed_costs), 3000);

  const list = await callApi("GET", `/api/properties/${id}/costs`, { headers });
  assertNoHoles(list.body);
  assert.equal((list.body as { items: unknown[] }).items.length, 2);
  assert.equal((await changes(scope)).filter((r) => r.operation === "addCost").length, 2);
});

test("A COST NEEDS A DATE, AND ITS KIND MUST BE ONE THE APP KNOWS", async () => {
  const { headers, id } = await withProperty();
  const url = `/api/properties/${id}/costs`;
  assert.equal((await callApi("POST", url, { headers, json: { kind: "notary", amount: 10 } })).status, 422);
  assert.equal((await callApi("POST", url, { headers, json: { kind: "stamp duty", amount: 10, paid_on: "2025-07-01" } })).status, 422);
  assert.equal((await callApi("POST", url, { headers, json: { kind: "notary", amount: -1, paid_on: "2025-07-01" } })).status, 400);
});

test("A COST UNDER THE WRONG PROPERTY IS 404, AND PATCH AND DELETE WORK UNDER THE RIGHT ONE", async () => {
  const a = await withProperty();
  const b = await callApi("POST", "/api/properties", { headers: a.headers, json: { ...flat, name: "Other" } });
  const otherId = (b.body as Prop).id;
  const made = await callApi("POST", `/api/properties/${a.id}/costs`, {
    headers: a.headers, json: { kind: "notary", amount: 3000, paid_on: "2025-07-01" },
  });
  const costId = (made.body as { id: number }).id;

  assert.equal((await callApi("DELETE", `/api/properties/${otherId}/costs/${costId}`, { headers: a.headers })).status, 404);
  const patched = await callApi("PATCH", `/api/properties/${a.id}/costs/${costId}`, {
    headers: a.headers, raw: { body: JSON.stringify({ amount: 3500, note: null }), contentType: MERGE },
  });
  assert.equal(patched.status, 200);
  assert.equal(((patched.body as { amount: { amount: number } }).amount.amount), 3500);

  const dry = await callApi("DELETE", `/api/properties/${a.id}/costs/${costId}?dry_run=true`, { headers: a.headers });
  assert.equal(dry.status, 200);
  assert.equal(((await callApi("GET", `/api/properties/${a.id}/costs`, { headers: a.headers })).body as { items: unknown[] }).items.length, 1);
  assert.equal((await callApi("DELETE", `/api/properties/${a.id}/costs/${costId}`, { headers: a.headers })).status, 200);
});

/* --------------------------------- proposals ------------------------------- */

test("PROPOSALS: AN UNKNOWN KEY CANNOT BE ACCEPTED, A DISMISSAL IS IDEMPOTENT AND CAN BE TAKEN BACK", async () => {
  const { headers, id } = await withProperty();
  const read = await callApi("GET", `/api/properties/${id}/cost-proposals`, { headers });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body, { proposals: [], dismissed: [], series: [] });

  const accept = await callApi("POST", `/api/properties/${id}/cost-proposals/${encodeURIComponent("tx:999999")}/acceptances`, {
    headers, json: { kind: "notary" },
  });
  assert.equal(accept.status, 422);
  assert.match((accept.body as { detail: string }).detail, /no longer being proposed/);
  const series = await callApi("POST", `/api/properties/${id}/instalment-series-proposals/${encodeURIComponent("series:x|y|1")}/acceptances`, {
    headers, json: { kind: "INSTALMENT" },
  });
  assert.equal(series.status, 422);

  const key = encodeURIComponent("tx:999999");
  for (let i = 0; i < 2; i++) {
    assert.equal((await callApi("PUT", `/api/properties/${id}/cost-proposals/${key}/dismissal`, { headers })).status, 204);
  }
  assert.equal((await callApi("DELETE", `/api/properties/${id}/cost-proposals/${key}/dismissal`, { headers })).status, 200);
});

/* -------------------------------- valuations ------------------------------- */

test("A MANUAL VALUATION AND A COMPUTED ONE THAT DISAGREE REACH THE WIRE AS A CONFLICT, AND NEITHER IS RESOLVED", async () => {
  const { scope, headers, id } = await withProperty();
  const post = (json: unknown, query = "") => callApi("POST", `/api/properties/${id}/valuations${query}`, { headers, json });

  const appraisal = await post({ value: 450000, method: "APPRAISAL", as_of: "2026-01-10" });
  assert.equal(appraisal.status, 201);
  const manual = appraisal.body as { valuation: { id: number; admissible: boolean; chosen: boolean }; conflicts: unknown[] };
  assert.deepEqual([manual.valuation.admissible, manual.valuation.chosen, manual.conflicts], [true, false, []]);

  const chosen = await callApi("PUT", `/api/properties/${id}/chosen-valuation`, { headers, json: { valuation_id: manual.valuation.id } });
  assert.equal(chosen.status, 200);
  assert.equal((chosen.body as Prop).value_basis, "VALUATION");
  assert.equal(amount((chosen.body as Prop).value), 450000);

  /* A computed estimate 33% below. Recorded, reported, not believed. */
  const model = await post({ value: 300000, method: "MODEL", as_of: "2026-02-01", basis: "Comparable sales nearby" });
  assert.equal(model.status, 201);
  const reply = model.body as { valuation: { id: number; admissible: boolean; method: string }; conflicts: Prop["conflicts"] };
  assert.equal(reply.valuation.admissible, false);
  assert.equal(reply.conflicts.length, 1, "the write that made the disagreement says so");
  assert.equal(reply.conflicts[0].manual.id, manual.valuation.id);
  assert.equal(reply.conflicts[0].computed.id, reply.valuation.id);
  assert.deepEqual(reply.conflicts[0].difference_pct, {
    status: "KNOWN", value: -33.3, provenance: "DERIVED", derived_from: ["computed estimate relative to the manual valuation"],
  });
  assert.match(reply.conflicts[0].message, /has not chosen between them/);

  const p = (await callApi("GET", `/api/properties/${id}`, { headers })).body as Prop;
  assertNoHoles(p);
  assert.equal(p.conflicts.length, 1, "on the property");
  assert.equal(amount(p.value), 450000, "the manual figure is still the one it is carried at");
  assert.equal(p.chosen_valuation_id, manual.valuation.id);

  const list = (await callApi("GET", `/api/properties/${id}/valuations`, { headers })).body as { items: unknown[]; conflicts: unknown[] };
  assert.deepEqual([list.items.length, list.conflicts.length], [2, 1], "and on the valuation list");

  /* The computed one cannot become the asset value, and the refusal is a refusal. */
  const refused = await callApi("PUT", `/api/properties/${id}/chosen-valuation`, { headers, json: { valuation_id: reply.valuation.id } });
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /cannot be used as an asset value/);

  /* Within ten per cent is not a conflict. */
  const near = await post({ value: 440000, method: "INDEX", as_of: "2026-03-01" });
  assert.equal((near.body as { conflicts: unknown[] }).conflicts.length, 1, "only the model estimate still disagrees");

  assert.equal((await changes(scope)).filter((r) => r.operation === "saveValuation").length, 3);
});

test("VALUATION WRITES: DRY RUN STORES NOTHING, CHOOSING NULL GOES BACK TO COST, DELETE FALLS BACK TOO", async () => {
  const { scope, headers, id } = await withProperty();
  const dry = await callApi("POST", `/api/properties/${id}/valuations?dry_run=true`, { headers, json: { value: 500000, method: "OWNER" } });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as { dry_run: boolean }).dry_run, true);
  assert.deepEqual(((await callApi("GET", `/api/properties/${id}/valuations`, { headers })).body as { items: unknown[] }).items, []);

  const made = await callApi("POST", `/api/properties/${id}/valuations`, { headers, json: { value: 500000, method: "OWNER" } });
  const vid = (made.body as { valuation: { id: number } }).valuation.id;
  assert.equal(made.headers.get("location"), `/api/properties/${id}/valuations/${vid}`);
  await callApi("PUT", `/api/properties/${id}/chosen-valuation`, { headers, json: { valuation_id: vid } });
  const back = await callApi("PUT", `/api/properties/${id}/chosen-valuation`, { headers, json: { valuation_id: null } });
  assert.equal((back.body as Prop).value_basis, "COST");

  await callApi("PUT", `/api/properties/${id}/chosen-valuation`, { headers, json: { valuation_id: vid } });
  assert.equal((await callApi("DELETE", `/api/properties/${id}/valuations/${vid}`, { headers })).status, 200);
  const p = (await callApi("GET", `/api/properties/${id}`, { headers })).body as Prop;
  assert.equal(p.value_basis, "COST", "a removed chosen valuation falls back to cost by itself");
  assert.equal((await scope.store.properties.list()).length, 1);
});

test("A VALUATION OF A RANGE THAT EXCLUDES ITS OWN ESTIMATE IS REFUSED", async () => {
  const { headers, id } = await withProperty();
  const r = await callApi("POST", `/api/properties/${id}/valuations`, { headers, json: { value: 100, low: 200, method: "OWNER" } });
  assert.equal(r.status, 422);
});

/* ------------------------------- the research job -------------------------- */

type Job = { id: string; status: string; message: string | null; result_href?: string; dry_run?: boolean };

async function settled(headers: Record<string, string>, id: string): Promise<Job> {
  for (let i = 0; i < 300; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Job).status !== "running") return r.body as Job;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

test("RESEARCH IS A JOB: 202 WITH LOCATION, A RESULT, AND NOTHING SAVED BY ASKING", async () => {
  keyConnected = true;
  researchReply = { value: 310000, basis: "Published comparable sales in the district" };
  const { scope, tokenId, headers, id } = await withProperty();
  const before = researchCalls;

  const started = await callApi("POST", `/api/properties/${id}/valuation-researches`, { headers, json: {} });
  assert.equal(started.status, 202);
  const job = started.body as Job;
  assert.equal(started.headers.get("location"), `/api/jobs/${job.id}`);

  const done = await settled(headers, job.id);
  assert.equal(done.status, "done");
  assert.equal(researchCalls, before + 1);
  const result = await callApi("GET", done.result_href!, { headers });
  assert.equal(result.status, 200);
  const r = result.body as { property_id: number; found: { value: number; confidence: string; dropped: string[] }; model: string };
  assert.equal(r.property_id, id);
  assert.equal(r.found.value, 310000);
  assert.equal(r.model, "test/model");

  assert.deepEqual(((await callApi("GET", `/api/properties/${id}/valuations`, { headers })).body as { items: unknown[] }).items, [],
    "researching saves nothing");
  const rows = (await changes(scope)).filter((x) => x.operation === "requestValuationResearch");
  assert.deepEqual(rows.map((x) => [x.actorId, x.target]), [[tokenId, `job:${job.id}`]]);
});

test("RESEARCH WITHOUT A CONNECTED KEY FAILS THE JOB WITH THE SENTENCE, AND A DRY RUN STARTS NOTHING", async () => {
  keyConnected = false;
  const { scope, headers, id } = await withProperty();
  const calls = researchCalls;

  const dry = await callApi("POST", `/api/properties/${id}/valuation-researches?dry_run=true`, { headers, json: {} });
  assert.equal(dry.status, 202);
  assert.equal((dry.body as Job).dry_run, true);
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);

  const started = await callApi("POST", `/api/properties/${id}/valuation-researches`, { headers, json: { send_address: true } });
  const done = await settled(headers, (started.body as Job).id);
  assert.equal(done.status, "failed");
  assert.match(done.message ?? "", /No OpenRouter key is connected/);
  assert.equal(researchCalls, calls, "no model was called");
});

test("A RESEARCH THAT FOUND NOTHING USABLE SAYS SO AND IS STILL A RESULT", async () => {
  keyConnected = true;
  researchReply = { value: null, basis: "" };
  const { headers, id } = await withProperty();
  const started = await callApi("POST", `/api/properties/${id}/valuation-researches`, { headers, json: {} });
  const done = await settled(headers, (started.body as Job).id);
  assert.equal(done.status, "done");
  const r = (await callApi("GET", done.result_href!, { headers })).body as { found?: unknown; note: string };
  assert.ok(!("found" in r));
  assert.match(r.note, /Nothing usable came back/);
});

/* --------------------------- permissions and isolation --------------------- */

test("PERMISSIONS: READ-ONLY CANNOT WRITE, WRITE-ONLY CANNOT READ, AND A REFUSED WRITE LOGS NOTHING", async () => {
  const ro = await owner(["khipu.read"]);
  assert.equal((await callApi("POST", "/api/properties", { headers: ro.headers, json: flat })).status, 403);
  assert.equal((await changes(ro.scope)).length, 0);
  assert.equal((await callApi("GET", "/api/properties", { headers: ro.headers })).status, 200);

  const wo = await owner(["khipu.property.write"]);
  assert.equal((await callApi("GET", "/api/properties", { headers: wo.headers })).status, 403);
  const rw = await owner(["khipu.property.read"]);
  assert.equal((await callApi("POST", "/api/properties/1/valuation-researches", { headers: rw.headers, json: {} })).status, 403);
  assert.equal((await callApi("GET", "/api/properties", { headers: (await owner(["khipu.accounts.read"])).headers })).status, 403);
});

test("TWO-USER ISOLATION: A TOKEN NEVER SEES, CHANGES OR RESEARCHES ANOTHER USER'S PROPERTY", async () => {
  const alice = await withProperty();
  const aCost = await callApi("POST", `/api/properties/${alice.id}/costs`, {
    headers: alice.headers, json: { kind: "notary", amount: 3000, paid_on: "2025-07-01" },
  });
  const costId = (aCost.body as { id: number }).id;
  const aVal = await callApi("POST", `/api/properties/${alice.id}/valuations`, { headers: alice.headers, json: { value: 500000, method: "OWNER" } });
  const valId = (aVal.body as { valuation: { id: number } }).valuation.id;

  const bob = await owner();
  const h = bob.headers;
  const base = `/api/properties/${alice.id}`;
  assert.deepEqual(((await callApi("GET", "/api/properties", { headers: h })).body as { items: unknown[] }).items, []);
  const attempts: Array<[string, string, unknown?]> = [
    ["GET", base], ["DELETE", base], ["GET", `${base}/costs`], ["POST", `${base}/costs`, { kind: "notary", amount: 1, paid_on: "2025-07-01" }],
    ["DELETE", `${base}/costs/${costId}`], ["GET", `${base}/valuations`],
    ["POST", `${base}/valuations`, { value: 1, method: "OWNER" }], ["DELETE", `${base}/valuations/${valId}`],
    ["PUT", `${base}/chosen-valuation`, { valuation_id: valId }], ["GET", `${base}/cost-proposals`],
    ["PUT", `${base}/cost-proposals/tx%3A1/dismissal`], ["POST", `${base}/valuation-researches`, {}],
  ];
  for (const [method, path, json] of attempts) {
    const r = await callApi(method, path, { headers: h, ...(json === undefined ? {} : { json }) });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  const patch = await callApi("PATCH", base, { headers: h, raw: { body: JSON.stringify({ name: "Mine now" }), contentType: MERGE } });
  assert.equal(patch.status, 404);

  /* Nothing of Alice's moved, and Bob's log shows only what he did not succeed at. */
  const still = (await callApi("GET", base, { headers: alice.headers })).body as Prop;
  assert.equal(still.name, "Flat");
  assert.equal(((await callApi("GET", `${base}/costs`, { headers: alice.headers })).body as { items: unknown[] }).items.length, 1);
  assert.equal((await changes(bob.scope)).length, 0);
  assert.deepEqual(await bob.scope.store.jobs.listRecent(10), []);
});
