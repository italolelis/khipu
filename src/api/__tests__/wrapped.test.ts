import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   WRAPPED OVER HTTP (#152, ADR-0042): the year's facts, wrapped once and read back
   frozen, through the in-process harness so every response is checked against
   `api/openapi.yaml`.

   THE CLOCK IS THE APP'S (`@/lib/clock`), moved per test: before the Wrapped cutoff
   the year does not exist (404), after it a reader may wrap it once. The cutoff is
   the default, 12-22, so the window is 2026-01-01..2026-12-22 and December is the
   partial month.

   EXPECTED FIGURES ARE WORKED BY HAND from the seeded rows below, never recomputed
   the way the code computes them.
--------------------------------------------------------------------------- */

let TODAY = "2026-12-23";
mock.module("@/lib/clock", {
  namedExports: { today: () => TODAY, nowSeconds: () => Math.floor(Date.now() / 1000) },
});

/* --- #153 --- */
/* THE PRICE STEP IS STUBBED, NEVER A PROVIDER: a wrap refreshes prices before it computes
   the facts, and a test that holds `syncPrices` open can stand between the two. Every other
   export is the real one, because the read model imports helpers from the same module. */
let pricesHeld = false;
const order: string[] = [];
const realPrices = await import("@/lib/prices/sync");
mock.module("@/lib/prices/sync", {
  namedExports: {
    ...realPrices,
    syncPrices: async () => {
      order.push("prices");
      while (pricesHeld) await new Promise((r) => setTimeout(r, 5));
      return { securities: 1, resolved: 0, unresolved: [], pricesWritten: 0, fxWritten: 0, holdingsValued: 1, warnings: [], conflicts: [] };
    },
  },
} as Parameters<typeof mock.module>[1]);
/* --- end #153 --- */

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { NO_INCOME_FOR_RATE, INVESTED_MORE_THAN_INCOME } = await import("@/lib/selectors");

type Scope = ReturnType<typeof scopeFor>;
type Fig = { status: "KNOWN" | "WITHHELD"; value?: number; reason?: string };
type Wrapped = {
  year: number; facts_version: number; design_version: string; currency: string;
  window: { from: string; through: string; whole_months: string[]; partial_month: string | null };
  intro: { transactions: number; sources: number; partial_month_left_out?: { month: string; covered_by: string[] } };
  money: {
    money_in: { amount: number; currency: string }; spent: { amount: number; currency: string };
    savings_rate: Fig; last_year_savings_rate: Fig; months_spent_over_income: string[];
  };
  sync_failures: string[];
};
type Job = { id: string; status: string; message: string | null };
const PROBLEM = "https://khipu.money/problems/";

async function owner(permissions: string[] = ["khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `wr-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), {
    signIn: { auth: "off" }, name: "agent", permissions: permissions as Parameters<typeof createToken>[1]["permissions"],
  });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

/** A bank account at ING and the three categories a year needs. */
async function household(scope: Scope, institution = "ing") {
  const account = await scope.store.accounts.create({
    name: "Current", sourceKey: `${institution}-${scope.userId}`, institution, kind: "checking", currency: "EUR",
  });
  const cat = async (name: string, bucket: "income" | "invest" | "variable") =>
    (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket })).id;
  const c = { salary: await cat("Salary", "income"), invest: await cat("Investing", "invest"), food: await cat("Food", "variable") };
  let n = 0;
  const tx = (date: string, amount: number, categoryId: string) => scope.store.transactions.create({
    accountId: account.id, date, amount, currency: "EUR", description: `row ${n}`, externalId: `wr-${n++}`, categoryId,
  });
  return { account, c, tx };
}

/** Poll the job the POST started until it settles. */
async function settled(headers: Record<string, string>, id: string): Promise<Job> {
  for (let i = 0; i < 300; i++) {
    const r = await callApi("GET", `/api/jobs/${id}`, { headers });
    if ((r.body as Job).status !== "running") return r.body as Job;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("the wrap never finished");
}

async function wrap(headers: Record<string, string>, year = 2026): Promise<Wrapped> {
  const post = await callApi("POST", `/api/wrapped/${year}`, { headers });
  assert.equal(post.status, 202, JSON.stringify(post.body));
  const job = await settled(headers, (post.body as Job).id);
  assert.equal(job.status, "done", job.message ?? "");
  const got = await callApi("GET", `/api/wrapped/${year}`, { headers });
  assert.equal(got.status, 200, JSON.stringify(got.body));
  return got.body as Wrapped;
}

test("BEFORE THE WRAPPED CUTOFF THE YEAR DOES NOT EXIST: GET AND POST ARE 404 wrapped-not-open", async () => {
  const o = await owner();
  TODAY = "2026-12-22";
  try {
    for (const method of ["GET", "POST"]) {
      const r = await callApi(method, "/api/wrapped/2026", { headers: o.headers });
      assert.equal(r.status, 404, method);
      assert.equal((r.body as { type: string }).type, `${PROBLEM}wrapped-not-open`, method);
    }
    TODAY = "2026-12-23";
    for (const year of [2025, 2027]) {
      const r = await callApi("POST", `/api/wrapped/${year}`, { headers: o.headers });
      assert.equal((r.body as { type: string }).type, `${PROBLEM}wrapped-not-open`, `${year} has no story`);
    }
  } finally {
    TODAY = "2026-12-23";
  }
});

test("AFTER THE CUTOFF: NOT WRAPPED IS 404 not-wrapped, POST WRAPS, GET READS IT, A SECOND POST IS 409 already-wrapped", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);

  const before = await callApi("GET", "/api/wrapped/2026", { headers: o.headers });
  assert.equal(before.status, 404);
  assert.equal((before.body as { type: string }).type, `${PROBLEM}not-wrapped`);

  const w = await wrap(o.headers);
  assert.equal(w.year, 2026);
  assert.equal(w.facts_version, 1);
  assert.equal(w.design_version, "2026");

  const again = await callApi("POST", "/api/wrapped/2026", { headers: o.headers });
  assert.equal(again.status, 409);
  assert.equal((again.body as { type: string }).type, `${PROBLEM}already-wrapped`);
});

test("THE YEAR'S FACTS: THE WINDOW, THE PARTIAL MONTH, MONEY IN AND OUT, THE RATE, LAST YEAR'S, THE TIGHT MONTHS", async () => {
  const o = await owner();
  const h = await household(o.scope);
  /* ING has a row on 2024-12-15, so it is like for like with 2025. */
  await h.tx("2024-12-15", -10, h.c.food);
  /* 2025's same window: 3000 in, 300 invested, a rate of 10%. */
  await h.tx("2025-01-02", 3000, h.c.salary);
  await h.tx("2025-01-10", -300, h.c.invest);
  /* 2026: January 3000 in, 600 invested, 1000 spent; February 3000 in, 3500 spent;
     December 3000 in and 200 spent by the 22nd, and 999 spent the day after, outside. */
  await h.tx("2026-01-02", 3000, h.c.salary);
  await h.tx("2026-01-10", -600, h.c.invest);
  await h.tx("2026-01-15", -1000, h.c.food);
  await h.tx("2026-02-02", 3000, h.c.salary);
  await h.tx("2026-02-20", -3500, h.c.food);
  await h.tx("2026-12-01", 3000, h.c.salary);
  await h.tx("2026-12-10", -200, h.c.food);
  await h.tx("2026-12-23", -999, h.c.food);

  const w = await wrap(o.headers);
  assert.deepEqual(w.window, {
    from: "2026-01-01", through: "2026-12-22",
    whole_months: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08",
      "2026-09", "2026-10", "2026-11"],
    partial_month: "2026-12",
  });
  assert.equal(w.currency, "EUR");
  assert.equal(w.intro.transactions, 7, "three in January, two in February, two in December; the 23 December row is outside");
  assert.equal(w.intro.sources, 1);
  assert.equal(w.intro.partial_month_left_out, undefined);
  assert.deepEqual(w.money.money_in, { amount: 9000, currency: "EUR" });
  assert.deepEqual(w.money.spent, { amount: 4700, currency: "EUR" });
  assert.equal(w.money.savings_rate.status, "KNOWN");
  assert.ok(Math.abs(w.money.savings_rate.value! - 600 / 9000 * 100) < 1e-9, String(w.money.savings_rate.value));
  assert.equal(w.money.last_year_savings_rate.status, "KNOWN", w.money.last_year_savings_rate.reason);
  assert.ok(Math.abs(w.money.last_year_savings_rate.value! - 10) < 1e-9);
  assert.deepEqual(w.money.months_spent_over_income, ["2026-02"]);
  assert.deepEqual(w.sync_failures, []);
});

test("A WRAPPED YEAR IS FROZEN: A ROW IMPORTED LATER DOES NOT MOVE IT", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const first = await wrap(o.headers);
  await h.tx("2026-03-05", 5000, h.c.salary);
  const later = await callApi("GET", "/api/wrapped/2026", { headers: o.headers });
  assert.deepEqual(later.body, first);
});

test("A STORED AGGREGATE THAT CLAIMS A SOURCE OF THE PARTIAL MONTH LEAVES THAT MONTH OUT, AND SAYS SO", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  await h.tx("2026-12-01", 2000, h.c.salary);
  await h.tx("2026-12-05", -100, h.c.food);
  await o.scope.store.periods.create(
    { key: "2026-12", label: "December 2026", netIncome: 4000, source: "manual", isDerived: false, coversSources: "ing,amex" },
    [{ category: "Rent", bucket: "fixed", amount: 1200 }],
  );
  const w = await wrap(o.headers);
  assert.equal(w.window.partial_month, null);
  assert.deepEqual(w.intro.partial_month_left_out, { month: "2026-12", covered_by: ["ING (DE)", "American Express"] });
  assert.deepEqual(w.money.money_in, { amount: 3000, currency: "EUR" }, "neither December's rows nor the aggregate count");
  assert.equal(w.intro.transactions, 1, "the story rests on the rows it counted");
});

test("THE RATE IS WITHHELD FOR CASHFLOW'S REASONS: NO INCOME, AND INVESTING MORE THAN CAME IN", async () => {
  const none = await owner();
  const a = await household(none.scope);
  await a.tx("2026-04-04", -50, a.c.food);
  const w1 = await wrap(none.headers);
  assert.deepEqual(w1.money.savings_rate, { status: "WITHHELD", reason: NO_INCOME_FOR_RATE });

  const over = await owner();
  const b = await household(over.scope);
  await b.tx("2026-04-01", 1000, b.c.salary);
  await b.tx("2026-04-02", -1500, b.c.invest);
  const w2 = await wrap(over.headers);
  assert.deepEqual(w2.money.savings_rate, { status: "WITHHELD", reason: INVESTED_MORE_THAN_INCOME });
});

test("LAST YEAR'S RATE IS LEFT OUT WHEN A SOURCE STARTED THIS YEAR, AND THE REASON NAMES IT", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-05", 3000, h.c.salary);
  await h.tx("2026-01-06", -300, h.c.invest);
  const w = await wrap(o.headers);
  assert.equal(w.money.savings_rate.status, "KNOWN");
  assert.equal(w.money.last_year_savings_rate.status, "WITHHELD");
  assert.match(w.money.last_year_savings_rate.reason!, /ING/);
});

test("ONE READER'S WRAPPED YEAR IS NOT ANOTHER'S", async () => {
  const a = await owner();
  const ha = await household(a.scope);
  await ha.tx("2026-05-01", 3000, ha.c.salary);
  await wrap(a.headers);
  const b = await owner();
  const r = await callApi("GET", "/api/wrapped/2026", { headers: b.headers });
  assert.equal((r.body as { type: string }).type, `${PROBLEM}not-wrapped`);
});

test("PERMISSIONS: wrapped.read CANNOT WRAP, khipu.read COVERS THE READ", async () => {
  const ro = await owner(["khipu.wrapped.read"]);
  const r = await callApi("POST", "/api/wrapped/2026", { headers: ro.headers });
  assert.equal(r.status, 403);
  const broad = await owner(["khipu.read"]);
  const g = await callApi("GET", "/api/wrapped/2026", { headers: broad.headers });
  assert.equal(g.status, 404, "allowed to ask, and told the year is not wrapped");
});

/* --- #153 --- */
/* ---------------------------------------------------------------------------
   THE LAST SYNC (#153). Wrapping syncs every connected Source over the RECENT range
   through the sync-all loop, then refreshes prices, then computes the facts. NO TEST
   HERE REACHES A BANK: the Sources are stubs pushed into the registry, and the bank
   connection is the in-process fake Aggregator.
--------------------------------------------------------------------------- */
const { ADAPTERS } = await import("@/lib/sources/registry");
const { saveCredentials, setStatus } = await import("@/lib/sources/credentials");
const { useAggregator: installAggregator } = await import("@/lib/aggregators/registry");
const { fakeAggregator } = await import("@/lib/aggregators/__tests__/fake-aggregator");
const { startBankConsent, completeBankConsent } = await import("@/services/bank-connections");
type SourceAdapter = import("@/lib/sources/types").SourceAdapter;

const SYNCING: Parameters<typeof owner>[0] = [
  "khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read", "khipu.sources.write", "khipu.portfolio.write",
];

/** A connected Source whose fetch records the `since` it was asked for, or fails. */
async function source(scope: Scope, fails = false) {
  const id = `stub-${randomUUID().slice(0, 8)}`;
  const asked: Array<string> = [];
  const adapter: SourceAdapter = {
    id, name: `Bank ${id}`, kind: "api", category: "bank",
    capabilities: {} as SourceAdapter["capabilities"], description: "A stub", setupHint: "",
    credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
    test: async () => ({ ok: true, detail: "Stub account" }),
    fetch: async (_c, o) => {
      asked.push(o.since ?? "all");
      order.push("fetch");
      if (fails) throw new Error("The bank answered 503.");
      return { accounts: [], transactions: [], holdings: [], warnings: [] };
    },
  };
  ADAPTERS.push(adapter);
  await saveCredentials(scope, id, { apiKey: "secret-key-1234" });
  await setStatus(scope, id, "connected", "ok", true);
  return { id, name: adapter.name, asked };
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

test("WRAPPING SYNCS EVERY CONNECTED SOURCE OVER THE RECENT RANGE, AND NEVER REQUESTS A BACKFILL", async () => {
  const o = await owner(SYNCING);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const a = await source(o.scope);
  const b = await source(o.scope);
  await wrap(o.headers);
  for (const s of [a, b]) {
    assert.equal(s.asked.length, 1, `${s.name} is synced once`);
    assert.notEqual(s.asked[0], "all", "no lower bound is a full-history backfill");
    /* "recent" is the last ninety days; a year, year to date or all would reach further back. */
    assert.ok(s.asked[0]! >= daysAgo(91), `${s.asked[0]} is inside the recent range`);
  }
});

test("A SOURCE WHOSE SYNC FAILS DOES NOT STOP THE WRAP: IT IS STORED ON THE SNAPSHOT BY NAME", async () => {
  const o = await owner(SYNCING);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const good = await source(o.scope);
  const bad = await source(o.scope, true);
  const w = await wrap(o.headers);
  assert.deepEqual(w.sync_failures, [bad.name]);
  assert.equal(good.asked.length, 1);
  assert.deepEqual(w.money.money_in, { amount: 3000, currency: "EUR" }, "the facts are computed all the same");
});
test("PRICES ARE REFRESHED AFTER THE SOURCES HAVE SYNCED AND BEFORE THE FACTS ARE COMPUTED", async () => {
  const o = await owner(SYNCING);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  await o.scope.store.holdings.replace([h.account.id], [{ accountId: h.account.id, name: "World fund", value: 100, shares: 1 }]);
  await source(o.scope);
  order.length = 0;
  pricesHeld = true;
  try {
    const post = await callApi("POST", "/api/wrapped/2026", { headers: o.headers });
    assert.equal(post.status, 202);
    for (let i = 0; i < 300 && !order.includes("prices"); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(order, ["fetch", "prices"], "the Source first, then prices");
    /* Held inside the price refresh: nothing is wrapped yet. */
    const during = await callApi("GET", "/api/wrapped/2026", { headers: o.headers });
    assert.equal((during.body as { type: string }).type, `${PROBLEM}not-wrapped`);
    pricesHeld = false;
    const job = await settled(o.headers, (post.body as Job).id);
    assert.equal(job.status, "done", job.message ?? "");
    assert.equal((await callApi("GET", "/api/wrapped/2026", { headers: o.headers })).status, 200);
  } finally {
    pricesHeld = false;
  }
});

test("A TOKEN THAT MAY WRAP BUT NOT SYNC WRAPS WHAT IS THERE, AND THE JOB SAYS SO", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const s = await source(o.scope);
  const post = await callApi("POST", "/api/wrapped/2026", { headers: o.headers });
  const job = await settled(o.headers, (post.body as Job).id);
  assert.equal(job.status, "done");
  assert.match(job.message ?? "", /not synced/);
  assert.equal(s.asked.length, 0, "no sync without khipu.sources.write");
});

test("A RATE-LIMITED BANK IS RECORDED AS IT IS TODAY, ASKED ONCE, AND NAMED ON THE SNAPSHOT", async () => {
  const o = await owner(SYNCING);
  await o.scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const fake = fakeAggregator({ banks: [{ name: "Example Bank", country: "DE", accounts: [{ iban: "DE00000000000000000001", name: "Current", balance: 1, rows: [] }] }] });
  const restore = installAggregator(() => fake);
  process.env.APP_BASE_URL ??= "https://khipu.example.invalid";
  try {
    const ctx = sessionContext(o.scope);
    const started = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
    const state = new URL(started.url ?? "about:blank").searchParams.get("state")!;
    const done = await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
    if (done.job) await settled(o.headers, done.job.id);
    const fetches = () => fake.calls.filter((c) => c.op === "fetch");
    const before = fetches().length;
    fake.failNext("fetch", "rate-limited");

    const w = await wrap(o.headers);
    assert.deepEqual(w.sync_failures, ["Example Bank"]);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fetches().length, before + 1, "asked once, never again on its own");
    assert.ok(fetches().at(-1)!.since! >= daysAgo(91), "the recent range, never a backfill");
    const row = (await o.scope.store.connections.listAll()).find((c) => c.sourceId === done.sourceId);
    assert.ok(row?.rateLimitedAt, "the refusal is dated on the Connection, as a sync dates it");
    assert.equal(row?.status, "connected", "the bank said not now, not broken");
  } finally {
    restore();
  }
});
test("BEFORE A YEAR IS WRAPPED, EACH SOURCE IS LISTED WITH ITS LAST SUCCESSFUL SYNC, OR ITS NEWEST FILE DAY", async () => {
  const { getWrapReadiness, WrappedNotOpen } = await import("@/services/wrapped");
  const { markSynced } = await import("@/lib/sources/credentials");
  const o = await owner(SYNCING);
  const ctx = sessionContext(o.scope);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const synced = await source(o.scope);
  await markSynced(o.scope, synced.id);
  const never = await source(o.scope);
  const broken = await source(o.scope);
  await setStatus(o.scope, broken.id, "error", "bad key");

  const r = await getWrapReadiness(ctx, { year: 2026 });
  assert.equal(r.today, "2026-12-23");
  const byName = new Map(r.sources.map((x) => [x.name, x]));
  assert.deepEqual(byName.get(synced.name), {
    name: synced.name, route: "sync", willSync: true, lastSynced: new Date().toISOString().slice(0, 10), latest: null,
  });
  assert.equal(byName.get(never.name)?.lastSynced, null, "never synced is not a date");
  assert.equal(byName.get(broken.name)?.willSync, false, "a Connection in error is not synced by the wrap");
  assert.deepEqual(byName.get("ING (DE)"), {
    name: "ING (DE)", route: "file", willSync: false, lastSynced: null, latest: "2026-03-02",
  });

  TODAY = "2026-12-22";
  try {
    await assert.rejects(getWrapReadiness(ctx, { year: 2026 }), WrappedNotOpen);
  } finally {
    TODAY = "2026-12-23";
  }
});
/* --- end #153 --- */

/* --- #156 --- */
/* THE PORTFOLIO CARD'S FACTS. One fund in euros at a broker, round closes:
   10 shares bought at 100 in 2025, 110 at the end of January, 99 from the end of
   February, 50 from the day after the Wrapped cutoff. Two dividends of 20 inside
   the window, one before it and one after it. Worked by hand:
     - January +10%, February -10%, March to November flat except the two
       dividend days, each worth 20 on a holding of 990: 1010 / 990 - 1 = 2.0202%.
     - The year: 0.99 × (1010 / 990)² - 1 = 1020100 / 990000 - 1 = 3.040404%.
   The fall to 50 on 23 December is after the cutoff, so it is in no figure. */
type Portfolio =
  | { status: "WITHHELD"; reason: string }
  | {
    status: "KNOWN"; time_weighted_return: number; months: { month: string; pct: number }[];
    best_month: { month: string; pct: number } | null; worst_month: { month: string; pct: number } | null;
    dividends: { status: "KNOWN"; count: number; total: { amount: number; currency: string } } | { status: "WITHHELD"; reason: string };
  };
const portfolioOf = (w: Wrapped) => (w as Wrapped & { portfolio?: Portfolio }).portfolio;

async function broker(scope: Scope, priced = true) {
  const account = await scope.store.accounts.create({
    name: "Broker", sourceKey: `broker-${scope.userId}`, institution: "trade_republic", kind: "brokerage", currency: "EUR",
  });
  const shared = (await import("@/lib/scope")).globalScope().shared;
  const tag = scope.userId.slice(0, 8);
  const fund = { id: `TEST-WR-${tag}`, symbol: `WR${tag}.TEST` };
  await shared.securities.upsert({ id: fund.id, isin: null, name: "Wrapped test fund", assetClass: null });
  await shared.securities.resolve(fund.id, {
    symbol: fund.symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2025-06-02",
  });
  await shared.prices.record(fund.symbol, [
    { date: "2025-06-02", close: 100 },
    { date: "2026-01-31", close: 110 },
    { date: "2026-02-28", close: 99 },
    { date: "2026-12-23", close: 50 },
  ], "EUR");
  let n = 0;
  const row = (r: { date: string; amount: number; description: string; securityId?: string; quantity?: number }) =>
    scope.store.transactions.create({ accountId: account.id, currency: "EUR", externalId: `wrb-${n++}`, ...r });
  await row({ date: "2025-06-02", amount: -1000, description: `Buy ${fund.id}`, securityId: fund.id, quantity: 10 });
  for (const date of ["2025-11-14", "2026-04-15", "2026-07-15", "2026-12-28"]) {
    await row({ date, amount: 20, description: "Dividend Wrapped test fund" });
  }
  if (!priced) {
    /* A second instrument nobody ever priced: the portfolio is part-priced from the day it is bought. */
    const unpriced = `TEST-WR-UNPRICED-${tag}`;
    await shared.securities.upsert({ id: unpriced, isin: null, name: "Fund with no prices", assetClass: null });
    await row({ date: "2026-03-02", amount: -500, description: `Buy ${unpriced}`, securityId: unpriced, quantity: 5 });
  }
}

const FACTS_MONTHS = Array.from({ length: 11 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);

function assertYear(p: Portfolio | undefined) {
  assert.ok(p, "the snapshot has no portfolio section");
  assert.equal(p.status, "KNOWN", p.status === "WITHHELD" ? p.reason : "");
  if (p.status !== "KNOWN") return;
  assert.ok(Math.abs(p.time_weighted_return - 3.040404) < 1e-5, String(p.time_weighted_return));
  assert.deepEqual(p.months.map((m) => m.month), FACTS_MONTHS, "every whole month held, December not among them");
  assert.ok(Math.abs(p.months[3]!.pct - (1010 / 990 - 1) * 100) < 1e-9, "April carries a dividend day");
  assert.equal(p.months[2]!.pct, 0, "March did not move");
  assert.equal(p.best_month?.month, "2026-01");
  assert.ok(Math.abs(p.best_month!.pct - 10) < 1e-9, String(p.best_month!.pct));
  assert.equal(p.worst_month?.month, "2026-02");
  assert.ok(Math.abs(p.worst_month!.pct - -10) < 1e-9, String(p.worst_month!.pct));
  assert.deepEqual(p.dividends, { status: "KNOWN", count: 2, total: { amount: 40, currency: "EUR" } },
    "the November 2025 and 28 December payments are outside the window");
}

test("THE PORTFOLIO: THE YEAR'S TIME-WEIGHTED RETURN, THE BEST AND WORST MONTH, THE DIVIDENDS IN THE WINDOW", async () => {
  const o = await owner();
  await broker(o.scope);
  assertYear(portfolioOf(await wrap(o.headers)));
});

test("A WRAP MADE AFTER THE CUTOFF MEASURES TO THE CUTOFF, NOT TO TODAY", async () => {
  const o = await owner();
  await broker(o.scope);
  TODAY = "2027-01-03";
  try {
    assertYear(portfolioOf(await wrap(o.headers)));
  } finally {
    TODAY = "2026-12-23";
  }
});

test("A PART-PRICED PORTFOLIO LEAVES THE CARD OUT, AND THE SNAPSHOT SAYS WHY", async () => {
  const o = await owner();
  await broker(o.scope, false);
  const p = portfolioOf(await wrap(o.headers));
  assert.equal(p?.status, "WITHHELD");
  assert.match((p as { reason: string }).reason, /no price/);
});

test("NO INVESTMENTS: THE PORTFOLIO IS WITHHELD WITH A REASON, NOT ESTIMATED", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const p = portfolioOf(await wrap(o.headers));
  assert.equal(p?.status, "WITHHELD");
  assert.match((p as { reason: string }).reason, /no investments/);
});
/* --- end #156 --- */
