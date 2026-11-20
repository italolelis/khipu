import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   ADVICE AND THE PROFILE OVER HTTP (khipu-private#257), through `callApi`, so every response
   is also checked against the spec (the job result against the `JobResult` union).

   NO REAL MODEL: the client module is replaced before the harness imports the
   route that reaches it, and `modelCalls` says what would have been sent.

   THE ACCOUNT-SECURITY OPERATIONS ARE NOT HERE BECAUSE THEY ARE NOT IN THE API:
   `account-security.test.ts` drives them with a stubbed Management API, and the
   last test below proves no route names them.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

let modelCalls = 0;
const real = await import("@/lib/ai/client");
mock.module("@/lib/ai/client", {
  namedExports: {
    ...real,
    chatJson: async (o: { schema: { name: string } }) => {
      modelCalls++;
      if (o.schema.name !== "advice") throw new Error(`unexpected schema ${o.schema.name}`);
      return {
        model: "stub/model", promptTokens: 1, completionTokens: 1, costUsd: 0.003, generationId: null,
        data: {
          headline: "Spending is steady.",
          actions: [{
            title: "Review idle cash", why: "It earns little.", how: "Move it.", impact: "a little",
            effort: "an hour", horizon: "this month", signals: ["not-a-real-signal"],
          }],
          watchOut: ["Check the dates."],
          portfolio: { assessment: "", findings: [], dataGaps: [] },
        },
      };
    },
  },
} as Parameters<typeof mock.module>[1]);

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { saveCredentials } = await import("@/lib/sources/credentials");

type Permission = Parameters<typeof createToken>[1]["permissions"][number];
const MERGE = "application/merge-patch+json";
const ALL: Permission[] = [
  "khipu.profile.read", "khipu.profile.write", "khipu.ai.write", "khipu.read", "khipu.jobs.read",
];

async function owner(permissions: Permission[] = ALL, opts: { key?: boolean } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `ap-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  if (opts.key !== false) await saveCredentials(scope, "openrouter", { apiKey: "sk-test" });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, tokenId: t.id, headers: { authorization: `Bearer ${t.secret}` } };
}

const patch = (headers: Record<string, string>, body: unknown, query = "") =>
  callApi("PATCH", `/api/profile${query}`, { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

const changes = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

type WireProfile = {
  currency: string; residence: string | null; dry_run?: boolean;
  preferences: { risk_tolerance: string; emergency_months: number; sidebar: string; date_format: string };
  marginal_rate: number | null; marginal_rate_source: string;
};
type WireJob = { id: string; status: string; result_href: string | null; dry_run?: boolean };

async function settled(headers: Record<string, string>, id: string): Promise<WireJob> {
  for (let i = 0; i < 400; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as WireJob).status !== "running") return r.body as WireJob;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the job never finished");
}

/* --------------------------------- profile --------------------------------- */

test("A PROFILE NOBODY HAS SAVED READS AS ITS DEFAULTS, IN SNAKE_CASE WITH UPPER_SNAKE ENUMS", async () => {
  const { headers } = await owner();
  const r = await callApi("GET", "/api/profile", { headers });
  assert.equal(r.status, 200);
  const p = r.body as WireProfile;
  assert.equal(p.currency, "EUR");
  assert.equal(p.residence, null);
  assert.deepEqual(
    [p.preferences.risk_tolerance, p.preferences.emergency_months, p.preferences.sidebar, p.preferences.date_format],
    ["MODERATE", 6, "AUTO", "ISO"],
  );
});

test("PATCH MERGES: ONE PREFERENCE MOVES, THE OTHERS AND THE TAX ANSWERS STAY, AND THE TOKEN IS AUDITED", async () => {
  const { scope, tokenId, headers } = await owner();
  const first = await patch(headers, { residence: "DE", tax_answers: { grossIncome: 90000, churchTax: true } });
  assert.equal(first.status, 200);

  const r = await patch(headers, { preferences: { risk_tolerance: "AGGRESSIVE", date_format: "DMY_SLASH" } });
  assert.equal(r.status, 200);
  const p = r.body as WireProfile & { tax_answers: Record<string, unknown> };
  assert.equal(p.preferences.risk_tolerance, "AGGRESSIVE");
  assert.equal(p.preferences.date_format, "DMY_SLASH");
  assert.equal(p.preferences.emergency_months, 6, "an untouched preference is unchanged");
  assert.equal(p.residence, "DE");
  assert.deepEqual(p.tax_answers, { grossIncome: 90000, churchTax: true }, "tax answers the patch never named survive");
  assert.ok(!("dry_run" in p));

  const stored = await scope.store.meta.read();
  assert.equal(JSON.parse(stored!.preferences as string).riskTolerance, "aggressive");

  const rows = await changes(scope);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].actor, rows[0].actorId, rows[0].operation, rows[0].target],
    ["PAT", tokenId, "updateProfile", "profile"]);
});

test("THE FIVE RETIREMENT ASSUMPTIONS ARE ONE PATCH (khipu-private#434), AND EVERY OTHER PROFILE MEMBER STAYS", async () => {
  const { headers } = await owner();
  await patch(headers, { residence: "DE", tax_answers: { grossIncome: 90000 }, preferences: { emergency_months: 9 } });
  const before = (await callApi("GET", "/api/profile", { headers })).body as WireProfile & Record<string, unknown>;

  const r = await patch(headers, { preferences: {
    retirement_date: "2055-06-30", expected_real_return: 4.5, retirement_monthly_funding: 600,
    target_retirement_income: 2500, withdrawal_rate: 3.5,
  } });
  assert.equal(r.status, 200);
  const after = r.body as WireProfile & { preferences: Record<string, unknown> } & Record<string, unknown>;
  const retirement = ["retirement_date", "expected_real_return", "retirement_monthly_funding",
    "target_retirement_income", "withdrawal_rate"];
  assert.deepEqual(retirement.map((k) => after.preferences[k]), ["2055-06-30", 4.5, 600, 2500, 3.5]);

  const rest = (o: Record<string, unknown> & { preferences: Record<string, unknown> }) => ({
    ...o, preferences: Object.fromEntries(Object.entries(o.preferences).filter(([k]) => !retirement.includes(k))),
  });
  assert.deepEqual(rest(after), rest(before as never), "nothing but the five moved");
});

test("AN EMPTY PATCH CHANGES NOTHING AND LOGS NOTHING; null CLEARS ONLY WHAT MAY BE CLEARED", async () => {
  const { scope, headers } = await owner();
  await patch(headers, { residence: "DE", tax_notes: "hello" });
  const before = (await changes(scope)).length;

  const empty = await patch(headers, {});
  assert.equal(empty.status, 200);
  assert.equal((await changes(scope)).length, before, "a write that changed nothing is not in the log");

  const cleared = await patch(headers, { residence: null, tax_notes: null });
  assert.equal(cleared.status, 200);
  assert.equal((cleared.body as WireProfile).residence, null);

  const bad = await patch(headers, { currency: null });
  assert.equal(bad.status, 400, "a currency cannot be removed");
});

test("DRY RUN: THE ANSWER THE REAL CALL GIVES PLUS THE MARKER, AND THE STORE AND LOG UNCHANGED", async () => {
  const { scope, headers } = await owner();
  const dry = await patch(headers, { currency: "USD" }, "?dry_run=true");
  assert.equal(dry.status, 200);
  assert.equal((dry.body as WireProfile).dry_run, true);
  assert.equal((dry.body as WireProfile).currency, "USD");
  const after = (await callApi("GET", "/api/profile", { headers })).body as WireProfile;
  assert.equal(after.currency, "EUR", "a dry run stores nothing");
  assert.equal((await changes(scope)).length, 0);

  const real = await patch(headers, { currency: "USD" });
  const { dry_run: _m, ...preview } = dry.body as WireProfile;
  void _m;
  assert.deepEqual(preview, real.body);
});

test("VALUES THE SHAPE CANNOT REFUSE ARE REFUSED BY THE OPERATION: 422, AND NOTHING WRITTEN", async () => {
  const { scope, headers } = await owner();
  const r = await patch(headers, { preferences: { risk_tolerance: "RECKLESS" } });
  assert.equal(r.status, 422);
  const rate = await patch(headers, { marginal_rate_source: "MANUAL", marginal_rate: 130 });
  assert.equal(rate.status, 400, "the spec's own bound catches a rate over 100 first");
  assert.equal((await changes(scope)).length, 0);
});

test("PERMISSIONS: profile.read ALONE CANNOT WRITE, khipu.read COVERS THE READ, profile.write ALONE CANNOT READ", async () => {
  const reader = await owner(["khipu.profile.read"]);
  assert.equal((await patch(reader.headers, { currency: "USD" })).status, 403);
  assert.equal((await callApi("GET", "/api/profile", { headers: reader.headers })).status, 200);

  const everything = await owner(["khipu.read"]);
  assert.equal((await callApi("GET", "/api/profile", { headers: everything.headers })).status, 200);

  const writer = await owner(["khipu.profile.write"]);
  assert.equal((await callApi("GET", "/api/profile", { headers: writer.headers })).status, 403);
});

test("TWO USERS: A TOKEN READS AND WRITES ONLY ITS OWNER'S PROFILE", async () => {
  const big = await owner();
  const small = await owner();
  await patch(big.headers, { currency: "USD", residence: "DE", preferences: { risk_tolerance: "AGGRESSIVE" } });
  assert.equal((await big.scope.store.meta.read())?.currency, "USD", "the other user's profile exists before the read");

  const seen = (await callApi("GET", "/api/profile", { headers: small.headers })).body as WireProfile;
  assert.equal(seen.currency, "EUR");
  assert.equal(seen.residence, null);
  assert.equal(seen.preferences.risk_tolerance, "MODERATE");

  await patch(small.headers, { currency: "GBP" });
  assert.equal((await big.scope.store.meta.read())?.currency, "USD", "writing as the small user left the big one alone");
});

/* ---------------------------------- advice --------------------------------- */

test("NO ADVICE YET IS 404, NOT AN EMPTY ADVICE", async () => {
  const { headers } = await owner();
  const r = await callApi("GET", "/api/advice", { headers });
  assert.equal(r.status, 404);
  assert.match((r.body as { detail: string }).detail, /advice-refreshes/);
});

test("A REFRESH IS 202 WITH A LOCATION; THE JOB'S RESULT IS THE ADVICE GET /advice THEN READS", async () => {
  const { scope, headers } = await owner();
  const before = modelCalls;
  const r = await callApi("POST", "/api/advice-refreshes", { headers });
  assert.equal(r.status, 202);
  const job = r.body as WireJob & { kind: string };
  assert.equal(job.kind, "advice");
  assert.equal(r.headers.get("location"), `/api/jobs/${job.id}`);

  const done = await settled(headers, job.id);
  assert.equal(done.status, "done");
  assert.equal(modelCalls, before + 1);

  const result = await callApi("GET", done.result_href!, { headers });
  assert.equal(result.status, 200);
  const read = await callApi("GET", "/api/advice", { headers });
  assert.equal(read.status, 200);
  const advice = read.body as {
    advice: { headline: string; actions: { effort: string; horizon: string; signals: string[] }[] };
    stale: boolean; model: string; verdicts: unknown[];
  };
  assert.equal(advice.advice.headline, "Spending is steady.");
  assert.deepEqual([advice.advice.actions[0].effort, advice.advice.actions[0].horizon], ["AN_HOUR", "THIS_MONTH"]);
  assert.deepEqual(advice.advice.actions[0].signals, [], "an id the report never contained is dropped before it is stored");
  assert.equal(advice.model, "stub/model");
  assert.equal(advice.stale, false);
  assert.deepEqual(result.body, read.body, "the job result and the read are one shape");
  assert.ok(await scope.store.advice.find("overview"), "the cache row is the one the page reads");
});

test("A REFRESH THAT CANNOT RUN IS 422 WITH NO JOB; A DRY RUN CALLS NO MODEL AND STARTS NO JOB", async () => {
  const noKey = await owner(ALL, { key: false });
  const before = modelCalls;
  const refused = await callApi("POST", "/api/advice-refreshes", { headers: noKey.headers });
  assert.equal(refused.status, 422);
  assert.match((refused.body as { detail: string }).detail, /not connected/);
  assert.deepEqual(await noKey.scope.store.jobs.listRecent(5), []);

  const off = await owner();
  await patch(off.headers, { preferences: { ai_enabled: false } });
  const switchedOff = await callApi("POST", "/api/advice-refreshes", { headers: off.headers });
  assert.equal(switchedOff.status, 422);
  assert.match((switchedOff.body as { detail: string }).detail, /switched off/);

  const { scope, headers } = await owner();
  const dry = await callApi("POST", "/api/advice-refreshes?dry_run=true", { headers });
  assert.equal(dry.status, 202);
  assert.equal((dry.body as WireJob).dry_run, true);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  assert.equal(await scope.store.advice.find("overview"), undefined);
  assert.equal(modelCalls, before, "nothing refused or previewed reached the model");
});

test("ai.write ALONE CANNOT REFRESH: THE RESULT IS A SUMMARY OF EVERYTHING, SO khipu.read IS REQUIRED TOO", async () => {
  const { headers, scope } = await owner(["khipu.ai.write", "khipu.jobs.read"]);
  const r = await callApi("POST", "/api/advice-refreshes", { headers });
  assert.equal(r.status, 403);
  assert.deepEqual(await scope.store.jobs.listRecent(5), []);
  const read = await owner(["khipu.ai.read"]);
  assert.equal((await callApi("GET", "/api/advice", { headers: read.headers })).status, 403, "ai.read is narrower than the advice");
});

test("TWO USERS: ADVICE IS PER OWNER, AND A REFRESH BY ONE NEVER SHOWS UP FOR THE OTHER", async () => {
  const big = await owner();
  const small = await owner();
  const job = (await callApi("POST", "/api/advice-refreshes", { headers: big.headers })).body as WireJob;
  assert.equal((await settled(big.headers, job.id)).status, "done");
  assert.ok(await big.scope.store.advice.find("overview"), "the other user's advice exists before the read");

  assert.equal((await callApi("GET", "/api/advice", { headers: small.headers })).status, 404);
  assert.equal((await callApi("GET", `/api/jobs/${job.id}`, { headers: small.headers })).status, 404);
  assert.equal(await small.scope.store.advice.find("overview"), undefined);
});

/* ------------------------- what the API does not have ---------------------- */

test("NO ROUTE NAMES AN ACCOUNT-SECURITY OPERATION", async () => {
  const { headers } = await owner();
  for (const path of ["/api/account", "/api/account/email", "/api/account/name", "/api/password-resets", "/api/two-factor", "/api/rail-state"]) {
    const r = await callApi("GET", path, { headers });
    assert.equal(r.status, 404, path);
  }
});

/* ---------------------- the four members that were removed ----------------------
   `note`, `locale`, `income_floor` and `drift_tolerance` changed nothing (khipu-private#432,
   ADR-0033). A patch that still sends one is REFUSED rather than ignored: an
   ignored member reads as a setting that took, which is the very thing that made
   them dead. `ProfilePatch` and `PreferencesPatch` carry `additionalProperties:
   false`, so the refusal is the spec's, and the read no longer returns them. */
test("A PATCH SENDING A REMOVED MEMBER IS REFUSED, AND THE READ NO LONGER RETURNS ONE", async () => {
  const { scope, headers } = await owner();
  const before = await scope.store.meta.read();

  for (const body of [
    { note: "A subtitle" },
    { locale: "de-DE" },
    { preferences: { income_floor: 300 } },
    { preferences: { drift_tolerance: 8 } },
  ]) {
    const r = await patch(headers, body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await scope.store.meta.read(), before, "a refused patch wrote something");

  const p = (await callApi("GET", "/api/profile", { headers })).body as Record<string, unknown>;
  assert.ok(!("note" in p) && !("locale" in p));
  const prefs = p.preferences as Record<string, unknown>;
  assert.ok(!("income_floor" in prefs) && !("drift_tolerance" in prefs));
});

test("STORED PREFERENCES STILL HOLDING A REMOVED KEY READ WITHOUT ERROR AND ARE NOT RETURNED", async () => {
  const { scope, headers } = await owner();
  // What a database written before khipu-private#432 holds: the two keys inside the JSON blob.
  await scope.store.meta.save({
    preferences: JSON.stringify({ emergencyMonths: 9, incomeFloor: 500, driftTolerance: 5 }),
  });
  const r = await callApi("GET", "/api/profile", { headers });
  assert.equal(r.status, 200);
  const prefs = (r.body as WireProfile).preferences as unknown as Record<string, unknown>;
  assert.equal(prefs.emergency_months, 9);
  assert.ok(!("income_floor" in prefs) && !("drift_tolerance" in prefs));
});
