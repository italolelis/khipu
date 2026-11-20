import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   EMPLOYER EQUITY OVER HTTP (khipu-private#256), through `callApi`, so every response is also
   checked against the spec. NO NETWORK AND NO MODEL: the client module is replaced
   before the harness imports the route that reaches it, and `modelCalls` says what
   would have been sent. Every name and figure here is invented.

   THE GRANT IS DATED YEARS AGO and fully vested, so its figures do not move with
   the day the suite runs: 4,800 units at a price of 10 over a strike of 2 is
   38,400 on any date after 2004.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "cd".repeat(32);

let modelCalls = 0;
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      const base = { model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.001, generationId: null };
      switch (o.schema.name) {
        case "financing_news":
          return { ...base, data: { events: [{
            event: "Series Z", on: "2025-01-02", url: "https://example.invalid/series-z",
            source: "Acme Widgets raised a Series Z.", valuation: null, valuationCurrency: null,
          }] } };
        default: throw new Error(`unexpected schema ${o.schema.name}`);
      }
    },
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { assertNoHoles } = await import("./figure-guard");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { saveCredentials } = await import("@/lib/sources/credentials");

type Permission = Parameters<typeof createToken>[1]["permissions"][number];

const ALL: Permission[] = ["khipu.equity.read", "khipu.equity.write", "khipu.ai.write", "khipu.jobs.read", "khipu.jobs.write"];
const MERGE = "application/merge-patch+json";

async function owner(permissions: Permission[] = ALL) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `eq-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(100)).filter((r) => r.actor === "PAT");

type Id = { id: number };
type Wire = { id: string; status: string; result_href: string | null; dry_run?: boolean };

const GRANT = {
  kind: "VSOP", units: 4800, granted_on: "2000-01-01", currency: "EUR", strike: 2,
  vesting: { start: "2000-01-01", cliff_months: 12, total_months: 48, interval_months: 1 },
};

async function withEmployer(headers: Record<string, string>, name = `Acme ${randomUUID().slice(0, 6)}`) {
  const e = await callApi("POST", "/api/employers", { headers, json: { name } });
  assert.equal(e.status, 201);
  return (e.body as Id).id;
}

async function withGrant(headers: Record<string, string>, name?: string) {
  const employer = await withEmployer(headers, name);
  const g = await callApi("POST", "/api/equity-grants", { headers, json: { ...GRANT, employer_id: employer } });
  assert.equal(g.status, 201);
  return { employer, grant: (g.body as Id).id };
}

async function settled(headers: Record<string, string>, id: string): Promise<Wire> {
  for (let i = 0; i < 400; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Wire).status !== "running") return r.body as Wire;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

test("EMPLOYER: 201 WITH LOCATION, A DUPLICATE IS 422, THE PRICE IS A FIGURE THAT IS WITHHELD UNTIL ONE IS ON FILE", async () => {
  const { scope, tokenId, headers } = await owner();
  const r = await callApi("POST", "/api/employers", { headers, json: { name: "Acme Widgets", website: "acme.example" } });
  assert.equal(r.status, 201);
  const body = r.body as Id & { share_price: { status: string; reason?: string }; news: { watching: boolean } };
  assert.equal(r.headers.get("location"), `/api/employers/${body.id}`);
  assert.equal(body.share_price.status, "WITHHELD");
  assert.match(body.share_price.reason!, /no dated share price/);
  assert.equal(body.news.watching, false, "news checks start off");
  assert.deepEqual((await changes(scope)).map((x) => [x.actorId, x.operation, x.target]),
    [[tokenId, "createEmployer", `employer:${body.id}`]]);

  const dup = await callApi("POST", "/api/employers", { headers, json: { name: "Acme Widgets" } });
  assert.equal(dup.status, 422);
  assert.match((dup.body as { detail: string }).detail, /already on file/);

  const priced = await callApi("PUT", `/api/employers/${body.id}/price`, {
    headers, json: { valuation: 500000, fully_diluted_shares: 50000, currency: "eur", on: "2025-01-01", source: "ROUND" },
  });
  assert.equal(priced.status, 200);
  const sp = (priced.body as { share_price: { status: string; value: { amount: number }; provenance: string } }).share_price;
  assert.deepEqual([sp.status, sp.value.amount, sp.provenance], ["KNOWN", 10, "DERIVED"]);

  const cleared = await callApi("DELETE", `/api/employers/${body.id}/price`, { headers });
  assert.equal(cleared.status, 200);
  const after = await callApi("GET", `/api/employers/${body.id}`, { headers });
  assert.equal((after.body as { share_price: { status: string } }).share_price.status, "WITHHELD");
});

test("EMPLOYER PATCH IS A MERGE PATCH: NULL CLEARS, ABSENT LEAVES, AND DELETE TAKES THE GRANTS", async () => {
  const { scope, headers } = await owner();
  const created = await callApi("POST", "/api/employers", {
    headers, json: { name: "Acme Widgets", location: "Berlin", note: "first job" },
  });
  const id = (created.body as Id).id;
  const patched = await callApi("PATCH", `/api/employers/${id}`, {
    headers: { ...headers, "content-type": MERGE }, raw: { body: JSON.stringify({ note: null, left_on: "2024-06-30" }), contentType: MERGE },
  });
  assert.equal(patched.status, 200);
  const b = patched.body as { note?: string; location?: string; left_on?: string };
  assert.deepEqual([b.note, b.location, b.left_on], [undefined, "Berlin", "2024-06-30"]);

  await callApi("POST", "/api/equity-grants", { headers, json: { ...GRANT, employer_id: id } });
  assert.equal(((await callApi("GET", `/api/employers/${id}`, { headers })).body as { grant_count: number }).grant_count, 1);
  assert.equal((await callApi("DELETE", `/api/employers/${id}?dry_run=true`, { headers })).status, 200);
  assert.equal((await callApi("GET", `/api/employers/${id}`, { headers })).status, 200, "a dry-run delete left the employer");
  assert.equal((await changes(scope)).filter((r) => r.operation === "deleteEmployer").length, 0);
  assert.equal((await callApi("DELETE", `/api/employers/${id}`, { headers })).status, 200);
  assert.equal((await callApi("GET", `/api/employers/${id}`, { headers })).status, 404);
  assert.deepEqual(((await callApi("GET", "/api/equity-grants", { headers })).body as { items: unknown[] }).items, []);
});

test("A GRANT'S FIGURES ARE WITHHELD UNTIL A PRICE IS ON FILE, THEN KNOWN, AND NEVER A HOLE", async () => {
  const { headers } = await owner();
  const { employer, grant } = await withGrant(headers);

  type G = {
    scenario: { status: string; reason?: string; value?: { amount: number; currency: string } };
    scenario_in_base: { status: string };
    vested_units: { status: string; value?: number };
    schedule_source: string; tranches: unknown[];
  };
  const before = await callApi("GET", `/api/equity-grants/${grant}`, { headers });
  assertNoHoles(before.body);
  const b = before.body as G;
  assert.equal(b.scenario.status, "WITHHELD");
  assert.match(b.scenario.reason!, /needs a share price/);
  assert.equal(b.vested_units.value, 4800);
  assert.equal(b.schedule_source, "DERIVED");
  assert.equal(b.tranches.length, 37, "the cliff tranche and then thirty-six monthly ones");

  await callApi("PUT", `/api/employers/${employer}/price`, {
    headers, json: { share_price: 10, currency: "EUR", on: "2025-01-01", source: "ESTIMATE" },
  });
  const list = await callApi("GET", `/api/equity-grants?employer_id=${employer}`, { headers });
  assertNoHoles(list.body);
  const g = (list.body as { items: G[] }).items[0]!;
  assert.deepEqual([g.scenario.status, g.scenario.value!.amount, g.scenario.value!.currency], ["KNOWN", 38400, "EUR"]);
  assert.equal(g.scenario_in_base.status, "KNOWN");

  const summary = await callApi("GET", "/api/equity-summary", { headers });
  assertNoHoles(summary.body);
  const s = summary.body as Record<string, { status: string; reason?: string; value?: { amount: number } }>;
  assert.equal(s.scenario_total!.value!.amount, 38400);
  assert.equal(s.realised!.status, "WITHHELD");
  assert.match(s.realised!.reason!, /no payout/);
  assert.equal(s.owed!.status, "WITHHELD");
});

test("PAYOUTS: REALISED, OWED AND WITHHELD-AT-PAYOUT ARE THREE FIGURES, AND THE UNITS LEAVE THE SCENARIO", async () => {
  const { headers } = await owner();
  const { employer, grant } = await withGrant(headers);
  await callApi("PUT", `/api/employers/${employer}/price`, {
    headers, json: { share_price: 10, currency: "EUR", on: "2025-01-01", source: "ROUND" },
  });

  const paid = await callApi("POST", `/api/equity-grants/${grant}/liquidations`, {
    headers, json: { units: 100, amount: 1000, gross: 1500, currency: "EUR", received_on: "2025-02-01" },
  });
  assert.equal(paid.status, 201);
  const lid = (paid.body as Id).id;
  assert.equal(paid.headers.get("location"), `/api/equity-grants/${grant}/liquidations/${lid}`);
  assert.match((paid.body as { message: string }).message, /rests on your word/);

  const owed = await callApi("POST", `/api/equity-grants/${grant}/liquidations`, {
    headers, json: { units: 200, gross: 2000, currency: "EUR", due_on: "2099-01-01" },
  });
  assert.equal(owed.status, 201);
  assert.match((owed.body as { message: string }).message, /owed/);

  const refused = await callApi("POST", `/api/equity-grants/${grant}/liquidations`, {
    headers, json: { units: 5, amount: 1, currency: "EUR" },
  });
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /needs a date/);

  const s = (await callApi("GET", "/api/equity-summary", { headers })).body as Record<string, { value?: { amount: number } } | number | string>;
  assertNoHoles(s);
  const amount = (k: string) => (s[k] as { value: { amount: number } }).value.amount;
  assert.deepEqual([amount("realised"), amount("owed"), amount("withheld_at_payout"), s.realised_payouts, s.owed_next_due],
    [1000, 2000, 500, 1, "2099-01-01"]);
  /* 4,800 vested less the 300 already converted into money, at (10 - 2). */
  assert.equal(amount("scenario_total"), (4800 - 300) * 8);

  const wrongGrant = await withGrant(headers);
  assert.equal((await callApi("DELETE", `/api/equity-grants/${wrongGrant.grant}/liquidations/${lid}`, { headers })).status, 404);
  assert.equal((await callApi("DELETE", `/api/equity-grants/${grant}/liquidations/${lid}`, { headers })).status, 200);
});

test("TRANCHES: TYPED BY HAND, ADDRESSED BY DATE, AND REFUSED WHILE THE GRANT HAS VESTING TERMS", async () => {
  const { headers } = await owner();
  const employer = await withEmployer(headers);
  const { vesting: _v, ...bare } = GRANT;
  void _v;
  const grant = ((await callApi("POST", "/api/equity-grants", { headers, json: { ...bare, employer_id: employer } })).body as Id).id;

  const none = await callApi("GET", `/api/equity-grants/${grant}`, { headers });
  assert.equal((none.body as { vested_units: { status: string } }).vested_units.status, "WITHHELD");

  const t = await callApi("POST", `/api/equity-grants/${grant}/tranches`, { headers, json: { vests_on: "2001-01-01", units: 4800 } });
  assert.equal(t.status, 201);
  assert.equal(t.headers.get("location"), `/api/equity-grants/${grant}/tranches/2001-01-01`);
  assert.deepEqual(((await callApi("GET", `/api/equity-grants/${grant}/tranches`, { headers })).body as { items: unknown[] }).items,
    [{ vests_on: "2001-01-01", units: 4800 }]);
  const g = (await callApi("GET", `/api/equity-grants/${grant}`, { headers })).body as { schedule_source: string; vested_units: { value: number } };
  assert.deepEqual([g.schedule_source, g.vested_units.value], ["STATED", 4800]);

  const clash = await callApi("PATCH", `/api/equity-grants/${grant}`, {
    headers, raw: { body: JSON.stringify({ vesting: GRANT.vesting }), contentType: MERGE },
  });
  assert.equal(clash.status, 422);

  assert.equal((await callApi("DELETE", `/api/equity-grants/${grant}/tranches/2001-01-01`, { headers })).status, 200);
  assert.equal((await callApi("DELETE", `/api/equity-grants/${grant}/tranches/2001-01-01`, { headers })).status, 404);
});

test("EVERY WRITE TAKES dry_run: THE SAME ANSWER PLUS THE MARKER, NOTHING STORED, NOTHING LOGGED", async () => {
  const { scope, headers } = await owner();
  const { employer, grant } = await withGrant(headers);
  const logged = (await changes(scope)).length;
  const grants = async () => ((await callApi("GET", "/api/equity-grants", { headers })).body as { items: unknown[] }).items.length;

  const calls: Array<[string, string, unknown]> = [
    ["POST", "/api/employers", { name: "Dry Co" }],
    ["PUT", `/api/employers/${employer}/price`, { share_price: 3, currency: "EUR", on: "2025-01-01", source: "ROUND" }],
    ["PUT", `/api/employers/${employer}/news-watch`, { watching: true }],
    ["POST", "/api/equity-grants", { ...GRANT, employer_id: employer }],
    ["POST", `/api/equity-grants/${grant}/liquidations`, { units: 1, amount: 1, currency: "EUR", received_on: "2025-01-01" }],
  ];
  for (const [method, path, json] of calls) {
    const r = await callApi(method, `${path}?dry_run=true`, { headers, json });
    assert.ok(r.status === 200 || r.status === 201, `${method} ${path} -> ${r.status}`);
    assert.equal((r.body as { dry_run?: boolean }).dry_run, true, path);
  }
  const patch = await callApi("PATCH", `/api/equity-grants/${grant}?dry_run=true`, { headers, raw: { body: JSON.stringify({ note: "x" }), contentType: MERGE } });
  assert.equal((patch.body as { dry_run?: boolean }).dry_run, true);
  for (const path of [`/api/equity-grants/${grant}`, `/api/employers/${employer}/price`]) {
    const del = await callApi("DELETE", `${path}?dry_run=true`, { headers });
    assert.equal(del.status, 200);
    assert.equal(del.headers.get("dry-run"), "true");
  }

  assert.equal(await grants(), 1);
  assert.equal((await changes(scope)).length, logged, "a dry run writes no audit row");
  const e = (await callApi("GET", `/api/employers/${employer}`, { headers })).body as { news: { watching: boolean }; note?: string };
  assert.equal(e.news.watching, false);
  assert.equal(((await callApi("GET", `/api/equity-grants/${grant}`, { headers })).body as { note?: string }).note, undefined);
});

test("WRITES ARE AUDITED WITH THE TOKEN, AND A READ-ONLY TOKEN CANNOT WRITE", async () => {
  const rw = await owner();
  const { employer, grant } = await withGrant(rw.headers);
  await callApi("DELETE", `/api/equity-grants/${grant}`, { headers: rw.headers });
  assert.deepEqual((await changes(rw.scope)).map((r) => [r.actorId, r.operation]).reverse(), [
    [rw.tokenId, "createEmployer"], [rw.tokenId, "createGrant"], [rw.tokenId, "deleteGrant"],
  ]);

  const ro = await owner(["khipu.equity.read"]);
  assert.equal((await callApi("GET", "/api/employers", { headers: ro.headers })).status, 200);
  assert.equal((await callApi("POST", "/api/employers", { headers: ro.headers, json: { name: "X" } })).status, 403);
  assert.equal((await callApi("DELETE", `/api/employers/${employer}`, { headers: ro.headers })).status, 403);
  const noRead = await owner(["khipu.accounts.read"]);
  assert.equal((await callApi("GET", "/api/equity-grants", { headers: noRead.headers })).status, 403);
});

test("TWO USERS: THE OTHER ONE'S EMPLOYERS, GRANTS, TRANCHES AND PAYOUTS ARE 404 ON EVERY OPERATION", async () => {
  const alice = await owner();
  const bob = await owner();
  const { employer, grant } = await withGrant(alice.headers, "Acme Widgets");
  await callApi("POST", `/api/equity-grants/${grant}/liquidations`, {
    headers: alice.headers, json: { units: 1, amount: 1, currency: "EUR", received_on: "2025-01-01" },
  });
  const h = bob.headers;

  assert.deepEqual((await callApi("GET", "/api/employers", { headers: h })).body, { items: [] });
  assert.deepEqual(((await callApi("GET", "/api/equity-grants", { headers: h })).body as { items: unknown[] }).items, []);
  const summary = (await callApi("GET", "/api/equity-summary", { headers: h })).body as { scenario_total: { status: string }; realised_payouts: number };
  assert.deepEqual([summary.scenario_total.status, summary.realised_payouts], ["WITHHELD", 0]);

  const attempts: Array<[string, string, unknown?, string?]> = [
    ["GET", `/api/employers/${employer}`],
    ["PATCH", `/api/employers/${employer}`, { name: "Mine now" }, MERGE],
    ["DELETE", `/api/employers/${employer}`],
    ["PUT", `/api/employers/${employer}/price`, { share_price: 1, currency: "EUR", on: "2025-01-01", source: "ROUND" }],
    ["DELETE", `/api/employers/${employer}/price`],
    ["PUT", `/api/employers/${employer}/news-watch`, { watching: true }],
    ["POST", `/api/employers/${employer}/news-checks`],
    ["GET", `/api/equity-summary?employer_id=${employer}`],
    ["GET", `/api/equity-grants/${grant}`],
    ["PATCH", `/api/equity-grants/${grant}`, { note: "stolen" }, MERGE],
    ["DELETE", `/api/equity-grants/${grant}`],
    ["GET", `/api/equity-grants/${grant}/tranches`],
    ["POST", `/api/equity-grants/${grant}/tranches`, { vests_on: "2001-01-01", units: 1 }],
    ["DELETE", `/api/equity-grants/${grant}/tranches/2001-01-01`],
    ["POST", `/api/equity-grants/${grant}/liquidations`, { units: 1, amount: 1, currency: "EUR", received_on: "2025-01-01" }],
    ["DELETE", `/api/equity-grants/${grant}/liquidations/1`],
    ["POST", "/api/equity-grants", { ...GRANT, employer_id: employer }],
  ];
  for (const [method, path, json, type] of attempts) {
    const r = await callApi(method, path, type
      ? { headers: h, raw: { body: JSON.stringify(json), contentType: type } }
      : { headers: h, ...(json === undefined ? {} : { json }) });
    assert.equal(r.status, 404, `${method} ${path} -> ${r.status}`);
  }

  /* And nothing of Alice's moved. */
  const mine = (await callApi("GET", `/api/equity-grants/${grant}`, { headers: alice.headers })).body as { note?: string; liquidations: unknown[] };
  assert.deepEqual([mine.note, mine.liquidations.length], [undefined, 1]);
  assert.equal(((await callApi("GET", `/api/employers/${employer}`, { headers: alice.headers })).body as { name: string }).name, "Acme Widgets");
  assert.deepEqual((await changes(bob.scope)).map((r) => r.operation), []);
});

/* ---------------------------------- the jobs ---------------------------------- */

test("NEWS CHECK: THE COMPANY'S OWN SWITCH GATES IT, IT IS A JOB, AND WHAT IT FOUND IS ON THE EMPLOYER", async () => {
  const { scope, headers } = await owner();
  const employer = await withEmployer(headers, "Acme Widgets");
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const before = modelCalls;

  const off = await callApi("POST", `/api/employers/${employer}/news-checks`, { headers });
  assert.equal(off.status, 422);
  assert.match((off.body as { detail: string }).detail, /Financing checks are off for Acme Widgets/);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);

  const on = await callApi("PUT", `/api/employers/${employer}/news-watch`, { headers, json: { watching: true } });
  assert.equal((on.body as { news: { watching: boolean } }).news.watching, true);

  const dry = await callApi("POST", `/api/employers/${employer}/news-checks?dry_run=true`, { headers });
  assert.equal(dry.status, 202);
  assert.equal(modelCalls, before);

  const started = await callApi("POST", `/api/employers/${employer}/news-checks`, { headers });
  assert.equal(started.status, 202);
  const job = started.body as Wire;
  assert.equal(started.headers.get("location"), `/api/jobs/${job.id}`);
  const done = await settled(headers, job.id);
  assert.equal(done.status, "done");
  assert.equal(((await callApi("GET", done.result_href!, { headers })).body as { findings: number }).findings, 1);

  const e = (await callApi("GET", `/api/employers/${employer}`, { headers })).body as {
    news: { checked_at?: string; events: Array<{ event: string; announced_on: string }> };
  };
  assert.deepEqual(e.news.events.map((v) => [v.event, v.announced_on]), [["Series Z", "2025-01-02"]]);
  assert.ok(e.news.checked_at);

  const off2 = await callApi("PUT", `/api/employers/${employer}/news-watch`, { headers, json: { watching: false } });
  assert.deepEqual((off2.body as { news: { events: unknown[] } }).news.events, [], "turning it off forgets what was found");

  const stranger = await owner();
  assert.equal((await callApi("GET", `/api/jobs/${job.id}`, { headers: stranger.headers })).status, 404);
});
