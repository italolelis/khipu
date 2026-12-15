import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   SUBSCRIPTIONS OVER HTTP (khipu-private#253), through `callApi`, so every response is also
   checked against the spec. NO NETWORK, NO REAL MODEL: the client module is
   replaced before the harness imports the route that reaches it, and
   `modelCalls` says what would have been sent.

   Two people: the token under test belongs to the SMALL user, and the other user
   holds the data the small one must never see on any operation.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

let modelCalls = 0;
let reply: { terms: Array<Record<string, unknown>> } = { terms: [] };
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      assert.equal(o.schema.name, "cancellation_terms");
      return { model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.004, generationId: null, data: reply };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { assertNoHoles, holesIn } = await import("./figure-guard");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { saveCredentials } = await import("@/lib/sources/credentials");
type Scope = ReturnType<typeof scopeFor>;
type Permission = Parameters<typeof createToken>[1]["permissions"][number];

const ALL: Permission[] = [
  "khipu.subscriptions.read", "khipu.subscriptions.write", "khipu.ai.write", "khipu.jobs.read",
];

async function person(permissions: Permission[] = ALL) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `subs-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

/** `n` months before today, on the 5th, so a series ends recently enough to read as live. */
const monthsAgo = (n: number): string => {
  const d = new Date();
  d.setUTCDate(5);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

async function seedSeries(scope: Scope, merchant = "STREAMFLIX") {
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${randomUUID()}`, institution: null, kind: "checking", currency: "EUR",
  });
  const ids: number[] = [];
  for (let i = 0; i < 6; i++) {
    ids.push((await scope.store.transactions.create({
      accountId: account.id, date: monthsAgo(5 - i), amount: -9.99,
      description: `${merchant} 123`, counterparty: merchant, externalId: `${merchant}-${i}`,
    })).id);
  }
  return { accountId: account.id, ids };
}

const changes = async (scope: Scope) => (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");
const MERGE = "application/merge-patch+json";
const merge = (path: string, headers: Record<string, string>, body: unknown) =>
  callApi("PATCH", path, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

type Wire = Record<string, unknown> & { id: number; dry_run?: boolean };

test("CREATE IS 201 WITH LOCATION, AUDITED WITH THE TOKEN, AND ITS FIGURES ARE NEVER HOLES", async () => {
  const { scope, headers, tokenId } = await person();
  const r = await callApi("POST", "/api/subscriptions", {
    headers, json: { name: "Gym", amount: 30, cycle: "HALF_YEARLY", kind: "MEMBERSHIP", notice_days: 30 },
  });
  assert.equal(r.status, 201);
  const sub = r.body as Wire;
  assert.equal(r.headers.get("location"), `/api/subscriptions/${sub.id}`);
  assert.deepEqual([sub.kind, sub.cycle, sub.status], ["MEMBERSHIP", "HALF_YEARLY", "ACTIVE"]);
  assert.deepEqual(
    (sub.per_year as { value: { amount: number } }).value.amount, 60, "30 every half year is 60 a year",
  );
  assert.ok(!("dry_run" in sub));
  for (const f of ["amount", "per_month", "per_year", "trial_amount", "annual_price"]) assertNoHoles(sub[f], f);
  assert.equal((sub.trial_amount as { status: string }).status, "WITHHELD");

  const rows = await changes(scope);
  assert.deepEqual(rows.map((x) => [x.actorId, x.operation, x.target]), [[tokenId, "createSubscription", `subscription:${sub.id}`]]);
  assert.equal((await callApi("GET", `/api/subscriptions/${sub.id}`, { headers })).status, 200);
});

test("A TOKEN SETTING A NEW CANCELLATION LINK IS 403 forbidden, NOT A 422 ABOUT THE LINK", async () => {
  const { headers } = await person();
  const made = (await callApi("POST", "/api/subscriptions", {
    headers, json: { name: "Gym", amount: 30, cycle: "MONTHLY", domain: "gym.example" },
  })).body as Wire;
  const r = await merge(`/api/subscriptions/${made.id}`, headers, { cancel_url: "https://gym.example/cancel" });
  assert.equal(r.status, 403);
  assert.equal((r.body as { type: string }).type, "https://khipu.money/problems/forbidden");
});

test("A SUBSCRIPTION WITH NO PRICE WITHHOLDS ITS COST WITH A REASON, NEVER A ZERO", async () => {
  const { headers } = await person();
  const r = await callApi("POST", "/api/subscriptions", { headers, json: { name: "Mystery" } });
  const sub = r.body as Wire;
  for (const f of ["amount", "per_month", "per_year"]) {
    const fig = sub[f] as { status: string; reason: string };
    assert.equal(fig.status, "WITHHELD", f);
    assert.match(fig.reason, /no price/);
  }
  assert.deepEqual(holesIn(sub.amount), []);
});

test("DRY RUN: THE SAME BODY PLUS THE MARKER, NOTHING STORED OR LOGGED; A KEY REPLAYS", async () => {
  const { scope, headers } = await person();
  const dry = await callApi("POST", "/api/subscriptions?dry_run=true", { headers, json: { name: "Gym" } });
  assert.equal(dry.status, 201);
  assert.equal((dry.body as Wire).dry_run, true);
  assert.deepEqual(await scope.store.subscriptions.list(), []);
  assert.deepEqual(await changes(scope), []);

  const h = { ...headers, "idempotency-key": "gym-1" };
  const first = await callApi("POST", "/api/subscriptions", { headers: h, json: { name: "Gym" } });
  const again = await callApi("POST", "/api/subscriptions", { headers: h, json: { name: "Gym" } });
  assert.deepEqual(again.body, first.body);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal((await scope.store.subscriptions.list()).length, 1);
  const reused = await callApi("POST", "/api/subscriptions", { headers: h, json: { name: "Other" } });
  assert.equal(reused.status, 422);
});

test("BODIES THAT BREAK THE CONTRACT ARE 400, AND VALUES THE SERVICE REFUSES ARE 422 NAMING THE FIELD", async () => {
  const { scope, headers } = await person();
  for (const json of [{}, { name: "" }, { name: "x", amount: -1 }, { name: "x", extra: 1 }, { name: "x", currency: "euro" }]) {
    assert.equal((await callApi("POST", "/api/subscriptions", { headers, json })).status, 400, JSON.stringify(json));
  }
  const bad = await callApi("POST", "/api/subscriptions", { headers, json: { name: "x", cycle: "FORTNITE" } });
  assert.equal(bad.status, 422);
  assert.match((bad.body as { detail: string }).detail, /billing cycle/);
  const cat = await callApi("POST", "/api/subscriptions", { headers, json: { name: "x", category_id: randomUUID() } });
  assert.equal(cat.status, 422);
  assert.deepEqual(await scope.store.subscriptions.list(), []);
  assert.deepEqual(await changes(scope), []);
});

test("PATCH EDITS, FILES, ENDS AND REVIVES; NULL CLEARS; AN EMPTY PATCH IS NOT AUDITED; IGNORED CANNOT BE SET", async () => {
  const { scope, headers } = await person();
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Gym", note: "n" } })).body as Wire;
  const path = `/api/subscriptions/${made.id}`;

  const kind = await merge(path, headers, { kind: "INSURANCE" });
  assert.equal((kind.body as Wire).kind, "INSURANCE");
  const ended = await merge(path, headers, { status: "ENDED", ended_on: "2026-03-01" });
  assert.deepEqual([(ended.body as Wire).status, (ended.body as Wire).ended_on], ["ENDED", "2026-03-01"]);
  const revived = await merge(path, headers, { status: "ACTIVE", ended_on: null, note: null });
  assert.deepEqual([(revived.body as Wire).status, (revived.body as Wire).ended_on, (revived.body as Wire).note], ["ACTIVE", null, null]);

  const before = (await changes(scope)).length;
  const empty = await merge(path, headers, {});
  assert.equal(empty.status, 200);
  assert.equal((await changes(scope)).length, before, "an edit that changed nothing is not a write");

  const ignored = await merge(path, headers, { status: "IGNORED" });
  assert.equal(ignored.status, 422);
  assert.equal((await merge(path, headers, { name: null })).status, 400);

  const dry = await merge(`${path}?dry_run=true`, headers, { name: "Renamed" });
  assert.equal((dry.body as Wire).dry_run, true);
  assert.equal((await scope.store.subscriptions.list())[0]!.name, "Gym");
});

test("DELETE IS 200, RELEASES THE CHARGES RATHER THAN DELETING THEM, AND A DRY RUN CHANGES NOTHING", async () => {
  const { scope, headers } = await person();
  const { ids } = await seedSeries(scope);
  const [p] = ((await callApi("GET", "/api/subscription-proposals", { headers })).body as { active: Array<{ key: string }> }).active;
  await callApi("POST", "/api/subscription-proposal-confirmations", { headers, json: { keys: [p!.key] } });
  const [sub] = ((await callApi("GET", "/api/subscriptions", { headers })).body as { items: Wire[] }).items;
  assert.equal((await scope.store.transactions.find(ids[0]!))!.subscriptionId, sub!.id);

  const dry = await callApi("DELETE", `/api/subscriptions/${sub!.id}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.equal(dry.headers.get("dry-run"), "true");
  assert.equal((await scope.store.subscriptions.list()).length, 1);

  assert.equal((await callApi("DELETE", `/api/subscriptions/${sub!.id}`, { headers })).status, 200);
  assert.deepEqual(await scope.store.subscriptions.list(), []);
  const t = await scope.store.transactions.find(ids[0]!);
  assert.deepEqual([t!.subscriptionId, t!.subscriptionLocked], [null, false], "the charge survived, released");
  assert.equal((await callApi("DELETE", `/api/subscriptions/${sub!.id}`, { headers })).status, 404);
});

test("PROPOSALS: LISTED, CONFIRMED BY KEY WITH CHARGES CLAIMED, AND AN UNKNOWN KEY IS 422 WITH NOTHING STORED", async () => {
  const { scope, headers } = await person();
  await seedSeries(scope);
  const list = (await callApi("GET", "/api/subscription-proposals", { headers })).body as {
    active: Array<{ key: string; charge_count: number; amount: unknown }>; scanned: number;
  };
  assert.equal(list.active.length, 1);
  assertNoHoles(list.active[0]!.amount, "proposal.amount");
  const key = list.active[0]!.key;

  const unknown = await callApi("POST", "/api/subscription-proposal-confirmations", { headers, json: { keys: [key, "nope|EUR|1.00"] } });
  assert.equal(unknown.status, 422);
  assert.deepEqual(await scope.store.subscriptions.list(), [], "one bad key stores none");

  const dry = await callApi("POST", "/api/subscription-proposal-confirmations?dry_run=true", { headers, json: { keys: [key] } });
  assert.deepEqual([dry.status, (dry.body as Wire).confirmed, (dry.body as Wire).dry_run], [200, 1, true]);
  assert.deepEqual(await scope.store.subscriptions.list(), []);

  const real = await callApi("POST", "/api/subscription-proposal-confirmations", { headers, json: { keys: [key] } });
  assert.deepEqual([(real.body as Wire).confirmed, (real.body as Wire).charges], [1, 6]);
  assert.equal((real.headers.get("location")), null, "an event has no Location");
  const after = (await callApi("GET", "/api/subscription-proposals", { headers })).body as { active: unknown[] };
  assert.equal(after.active.length, 0);
  assert.deepEqual((await changes(scope)).map((r) => r.operation), ["confirmSubscriptionProposals"]);
});

test("DISMISSING KEEPS A PROPOSAL AWAY; REMATCH PULLS A NEW CHARGE INTO ITS SUBSCRIPTION", async () => {
  const { scope, headers } = await person();
  const { accountId } = await seedSeries(scope);
  const [p] = ((await callApi("GET", "/api/subscription-proposals", { headers })).body as { active: Array<{ key: string }> }).active;
  const dismissed = await callApi("POST", "/api/subscription-proposal-dismissals", { headers, json: { keys: [p!.key] } });
  assert.equal((dismissed.body as Wire).dismissed, 1);
  assert.equal(((await callApi("GET", "/api/subscription-proposals", { headers })).body as { active: unknown[] }).active.length, 0);
  assert.equal((await scope.store.subscriptions.list())[0]!.status, "ignored");

  const other = await person();
  await seedSeries(other.scope);
  const [q] = ((await callApi("GET", "/api/subscription-proposals", { headers: other.headers })).body as { active: Array<{ key: string }> }).active;
  await callApi("POST", "/api/subscription-proposal-confirmations", { headers: other.headers, json: { keys: [q!.key] } });
  const acct = (await other.scope.store.accounts.list())[0]!;
  await other.scope.store.transactions.create({
    accountId: acct.id, date: monthsAgo(-1), amount: -9.99, description: "STREAMFLIX 123",
    counterparty: "STREAMFLIX", externalId: "late",
  });
  const dry = await callApi("POST", "/api/subscription-charge-matches?dry_run=true", { headers: other.headers });
  assert.equal((dry.body as Wire).dry_run, true);
  const out = await callApi("POST", "/api/subscription-charge-matches", { headers: other.headers });
  assert.equal(out.status, 200);
  assert.ok(((out.body as { attached: number }).attached) >= 1);
  const [sub] = ((await callApi("GET", "/api/subscriptions", { headers: other.headers })).body as { items: Array<{ observed: { charges: number } }> }).items;
  assert.equal(sub!.observed.charges, 7);
  void accountId;
});

test("CHARGES ARE CURSOR-PAGED, NEWEST FIRST, WITH A NEXT LINK; A FOREIGN OR BAD CURSOR IS 400", async () => {
  const { scope, headers } = await person();
  const { ids } = await seedSeries(scope);
  const [p] = ((await callApi("GET", "/api/subscription-proposals", { headers })).body as { active: Array<{ key: string }> }).active;
  await callApi("POST", "/api/subscription-proposal-confirmations", { headers, json: { keys: [p!.key] } });
  const sub = (await scope.store.subscriptions.list())[0]!;

  const seen: number[] = [];
  let url: string | undefined = `/api/subscriptions/${sub.id}/charges?limit=4`;
  while (url) {
    const page = await callApi("GET", url, { headers });
    assert.equal(page.status, 200);
    const body = page.body as { items: Array<{ id: number }>; next?: string };
    seen.push(...body.items.map((c) => c.id));
    url = body.next;
  }
  assert.deepEqual(seen, ids.slice().reverse());
  assert.equal((await callApi("GET", `/api/subscriptions/${sub.id}/charges?cursor=garbage`, { headers })).status, 400);
  assert.equal((await callApi("GET", `/api/subscriptions/${sub.id}/charges?limit=0`, { headers })).status, 400);
});

test("LINK AND UNLINK A CHARGE BY HAND: PUT, DELETE, 204, AND THE CANDIDATES FOLLOW", async () => {
  const { scope, headers } = await person();
  const { accountId } = await seedSeries(scope);
  const odd = await scope.store.transactions.create({
    accountId, date: monthsAgo(2), amount: -4.5, description: "ODD ONE", externalId: "odd",
  });
  const income = await scope.store.transactions.create({
    accountId, date: monthsAgo(2), amount: 100, description: "PAY", externalId: "pay",
  });
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Hand" } })).body as Wire;
  const link = `/api/subscriptions/${made.id}/charges/${odd.id}`;

  const candidates = async () => {
    const out: number[] = [];
    let url: string | undefined = "/api/subscription-charge-candidates?limit=3";
    while (url) {
      const page = (await callApi("GET", url, { headers })).body as { items: Array<{ id: number }>; next?: string };
      out.push(...page.items.map((c) => c.id));
      url = page.next;
    }
    return out;
  };
  assert.ok((await candidates()).includes(odd.id));
  assert.ok(!(await candidates()).includes(income.id), "money in is never a charge");

  assert.equal((await callApi("PUT", `${link}?dry_run=true`, { headers })).status, 204);
  assert.equal((await scope.store.transactions.find(odd.id))!.subscriptionId, null);
  assert.equal((await callApi("PUT", link, { headers })).status, 204);
  assert.equal((await callApi("PUT", link, { headers })).status, 204, "repeating changes nothing");
  assert.ok(!(await candidates()).includes(odd.id));
  assert.equal(((await callApi("GET", `/api/subscriptions/${made.id}/charges`, { headers })).body as { items: unknown[] }).items.length, 1);

  assert.equal((await callApi("PUT", `/api/subscriptions/${made.id}/charges/${income.id}`, { headers })).status, 422);
  assert.equal((await callApi("DELETE", `/api/subscriptions/${made.id}/charges/${income.id}`, { headers })).status, 404);
  assert.equal((await callApi("DELETE", link, { headers })).status, 200);
  assert.equal((await scope.store.transactions.find(odd.id))!.subscriptionLocked, true);
  assert.ok((await candidates()).includes(odd.id), "a detached charge is back in the picker, still locked against detection");
});

test("TERMS: READ, APPLIED WITH THE LINK CHECKED, CONFIRMED; AN APPLICATION OF NOTHING IS 422", async () => {
  const { scope, headers, tokenId } = await person();
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Gym", domain: "gym.example" } })).body as Wire;
  const base = `/api/subscriptions/${made.id}`;
  assert.equal(((await callApi("GET", `${base}/terms`, { headers })).body as { source: string }).source, "YOU");

  const applied = await callApi("POST", `${base}/term-applications`, {
    headers, json: { notice_days: 30, cancel_url: "https://evil.example/cancel", basis: "the provider's price list" },
  });
  assert.equal(applied.status, 200);
  const body = applied.body as { terms: { notice_days: number; cancel_url: string | null; source: string }; dropped: string[] };
  assert.deepEqual([body.terms.notice_days, body.terms.cancel_url, body.terms.source], [30, null, "ASSISTANT"]);
  assert.ok(body.dropped.some((d) => /gym\.example/.test(d)));

  const nothing = await callApi("POST", `${base}/term-applications`, { headers, json: { basis: "no idea at all" } });
  assert.equal(nothing.status, 422);

  const dry = await callApi("POST", `${base}/term-confirmations?dry_run=true`, { headers });
  assert.deepEqual([(dry.body as Wire).dry_run, (dry.body as { terms: { source: string } }).terms.source], [true, "YOU"]);
  assert.equal((await scope.store.subscriptions.list())[0]!.termsSource, "assistant");
  const confirmed = await callApi("POST", `${base}/term-confirmations`, { headers });
  assert.equal((confirmed.body as { terms: { source: string } }).terms.source, "YOU");
  assert.deepEqual((await changes(scope)).reverse().map((r) => [r.actorId, r.operation]), [
    [tokenId, "createSubscription"], [tokenId, "applyTerms"], [tokenId, "confirmTerms"],
  ]);
});

test("THE CANCELLATION LETTER IS A READ: BOTH LANGUAGES, NO MODEL, NOTHING AUDITED", async () => {
  const { scope, headers } = await person(["khipu.subscriptions.read", "khipu.subscriptions.write"]);
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Gym", amount: 30, notice_days: 30 } })).body as Wire;
  const before = (await changes(scope)).length;
  const calls = modelCalls;
  const en = await callApi("GET", `/api/subscriptions/${made.id}/cancellation-letter`, { headers });
  const de = await callApi("GET", `/api/subscriptions/${made.id}/cancellation-letter?language=DE`, { headers });
  assert.equal(en.status, 200);
  assert.match((en.body as { body: string }).body, /Gym/);
  assert.notEqual((en.body as { subject: string }).subject, (de.body as { subject: string }).subject);
  assert.equal((await callApi("GET", `/api/subscriptions/${made.id}/cancellation-letter?language=FR`, { headers })).status, 400);
  assert.equal((await changes(scope)).length, before);
  assert.equal(modelCalls, calls);
});

/* ------------------------------- the job -------------------------------- */

type JobWire = { id: string; status: string; kind: string; result_href: string | null; dry_run?: boolean };

async function settled(headers: Record<string, string>, id: string): Promise<JobWire> {
  for (let i = 0; i < 400; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as JobWire).status !== "running") return r.body as JobWire;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

test("LOOKING UP TERMS IS A JOB: 202 AT /jobs, THE RESULT HOLDS THE CHECKED PROPOSALS, NOTHING IS STORED", async () => {
  const { scope, headers } = await person();
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Gym", kind: "MEMBERSHIP", domain: "gym.example" } })).body as Wire;
  reply = { terms: [
    { provider: "gym", noticeDays: 30, minTermMonths: 12, cancelAtTermOnly: false, cancelUrl: "https://evil.example/x", confidence: "high", basis: "their terms page" },
    { provider: "stranger", noticeDays: 5, minTermMonths: null, cancelAtTermOnly: null, cancelUrl: null, confidence: "low", basis: "not asked about" },
  ] };

  const r = await callApi("POST", "/api/subscription-term-lookups", { headers, json: { subscription_ids: [made.id] } });
  assert.equal(r.status, 202);
  const job = r.body as JobWire;
  assert.equal(job.kind, "subscription-terms");
  assert.equal(r.headers.get("location"), `/api/jobs/${job.id}`);
  assert.equal((await settled(headers, job.id)).status, "done");

  const result = await callApi("GET", `/api/jobs/${job.id}/result`, { headers });
  assert.equal(result.status, 200);
  const found = (result.body as { found: Array<Record<string, unknown>>; cost_usd: number }).found;
  assert.equal(found.length, 1, "a provider that was not asked about is dropped");
  assert.deepEqual([found[0]!.subscription_id, found[0]!.notice_days, found[0]!.cancel_url], [made.id, 30, null]);
  assert.equal((found[0]!.dropped as string[]).length, 1);
  assert.equal((result.body as { cost_usd: number }).cost_usd, 0.004);
  assert.equal((await scope.store.subscriptions.list())[0]!.noticeDays, 0, "the lookup stored nothing");
});

test("A LOOKUP THAT CANNOT RUN IS 422 WITH NO JOB; A DRY RUN CALLS NO MODEL; ai.write IS A COMPANION; A SECOND IS 409", async () => {
  const noKey = await person();
  const mine = (await callApi("POST", "/api/subscriptions", { headers: noKey.headers, json: { name: "Gym" } })).body as Wire;
  const before = modelCalls;
  const refused = await callApi("POST", "/api/subscription-term-lookups", { headers: noKey.headers, json: { subscription_ids: [mine.id] } });
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /not connected/);
  assert.deepEqual(await noKey.scope.store.jobs.listRecent(5), []);

  const { scope, headers } = await person();
  await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const made = (await callApi("POST", "/api/subscriptions", { headers, json: { name: "Gym" } })).body as Wire;
  const nobody = await callApi("POST", "/api/subscription-term-lookups", { headers, json: { subscription_ids: [999999999] } });
  assert.equal(nobody.status, 422);
  assert.match((nobody.body as { detail: string }).detail, /Nothing to look up/);

  const dry = await callApi("POST", "/api/subscription-term-lookups?dry_run=true", { headers, json: { subscription_ids: [made.id] } });
  assert.equal(dry.status, 202);
  assert.equal((dry.body as JobWire).dry_run, true);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  assert.equal(modelCalls, before, "a refused or dry request never reached the model");

  const writeOnly = await person(["khipu.subscriptions.write"]);
  const m2 = (await callApi("POST", "/api/subscriptions", { headers: writeOnly.headers, json: { name: "Gym" } })).body as Wire;
  const denied = await callApi("POST", "/api/subscription-term-lookups", { headers: writeOnly.headers, json: { subscription_ids: [m2.id] } });
  assert.equal(denied.status, 403, "subscriptions.write alone cannot spend the owner's money");

  reply = { terms: [] };
  const first = await callApi("POST", "/api/subscription-term-lookups", { headers, json: { subscription_ids: [made.id] } });
  assert.equal(first.status, 202);
  const again = await callApi("POST", "/api/subscription-term-lookups", { headers, json: { subscription_ids: [made.id] } });
  assert.ok([202, 409].includes(again.status));
  await settled(headers, (first.body as JobWire).id);
});

/* ----------------------------- permissions ------------------------------- */

test("READS NEED subscriptions.read, WRITES NEED subscriptions.write; khipu.read COVERS THE READS ONLY", async () => {
  const reader = await person(["khipu.read"]);
  const writer = await person(["khipu.subscriptions.write"]);
  const nothing = await person(["khipu.accounts.read"]);
  const made = (await callApi("POST", "/api/subscriptions", { headers: writer.headers, json: { name: "Gym" } })).body as Wire;

  for (const path of [
    "/api/subscriptions", `/api/subscriptions/${made.id}`, `/api/subscriptions/${made.id}/charges`,
    `/api/subscriptions/${made.id}/terms`, `/api/subscriptions/${made.id}/cancellation-letter`,
    "/api/subscription-proposals", "/api/subscription-charge-candidates",
  ]) {
    assert.equal((await callApi("GET", path, { headers: nothing.headers })).status, 403, path);
    assert.equal((await callApi("GET", path, { headers: writer.headers })).status, 403, `${path} with write only`);
  }
  assert.equal((await callApi("GET", "/api/subscriptions", { headers: reader.headers })).status, 200);
  for (const [method, path, json] of [
    ["POST", "/api/subscriptions", { name: "x" }],
    ["DELETE", `/api/subscriptions/${made.id}`, undefined],
    ["POST", "/api/subscription-charge-matches", undefined],
    ["POST", "/api/subscription-proposal-dismissals", { keys: ["a"] }],
  ] as const) {
    assert.equal((await callApi(method, path, { headers: reader.headers, json })).status, 403, `${method} ${path}`);
  }
});

/* ------------------------------ two users --------------------------------- */

test("TWO USERS: THE SMALL USER'S TOKEN NEVER SEES THE OTHER'S DATA ON ANY NEW OPERATION", async () => {
  const big = await person();
  const small = await person();
  await saveCredentials(big.scope, "openrouter", { apiKey: "sk-test" });
  await saveCredentials(small.scope, "openrouter", { apiKey: "sk-test" });
  const { ids } = await seedSeries(big.scope);
  const [p] = ((await callApi("GET", "/api/subscription-proposals", { headers: big.headers })).body as { active: Array<{ key: string }> }).active;
  await callApi("POST", "/api/subscription-proposal-confirmations", { headers: big.headers, json: { keys: [p!.key] } });
  const theirs = (await big.scope.store.subscriptions.list())[0]!;
  const mine = (await callApi("POST", "/api/subscriptions", { headers: small.headers, json: { name: "Mine" } })).body as Wire;
  // The control: the other user really does have all of it.
  assert.equal(((await callApi("GET", `/api/subscriptions/${theirs.id}/charges`, { headers: big.headers })).body as { items: unknown[] }).items.length, 6);

  assert.deepEqual(((await callApi("GET", "/api/subscriptions", { headers: small.headers })).body as { items: Wire[] }).items.map((s) => s.id), [mine.id]);
  const none = (await callApi("GET", "/api/subscription-proposals", { headers: small.headers })).body as { active: unknown[]; ended: unknown[]; scanned: number };
  assert.deepEqual([none.active.length, none.ended.length, none.scanned], [0, 0, 1]);
  assert.deepEqual((await callApi("GET", "/api/subscription-charge-candidates", { headers: small.headers })).body, { items: [] });

  const id = theirs.id;
  for (const [method, path, json, ct] of [
    ["GET", `/api/subscriptions/${id}`],
    ["PATCH", `/api/subscriptions/${id}`, { name: "x" }, MERGE],
    ["DELETE", `/api/subscriptions/${id}`],
    ["GET", `/api/subscriptions/${id}/charges`],
    ["PUT", `/api/subscriptions/${id}/charges/${ids[0]}`],
    ["DELETE", `/api/subscriptions/${id}/charges/${ids[0]}`],
    ["GET", `/api/subscriptions/${id}/terms`],
    ["POST", `/api/subscriptions/${id}/term-applications`, { notice_days: 1, basis: "twelve chars!" }],
    ["POST", `/api/subscriptions/${id}/term-confirmations`],
    ["GET", `/api/subscriptions/${id}/cancellation-letter`],
  ] as const) {
    const r = ct
      ? await merge(path, small.headers, json)
      : await callApi(method, path, { headers: small.headers, json });
    assert.equal(r.status, 404, `${method} ${path}`);
  }
  // My own subscription, their charge: the charge is not mine to attach.
  assert.equal((await callApi("PUT", `/api/subscriptions/${mine.id}/charges/${ids[0]}`, { headers: small.headers })).status, 404);
  assert.equal((await big.scope.store.transactions.find(ids[0]!))!.subscriptionId, theirs.id);

  // Their key confirms nothing for me, and their id is not looked up for me.
  assert.equal((await callApi("POST", "/api/subscription-proposal-confirmations", { headers: small.headers, json: { keys: [p!.key] } })).status, 422);
  const calls = modelCalls;
  assert.equal((await callApi("POST", "/api/subscription-term-lookups", { headers: small.headers, json: { subscription_ids: [theirs.id] } })).status, 422);
  assert.equal(modelCalls, calls);
  assert.equal((await big.scope.store.subscriptions.list()).length, 1);
  assert.equal(theirs.name, (await big.scope.store.subscriptions.list())[0]!.name);
});
