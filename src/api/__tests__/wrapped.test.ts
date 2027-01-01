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
const { INVESTED_MORE_THAN_INCOME } = await import("@/lib/selectors");
/* A year has its own "no income" reason: Cashflow's says "in this month" (review fix). */
const { NO_INCOME_IN_YEAR } = await import("@/lib/wrapped/facts");

type Scope = ReturnType<typeof scopeFor>;
type Fig = { status: "KNOWN" | "WITHHELD"; value?: number; reason?: string };
type Wrapped = {
  year: number; facts_version: number; design_version: string; currency: string;
  window: { from: string; through: string; whole_months: string[]; partial_month: string | null };
  intro: { transactions: number; sources: number; partial_month_left_out?: { month: string; covered_by: string[] } };
  money: {
    money_in: { amount: number; currency: string }; spent: { amount: number; currency: string };
    savings_rate: Fig; last_year_savings_rate: Fig; months_spent_over_income: string[]; months_with_data?: string[];
  };
  sync_failures: string[];
  /* --- #157 --- */
  travel?: {
    home: string | null;
    countries: { count: number; at_least: boolean };
    currencies: { codes: string[]; at_least: boolean };
    days: Array<{ country: string; days: number }>;
    no_country: string[];
    no_original_amount: string[];
  };
  /* --- end #157 --- */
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
  /* Only January and February have rows: nine empty whole months are a gap in the data,
     and an image counting against `whole_months` would have shared "10 of 11". */
  assert.deepEqual(w.money.months_with_data, ["2026-01", "2026-02"]);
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

test("THE RATE IS WITHHELD FOR CASHFLOW'S REASONS, SAID OF A YEAR: NO INCOME, AND INVESTING MORE THAN CAME IN", async () => {
  const none = await owner();
  const a = await household(none.scope);
  await a.tx("2026-04-04", -50, a.c.food);
  const w1 = await wrap(none.headers);
  assert.deepEqual(w1.money.savings_rate, { status: "WITHHELD", reason: NO_INCOME_IN_YEAR });
  assert.doesNotMatch(NO_INCOME_IN_YEAR, /month/, "the window is a year, not a month");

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

/* --- #154 --- */
/* THE CATEGORIES AND MONTHS CARDS. Every figure below is worked by hand from the rows
   each test seeds; a share is a Category's spending over the year's spending (fixed
   plus variable), and a Subcategory counts toward its parent. */
type Change =
  | { status: "KNOWN"; category: string; rise: number }
  | { status: "NONE_ROSE" }
  | { status: "WITHHELD"; reason: string };
type Cards = {
  categories?: {
    top: { category: string; amount: { amount: number; currency: string }; share: number }[];
    uncategorised: { amount: number; currency: string };
    biggest_change: Change;
  };
  months?: {
    spend: { month: string; amount: { amount: number; currency: string }; partial: boolean }[];
    ranked: { status: "KNOWN"; biggest: string; quietest: string } | { status: "WITHHELD"; reason: string };
  };
};

/** Six top-level spend Categories, one Subcategory, and a row with no Category at all. */
async function spending(scope: Scope, h: Awaited<ReturnType<typeof household>>) {
  const cat = async (name: string, bucket: "fixed" | "variable", parentId: string | null = null) =>
    (await scope.store.categories.create({ name, slug: name.toLowerCase(), bucket, parentId })).id;
  const c = {
    rent: await cat("Rent", "fixed"), travel: await cat("Travel", "variable"), fun: await cat("Fun", "variable"),
    clothes: await cat("Clothes", "variable"), health: await cat("Health", "variable"),
    groceries: await cat("Groceries", "variable", h.c.food),
  };
  let n = 0;
  const loose = (date: string, amount: number) => scope.store.transactions.create({
    accountId: h.account.id, date, amount, currency: "EUR", description: `loose ${n}`, externalId: `wr-loose-${n++}`, categoryId: null,
  });
  return { c, loose };
}

test("THE TOP FIVE CATEGORIES: TOP-LEVEL, SPEND BUCKETS ONLY, SUBCATEGORIES ROLLED UP, SHARES OF WHAT WAS SPENT", async () => {
  const o = await owner();
  const h = await household(o.scope);
  const s = await spending(o.scope, h);
  await h.tx("2026-01-02", 3000, h.c.salary);
  await h.tx("2026-01-03", -1000, s.c.rent);
  await h.tx("2026-01-04", -300, s.c.groceries);
  await h.tx("2026-02-04", -100, h.c.food);
  await h.tx("2026-03-04", -500, s.c.travel);
  await h.tx("2026-03-05", -200, s.c.fun);
  await h.tx("2026-04-05", -150, s.c.clothes);
  await h.tx("2026-04-06", -50, s.c.health);
  await h.tx("2026-04-07", -600, h.c.invest);
  await s.loose("2026-05-01", -100);
  /* The partial month counts; the day after the Wrapped cutoff does not. */
  await h.tx("2026-12-10", -100, s.c.fun);
  await h.tx("2026-12-23", -5000, s.c.health);

  const w = await wrap(o.headers) as Wrapped & Cards;
  const eur = (amount: number) => ({ amount, currency: "EUR" });
  assert.deepEqual(w.money.spent, eur(2500), "1000 + 400 + 500 + 300 + 150 + 50 + 100 uncategorised; investing is not spending");
  assert.deepEqual(w.categories!.top, [
    { category: "Rent", amount: eur(1000), share: 40 },
    { category: "Travel", amount: eur(500), share: 20 },
    { category: "Food", amount: eur(400), share: 16 },
    { category: "Fun", amount: eur(300), share: 12 },
    { category: "Clothes", amount: eur(150), share: 6 },
  ]);
  assert.deepEqual(w.categories!.uncategorised, eur(100), "in the total, never ranked as a Category");
});
test("THE BIGGEST CHANGE: THE TOP-FIVE CATEGORY THAT ROSE MOST AGAINST LAST YEAR'S SAME WINDOW", async () => {
  const o = await owner();
  const h = await household(o.scope);
  const s = await spending(o.scope, h);
  /* ING has a row before 1 January 2025, so the two years are like for like. */
  await h.tx("2024-12-15", -10, s.c.health);
  /* 2025's window: Rent 1000, Travel 250, Food 400, Fun 100 (on 20 December, inside
     last year's window); Fun's 23 December row is outside it. No Clothes. */
  await h.tx("2025-01-03", -1000, s.c.rent);
  await h.tx("2025-02-03", -250, s.c.travel);
  await h.tx("2025-03-03", -400, s.c.groceries);
  await h.tx("2025-12-20", -100, s.c.fun);
  await h.tx("2025-12-23", -1000, s.c.fun);
  /* 2026: Rent 1000 (+0%), Travel 500 (+100%), Food 400 (+0%), Fun 300 (+200%),
     Clothes 150 (no 2025 spending, so no percentage to rank). */
  await h.tx("2026-01-03", -1000, s.c.rent);
  await h.tx("2026-02-03", -500, s.c.travel);
  await h.tx("2026-03-03", -400, h.c.food);
  await h.tx("2026-04-03", -300, s.c.fun);
  await h.tx("2026-05-03", -150, s.c.clothes);

  const w = await wrap(o.headers) as Wrapped & Cards;
  assert.deepEqual(w.categories!.top.map((c) => c.category), ["Rent", "Travel", "Food", "Fun", "Clothes"]);
  assert.deepEqual(w.categories!.biggest_change, { status: "KNOWN", category: "Fun", rise: 200 });
});

test("THE BIGGEST CHANGE IS LEFT OUT, WITH ITS REASON, WHEN THE YEARS ARE NOT LIKE FOR LIKE; NONE_ROSE WHEN NOTHING ROSE", async () => {
  const late = await owner();
  const a = await household(late.scope);
  const sa = await spending(late.scope, a);
  await a.tx("2025-06-03", -1000, sa.c.rent);
  await a.tx("2026-01-03", -2000, sa.c.rent);
  const w1 = await wrap(late.headers) as Wrapped & Cards;
  assert.equal(w1.categories!.biggest_change.status, "WITHHELD");
  assert.match((w1.categories!.biggest_change as { reason: string }).reason, /ING.*like for like/);

  const fell = await owner();
  const b = await household(fell.scope);
  const sb = await spending(fell.scope, b);
  await b.tx("2024-12-15", -10, sb.c.health);
  await b.tx("2025-01-03", -1000, sb.c.rent);
  await b.tx("2026-01-03", -800, sb.c.rent);
  const w2 = await wrap(fell.headers) as Wrapped & Cards;
  assert.deepEqual(w2.categories!.biggest_change, { status: "NONE_ROSE" });
});
test("THE MONTHS: EACH MONTH'S SPENDING, DECEMBER DRAWN AS PARTIAL AND NEVER RANKED, EVEN WHEN IT IS THE SMALLEST", async () => {
  const o = await owner();
  const h = await household(o.scope);
  const s = await spending(o.scope, h);
  /* January 1000 + 200 invested (not spending); February 400; March 100; no row at all
     in April..November; December 50 by the 22nd, the smallest month, and 900 after it. */
  await h.tx("2026-01-03", -1000, s.c.rent);
  await h.tx("2026-01-04", -200, h.c.invest);
  await h.tx("2026-02-03", -400, s.c.fun);
  await h.tx("2026-03-02", -100, s.c.fun);
  await h.tx("2026-12-03", -50, s.c.fun);
  await h.tx("2026-12-24", -900, s.c.fun);

  const w = await wrap(o.headers) as Wrapped & Cards;
  const eur = (amount: number) => ({ amount, currency: "EUR" });
  assert.deepEqual(w.months!.spend, [
    { month: "2026-01", amount: eur(1000), partial: false },
    { month: "2026-02", amount: eur(400), partial: false },
    { month: "2026-03", amount: eur(100), partial: false },
    { month: "2026-12", amount: eur(50), partial: true },
  ], "a month with no rows at all is a gap in the data, not a month of no spending, so it is not listed");
  assert.deepEqual(w.months!.ranked, { status: "KNOWN", biggest: "2026-01", quietest: "2026-03" });
});

test("THE MONTHS: FEWER THAN TWO WHOLE MONTHS NAMES NO BIGGEST OR QUIETEST, AND SAYS WHY", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-06-03", -100, h.c.food);
  await h.tx("2026-12-03", -5, h.c.food);
  const w = await wrap(o.headers) as Wrapped & Cards;
  assert.equal(w.months!.spend.length, 2);
  assert.equal(w.months!.ranked.status, "WITHHELD");
  assert.match((w.months!.ranked as { reason: string }).reason, /fewer than two whole months/);
});
test("A MONTH ENTERED BY HAND COUNTS ITS OWN LINES, NOT THE ROWS IT COVERS, IN THE CATEGORIES AND THE MONTHS", async () => {
  const o = await owner();
  const h = await household(o.scope);
  const s = await spending(o.scope, h);
  await h.tx("2026-02-03", -300, s.c.travel);
  /* March is typed off statements covering ING and Amex: its Rent line is 1200, and ING's own
     March row of 1000 is inside it already. "Gym" matches no Category and still ranks. */
  await h.tx("2026-03-03", -1000, s.c.rent);
  await o.scope.store.periods.create(
    { key: "2026-03", label: "March 2026", netIncome: 0, source: "manual", isDerived: false, coversSources: "ing,amex" },
    [{ category: "Rent", bucket: "fixed", amount: 1200 }, { category: "Gym", bucket: "variable", amount: 40 }],
  );
  const w = await wrap(o.headers) as Wrapped & Cards;
  assert.deepEqual(w.categories!.top.map((c) => [c.category, c.amount.amount]), [["Rent", 1200], ["Travel", 300], ["Gym", 40]]);
  assert.deepEqual(w.months!.spend.map((m) => [m.month, m.amount.amount]), [["2026-02", 300], ["2026-03", 1240]]);
});
/* --- end #154 --- */
/* --- #157 --- */
/* THE TRAVEL CARD'S FACTS. A country counts only where a Source recorded it, and
   whether a Source CAN record one is what its adapter declares (bunq's API does,
   for payments made at a place), never whether its rows happen to carry one. */

/** A second account at `institution`, its rows arriving by `route`, with the payments given. */
async function travelSource(scope: Scope, institution: string, route: "api" | "statement" | "aggregator" | null = null) {
  const account = await scope.store.accounts.create({
    name: institution, sourceKey: `${institution}-${randomUUID()}`, institution, kind: "checking", currency: "EUR",
  });
  let n = 0;
  return (date: string, amount: number, extra: {
    country?: string; originalAmount?: number; originalCurrency?: string; isInternal?: boolean; isManual?: boolean;
  } = {}) => scope.store.transactions.create({
    accountId: account.id, date, amount, currency: "EUR", description: `${institution} ${n}`,
    externalId: `${institution}-${n++}`, route: extra.isManual ? null : route, ...extra,
  });
}

test("TRAVEL: COUNTRIES AND DAYS FROM THE SOURCE THAT RECORDS THEM, AND 'AT LEAST' NAMING THE ONE THAT CANNOT", async () => {
  const o = await owner();
  await o.scope.store.meta.save({ residence: "DE" });
  const bunq = await travelSource(o.scope, "bunq", "api");
  const ing = await travelSource(o.scope, "ing", "statement");
  /* Spain on two dates (two payments on the 3rd count once), Portugal on one, home on one. */
  await bunq("2026-07-03", -12, { country: "ES" });
  await bunq("2026-07-03", -40, { country: "ES" });
  await bunq("2026-07-04", -9, { country: "ES" });
  await bunq("2026-07-10", -20, { country: "PT" });
  await bunq("2026-03-01", -5, { country: "DE" });
  /* A refund is not a payment, and a row outside the window is not the year's. */
  await bunq("2026-07-11", 20, { country: "FR" });
  await bunq("2026-12-23", -20, { country: "IT" });
  /* A transfer bunq sent with no place: the Source can record a country, this row has none. */
  await bunq("2026-05-01", -100);
  await ing("2026-06-01", -30);

  const w = await wrap(o.headers);
  assert.ok(w.travel, "bunq can record a country, so the year has a travel card");
  assert.equal(w.travel.home, "DE");
  assert.deepEqual(w.travel.countries, { count: 3, at_least: true });
  assert.deepEqual(w.travel.days, [
    { country: "ES", days: 2 }, { country: "DE", days: 1 }, { country: "PT", days: 1 },
  ]);
  assert.deepEqual(w.travel.no_country, ["ING (DE)"], "ING's statement cannot record a country");
});
test("TRAVEL: A SOURCE THAT ONLY RECEIVED MONEY IS NOT A GAP, SO A HOME YEAR FROM A BUNQ ALREADY RECORDING IS EXACT", async () => {
  const o = await owner();
  await o.scope.store.meta.save({ residence: "DE" });
  const bunq = await travelSource(o.scope, "bunq", "api");
  const ing = await travelSource(o.scope, "ing", "statement");
  /* bunq recorded a country before the year opened, so a 2026 payment without one is a transfer, not a gap. */
  await bunq("2025-11-20", -5, { country: "DE" });
  await bunq("2026-01-05", -50);
  await bunq("2026-02-01", -5, { country: "DE" });
  await bunq("2026-02-02", -5, { country: "DE" });
  /* ING only paid the salary in: no payment there could have been abroad. */
  await ing("2026-02-01", 3000);
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: false });
  assert.deepEqual(w.travel?.days, [{ country: "DE", days: 2 }]);
  assert.deepEqual(w.travel?.no_country, []);
});

test("TRAVEL: A BUNQ-ONLY YEAR WHOSE FIRST COUNTRY IS MID-YEAR IS 'AT LEAST': ITS EARLIER PAYMENTS PREDATE THE RECORDING", async () => {
  const o = await owner();
  await o.scope.store.meta.save({ residence: "DE" });
  const bunq = await travelSource(o.scope, "bunq", "api");
  /* Rows imported before bunq's country was read (#150) carry none, wherever they were paid. */
  await bunq("2026-02-10", -40);
  await bunq("2026-06-01", -5, { country: "DE" });
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
  assert.deepEqual(w.travel?.no_country, ["bunq"]);
});

test("TRAVEL: CURRENCIES FOLLOW THE SAME RULE: A SOURCE THAT STARTED RECORDING ORIGINAL AMOUNTS MID-YEAR IS A FLOOR", async () => {
  const o = await owner();
  const bunq = await travelSource(o.scope, "bunq", "api");
  const tr = await travelSource(o.scope, "traderepublic", "statement");
  await bunq("2025-12-01", -1, { country: "DE" });
  await bunq("2026-08-01", -30, { country: "GB", originalAmount: -26, originalCurrency: "GBP" });
  /* Trade Republic: a payment in March with nothing recorded, then its first original amount in September. */
  await tr("2026-03-01", -23);
  await tr("2026-09-01", -52, { originalAmount: -50, originalCurrency: "CHF" });
  const w = await wrap(o.headers);
  assert.equal(w.travel?.currencies.at_least, true);
  assert.ok(w.travel?.no_original_amount.includes("Trade Republic"), String(w.travel?.no_original_amount));
});

test("TRAVEL: NO CARD WHEN NO PAYMENT HAS A RECORDED COUNTRY, AND BUNQ THROUGH AN AGGREGATOR CANNOT RECORD ONE", async () => {
  const none = await owner();
  const ing = await travelSource(none.scope, "ing", "statement");
  await ing("2026-06-01", -30);
  assert.equal((await wrap(none.headers)).travel, undefined, "ING alone cannot record a country");

  const placeless = await owner();
  const bunq = await travelSource(placeless.scope, "bunq", "api");
  await bunq("2026-06-01", -30);
  assert.equal((await wrap(placeless.headers)).travel, undefined, "bunq could have, and recorded nothing: no home year on no evidence");

  const mixed = await owner();
  const api = await travelSource(mixed.scope, "bunq", "api");
  const via = await travelSource(mixed.scope, "bunq", "aggregator");
  await api("2026-06-01", -30, { country: "NL" });
  await via("2026-06-02", -30);
  const w = await wrap(mixed.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
  assert.deepEqual(w.travel?.no_country, ["bunq"], "the Aggregator's Route records no country");
});
test("TRAVEL: CURRENCIES ARE WHAT PAYMENTS WERE MADE IN PLUS THE REPORTING CURRENCY, AND AN OWN CONVERSION IS NOT ONE", async () => {
  const o = await owner();
  const bunq = await travelSource(o.scope, "bunq", "api");
  const tr = await travelSource(o.scope, "traderepublic", "statement");
  await bunq("2026-08-01", -30, { country: "GB" });
  /* Trade Republic records what a foreign payment charged: two in GBP, one in CHF. */
  await tr("2026-08-01", -23, { originalAmount: -20, originalCurrency: "GBP" });
  await tr("2026-08-02", -11, { originalAmount: -10, originalCurrency: "GBP" });
  await tr("2026-09-01", -52, { originalAmount: -50, originalCurrency: "CHF" });
  /* Moving money into your own USD balance is internal: not a payment in dollars. */
  await tr("2026-09-02", -100, { originalAmount: -108, originalCurrency: "USD", isInternal: true });
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.currencies, { codes: ["CHF", "EUR", "GBP"], at_least: true });
  assert.deepEqual(w.travel?.no_original_amount, ["bunq"], "bunq states no original amount");
  assert.deepEqual(w.travel?.no_country, ["Trade Republic"]);
});

test("TRAVEL: A PAYMENT TYPED IN BY HAND RECORDS NEITHER A COUNTRY NOR A CURRENCY, AND IS NAMED AS SUCH", async () => {
  const o = await owner();
  const bunq = await travelSource(o.scope, "bunq", "api");
  await bunq("2026-08-01", -30, { country: "GB" });
  await bunq("2026-08-03", -12, { isManual: true });
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
  assert.deepEqual(w.travel?.no_country, ["transactions you added by hand"]);
  assert.deepEqual(w.travel?.no_original_amount, ["bunq", "transactions you added by hand"]);
});
/* --- end #157 --- */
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

/* --- #158 --- */
/* THE MONEY PERSONALITY (#158, proposal § 8): three axes, each against a published
   yardstick, giving one of eight animals, or the Egg naming what could not be measured.
   Every expected figure below is worked by hand from the rows each test seeds. */
type Personality = {
  savings_rate: Fig; spend_change: Fig; invested_share: Fig;
  animal: string | null; traits: string[]; missing: string[];
};
type WithPersonality = Wrapped & {
  personality?: Personality;
  benchmarks: { household_saving_rate?: Record<string, unknown> };
};

/** Four whole months, January to April: `income` and `invest` each month, and `spend[i]` on food in month i. */
async function fourMonths(scope: Scope, income: number, invest: number, spend: number[]) {
  const h = await household(scope);
  for (const [i, s] of spend.entries()) {
    const m = `2026-0${i + 1}`;
    if (income) await h.tx(`${m}-02`, income, h.c.salary);
    if (invest) await h.tx(`${m}-05`, -invest, h.c.invest);
    if (s) await h.tx(`${m}-15`, -s, h.c.food);
  }
  return h;
}

const near = (f: Fig, value: number, what: string) => {
  assert.equal(f.status, "KNOWN", `${what}: ${f.reason}`);
  assert.ok(Math.abs(f.value! - value) < 1e-6, `${what}: ${f.value} is not ${value}`);
};

test("A KEEPER, STEADY, GROWER YEAR IS THE BEAVER, WITH EACH MEASURE STORED", async () => {
  const o = await owner();
  /* 12,000 in, 6,000 invested: a rate of 50%. Spend 1,000/1,100/1,000/1,100 moves
     10%, 9.09%, 10%: a median of 10%. Kept 12,000 − 4,200 = 7,800, of which 6,000
     invested: 76.92%. */
  await fourMonths(o.scope, 3000, 1500, [1000, 1100, 1000, 1100]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  near(p.savings_rate, 50, "savings rate");
  near(p.spend_change, 10, "spend change");
  near(p.invested_share, 6000 / 7800 * 100, "invested share");
  assert.equal(p.animal, "BEAVER");
  assert.deepEqual(p.traits, ["KEEPER", "STEADY", "GROWER"]);
  assert.deepEqual(p.missing, []);
});

test("A FLOW, STEADY, HOLDER YEAR IS THE OTTER", async () => {
  const o = await owner();
  /* 12,000 in, 1,200 invested: 10%. The same steady spend. 1,200 of 7,800 kept: 15.38%. */
  await fourMonths(o.scope, 3000, 300, [1000, 1100, 1000, 1100]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  near(p.savings_rate, 10, "savings rate");
  near(p.invested_share, 1200 / 7800 * 100, "invested share");
  assert.equal(p.animal, "OTTER");
  assert.deepEqual(p.traits, ["FLOW", "STEADY", "HOLDER"]);
});

test("A YEAR ON AN UNDRAWN ANIMAL IS STORED AS THAT ANIMAL: KEEPER, SEASONAL, HOLDER IS THE CAMEL", async () => {
  const o = await owner();
  /* 12,000 in, 2,400 invested: 20%, exactly the line, so Keeper. Spend 1,000/2,000/1,000/2,000
     moves 100%, 50%, 100%: a median of 100%, Seasonal. Kept 6,000, 2,400 invested: 40%, Holder. */
  await fourMonths(o.scope, 3000, 600, [1000, 2000, 1000, 2000]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  near(p.spend_change, 100, "spend change");
  near(p.invested_share, 40, "invested share");
  assert.equal(p.animal, "CAMEL");
  assert.deepEqual(p.traits, ["KEEPER", "SEASONAL", "HOLDER"]);
});

test("THE EGG: THE SAVINGS RATE WITHHELD, WITH ITS REASON, AND THE MEASURE NAMED", async () => {
  const o = await owner();
  /* No income at all: no savings rate, and nothing kept to invest. */
  await fourMonths(o.scope, 0, 0, [1000, 1100, 1000, 1100]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  assert.deepEqual(p.savings_rate, { status: "WITHHELD", reason: NO_INCOME_IN_YEAR });
  assert.equal(p.animal, null);
  assert.deepEqual(p.traits, []);
  assert.deepEqual(p.missing, ["SAVINGS_RATE", "INVESTED_SHARE"]);
});

test("THE EGG: FEWER THAN THREE MONTH-TO-MONTH CHANGES IN SPENDING", async () => {
  const o = await owner();
  await fourMonths(o.scope, 3000, 1500, [1000, 1100, 1000]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  assert.equal(p.spend_change.status, "WITHHELD");
  assert.match(p.spend_change.reason!, /fewer than three whole months can be compared/);
  assert.equal(p.animal, null);
  assert.deepEqual(p.missing, ["SPEND_CHANGE"]);
});

test("THE EGG: NOTHING KEPT, SO THERE IS NO SHARE OF IT TO INVEST", async () => {
  const o = await owner();
  /* 12,000 in, 12,200 spent: nothing left, and nothing invested (a rate of 0%, which is known). */
  await fourMonths(o.scope, 3000, 0, [3000, 3100, 3000, 3100]);
  const p = (await wrap(o.headers) as WithPersonality).personality!;
  near(p.savings_rate, 0, "savings rate");
  assert.equal(p.invested_share.status, "WITHHELD");
  assert.match(p.invested_share.reason!, /nothing was left/);
  assert.deepEqual(p.missing, ["INVESTED_SHARE"]);
});

/* THE POPULATION LINE AFTER THE TAX PACK (#177). A new wrap computes no benchmark, whatever the
   residence: the pack that supplied it left core. A year wrapped before that keeps what it froze,
   which is a row as the old Wrap wrote it, read back unchanged. */
test("THE POPULATION LINE: A NEW WRAP STORES NONE, EVEN FOR A RESIDENCE THAT ONCE HAD ONE; A FROZEN YEAR READS BACK WHAT IT STORED", async () => {
  const de = await owner();
  await de.scope.store.meta.save({ residence: "DE" });
  await fourMonths(de.scope, 3000, 1500, [1000, 1100, 1000, 1100]);
  const w = await wrap(de.headers) as WithPersonality;
  assert.deepEqual(w.benchmarks, {}, "no pack, no figure");

  /* A year wrapped before #177: the same facts, frozen with Germany's figure beside them, as
     another reader's row. Same year, because only an open year is served at all. */
  const fresh = (await de.scope.store.wrapped.snapshot(2026))!;
  const frozen = {
    householdSavingRate: {
      country: "DE", countryName: "Germany", value: 10.1, period: "2025", source: "Destatis",
      url: "https://www.destatis.de/example", published: "2026-08-25", measures: "saving over disposable income",
    },
  };
  const before = await owner();
  assert.equal(await before.scope.store.wrapped.insert({ ...fresh, benchmarks: frozen }), true);
  const r = await callApi("GET", "/api/wrapped/2026", { headers: before.headers });
  assert.equal(r.status, 200);
  const b = (r.body as WithPersonality).benchmarks.household_saving_rate!;
  assert.equal(b.country, "DE");
  assert.equal(b.value, 10.1);
  assert.equal(b.source, "Destatis");
});
/* --- end #158 --- */

/* --- #155 --- */
/* THE MERCHANT AND SUBSCRIPTIONS CARDS' FACTS. A merchant is grouped by the
   subscriptions normaliser's `merchantKey` and named by its `displayName`; a visit
   is a distinct day paid, not a transaction. Figures worked by hand from the rows. */
type MerchantWire = {
  most_visited: { name: string; days: number };
  most_spent: { status: "KNOWN"; name: string; amount: { amount: number; currency: string } } | { status: "WITHHELD"; reason: string };
  unconverted: number;
};
type SubscriptionsWire = {
  count: number;
  cost_per_year: { status: "KNOWN"; value: { amount: number; currency: string } } | { status: "WITHHELD"; reason: string };
  unpriced: number;
  newest: { name: string; since: string };
};
const merchantOf = (w: Wrapped) => (w as Wrapped & { merchant?: MerchantWire }).merchant;
const subscriptionsOf = (w: Wrapped) => (w as Wrapped & { subscriptions?: SubscriptionsWire }).subscriptions;

/** A payment at a merchant: the description is what the bank printed. */
async function pay(scope: Scope, accountId: string, categoryId: string, date: string, amount: number, description: string) {
  await scope.store.transactions.create({
    accountId, date, amount, currency: "EUR", description, externalId: `wr-m-${randomUUID()}`, categoryId,
  });
}

test("THE MOST-VISITED PLACE COUNTS DISTINCT DAYS PAID, AND THE PLACE WITH THE MOST SPEND IS ITS OWN FIGURE", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  /* Four payments at the café, three of them on one day: two days. */
  for (const amount of [-4, -5, -6]) await pay(o.scope, h.account.id, h.c.food, "2026-03-07", amount, "CAFE KANTE");
  await pay(o.scope, h.account.id, h.c.food, "2026-03-09", -200, "CAFE KANTE");
  /* Three payments at the bakery on three days: three days, less money. */
  for (const date of ["2026-04-01", "2026-04-02", "2026-04-03"]) await pay(o.scope, h.account.id, h.c.food, date, -3, "BAECKEREI KRAUS");
  /* Outside the window: the day after the cutoff. */
  for (const date of ["2026-12-23", "2026-12-24"]) await pay(o.scope, h.account.id, h.c.food, date, -1, "CAFE KANTE");

  const m = merchantOf(await wrap(o.headers));
  assert.ok(m, "a year with spending has a merchant card");
  assert.deepEqual(m.most_visited, { name: "Baeckerei Kraus", days: 3 }, "three days beat four payments on two");
  assert.deepEqual(m.most_spent, { status: "KNOWN", name: "Cafe Kante", amount: { amount: 215, currency: "EUR" } });
  assert.equal(m.unconverted, 0);
});

test("TWO DESCRIPTIONS OF ONE MERCHANT ARE ONE PLACE, NAMED BY THE FORM THE BANK SENDS MOST", async () => {
  const o = await owner();
  const h = await household(o.scope);
  /* The legal form is stripped by the merchant key, so these are one place. */
  await pay(o.scope, h.account.id, h.c.food, "2026-05-01", -10, "REWE Markt GmbH");
  await pay(o.scope, h.account.id, h.c.food, "2026-05-02", -10, "REWE MARKT");
  await pay(o.scope, h.account.id, h.c.food, "2026-05-03", -10, "REWE MARKT");
  await pay(o.scope, h.account.id, h.c.food, "2026-05-04", -25, "KIOSK AM ECK");
  await pay(o.scope, h.account.id, h.c.food, "2026-05-05", -25, "KIOSK AM ECK");

  const m = merchantOf(await wrap(o.headers))!;
  assert.deepEqual(m.most_visited, { name: "Rewe Markt", days: 3 });
  assert.deepEqual(m.most_spent, { status: "KNOWN", name: "Kiosk Am Eck", amount: { amount: 50, currency: "EUR" } });
});

test("MONEY IN, MONEY INVESTED AND MONEY MOVED BETWEEN OWN ACCOUNTS ARE NOT A MERCHANT; NO SPENDING, NO CARD", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-02-01", 3000, h.c.salary);
  await h.tx("2026-02-02", -500, h.c.invest);
  await o.scope.store.transactions.create({
    accountId: h.account.id, date: "2026-02-03", amount: -700, currency: "EUR", description: "To savings",
    externalId: `wr-m-${randomUUID()}`, isInternal: true,
  });
  const w = await wrap(o.headers);
  assert.equal(merchantOf(w), undefined, "the merchant card is left out when nothing was spent");
});

test("SUBSCRIPTIONS: THOSE ACTIVE AT ANY POINT IN THE WINDOW, WHAT THEY COST A YEAR, AND THE NEWEST", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  const sub = (s: Parameters<Scope["store"]["subscriptions"]["create"]>[0]) => o.scope.store.subscriptions.create(s);
  /* Counted: 12 a month since 2025 (144 a year), 60 a year since March, and one that
     ended in May (5 a month, 60 a year): the cost a year is what each costs a year. */
  await sub({ name: "Streaming", amount: 12, currency: "EUR", cycle: "monthly", startedOn: "2025-06-01", status: "active" });
  await sub({ name: "Cloud storage", amount: 60, currency: "EUR", cycle: "yearly", startedOn: "2026-03-03", status: "active" });
  await sub({ name: "Gym", amount: 5, currency: "EUR", cycle: "monthly", startedOn: "2024-01-01", endedOn: "2026-05-31", status: "ended" });
  /* Not counted: ended before the window, ignored, and started after the cutoff. */
  await sub({ name: "Old magazine", amount: 8, currency: "EUR", cycle: "monthly", startedOn: "2023-01-01", endedOn: "2025-11-30", status: "ended" });
  await sub({ name: "Not a subscription", amount: 99, currency: "EUR", cycle: "monthly", startedOn: "2026-02-01", status: "ignored" });
  await sub({ name: "Next year's", amount: 7, currency: "EUR", cycle: "monthly", startedOn: "2026-12-23", status: "active" });

  const s = subscriptionsOf(await wrap(o.headers));
  assert.ok(s, "a year with tracked subscriptions has the card");
  assert.equal(s.count, 3);
  /* A year's cost is each subscription's price spread over its cycle: worked out, as `GET /subscriptions` says of `per_year`. */
  assert.deepEqual(s.cost_per_year, {
    status: "KNOWN", value: { amount: 264, currency: "EUR" }, provenance: "DERIVED", derived_from: ["amount", "cycle"],
  });
  assert.equal(s.unpriced, 0);
  assert.deepEqual(s.newest, { name: "Cloud storage", since: "2026-03-03" });
});

test("SUBSCRIPTIONS: ONE WITH NO PRICE IS COUNTED AND NAMED AS UNPRICED, NOT PRICED AT ZERO; NONE TRACKED, NO CARD", async () => {
  const none = await owner();
  const a = await household(none.scope);
  await a.tx("2026-01-02", 3000, a.c.salary);
  assert.equal(subscriptionsOf(await wrap(none.headers)), undefined);

  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  await o.scope.store.subscriptions.create({ name: "Streaming", amount: 10, currency: "EUR", cycle: "monthly", startedOn: "2025-01-01", status: "active" });
  await o.scope.store.subscriptions.create({ name: "Phone", amount: null, currency: "EUR", cycle: "monthly", startedOn: "2025-01-01", status: "active" });
  const s = subscriptionsOf(await wrap(o.headers))!;
  assert.equal(s.count, 2);
  assert.equal(s.unpriced, 1);
  assert.deepEqual(s.cost_per_year, { status: "KNOWN", value: { amount: 120, currency: "EUR" }, provenance: "DERIVED", derived_from: ["amount", "cycle"] });
});

test("MERCHANT AND SUBSCRIPTION NAMES ARE THE READER'S DATA: THEY SIT ONLY AT THE PATHS NAMED AS NEVER SHARED", async () => {
  const { READER_NAMED } = await import("@/lib/wrapped/facts");
  const { getWrapped } = await import("@/services/wrapped");
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  await pay(o.scope, h.account.id, h.c.food, "2026-06-01", -9, "UNIQUE PLACE ONE");
  await pay(o.scope, h.account.id, h.c.food, "2026-06-02", -9, "UNIQUE PLACE ONE");
  await pay(o.scope, h.account.id, h.c.food, "2026-06-03", -90, "UNIQUE PLACE TWO");
  await o.scope.store.subscriptions.create({ name: "Unique subscription", amount: 3, currency: "EUR", cycle: "monthly", startedOn: "2026-01-01", status: "active" });
  /* --- #160 --- */
  /* A Category the reader named, spent in both years (and the account open before
     last year began) so it is ranked AND is the year's biggest rise. */
  const unique = (await o.scope.store.categories.create({ name: "Unique category", slug: "unique-category", bucket: "variable" })).id;
  await h.tx("2024-12-30", 3000, h.c.salary);
  await h.tx("2025-01-02", 3000, h.c.salary);
  await pay(o.scope, h.account.id, unique, "2025-06-01", -10, "UNIQUE PLACE TWO");
  await pay(o.scope, h.account.id, unique, "2026-06-01", -500, "UNIQUE PLACE TWO");
  /* --- end #160 --- */
  await wrap(o.headers);
  const snapshot = await getWrapped(sessionContext(o.scope), { year: 2026 });

  /* Every string in the facts that holds one of those names, by its path. */
  const found: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string" && /unique/i.test(v)) found.push(path);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(snapshot.facts, "");
  /* #160: a list index is `*` on READER_NAMED. */
  assert.deepEqual([...new Set(found.map((p) => p.replace(/\.\d+\./g, ".*.")))].sort(), [...READER_NAMED].sort(),
    "a name reached a path the share allow-list (#160) does not know to keep out");
});
/* --- end #155 --- */

/* --- review fixes --- */
/* ---------------------------------------------------------------------------
   THE REVIEW PASS over feat/wrapped. Each test names what was wrong; the expected
   figures are worked by hand from the rows it seeds.
--------------------------------------------------------------------------- */
type Reviewed = WithPersonality & { intro: Wrapped["intro"] & { unconverted: number } };

/** A row in a currency the test store has no rate for on any day: other suites seed rates for real codes into the same store. */
const NO_RATE = "QZR";

async function foreign(scope: Scope, h: Awaited<ReturnType<typeof household>>, date: string, amount: number, categoryId: string) {
  return scope.store.transactions.create({
    accountId: h.account.id, date, amount, currency: NO_RATE, description: `foreign ${date}`,
    externalId: `wr-x-${randomUUID()}`, categoryId,
  });
}

test("A LINE WITH NO RATE ON ITS DAY IS COUNTED AND NAMED, AND A SPENDING-ONLY GAP LEAVES THE RATE STANDING", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-01-02", 3000, h.c.salary);
  await h.tx("2026-01-05", -300, h.c.invest);
  await h.tx("2026-01-15", -1000, h.c.food);
  await foreign(o.scope, h, "2026-01-20", -5000, h.c.food);
  const w = await wrap(o.headers) as Reviewed;
  assert.equal(w.intro.unconverted, 1, "one line is short from the totals");
  assert.deepEqual(w.money.spent, { amount: 1000, currency: "EUR" }, "the foreign line is not added unconverted");
  /* 300 of 3000: the rate reads neither spending line. */
  near(w.money.savings_rate, 10, "savings rate");
});

test("A LINE WITH NO RATE IN INCOME OR INVESTING WITHHOLDS THE RATE, AND THE PERSONALITY IS THE EGG", async () => {
  const o = await owner();
  const h = await fourMonths(o.scope, 3000, 1500, [1000, 1100, 1000, 1100]);
  await foreign(o.scope, h, "2026-02-03", 4000, h.c.salary);
  const w = await wrap(o.headers) as Reviewed;
  assert.equal(w.intro.unconverted, 1);
  assert.equal(w.money.savings_rate.status, "WITHHELD");
  assert.match(w.money.savings_rate.reason!, /no published rate/);
  assert.equal(w.personality!.animal, null, "a Keeper read off a rate that is missing income is not a Keeper");
  assert.ok(w.personality!.missing.includes("SAVINGS_RATE"));
});

test("A MONTH ENTERED BY HAND LEAVES THE PARTIAL MONTH OUT ONLY WHEN IT CLAIMS ONE OF THAT MONTH'S SOURCES", async () => {
  /* It claims nothing: nothing it holds is also a row, so December is counted, and there is no caveat naming nobody. */
  const a = await owner();
  const ha = await household(a.scope);
  await ha.tx("2026-01-02", 3000, ha.c.salary);
  await ha.tx("2026-12-01", 2000, ha.c.salary);
  await a.scope.store.periods.create(
    { key: "2026-12", label: "December 2026", netIncome: 0, source: "manual", isDerived: false, coversSources: "" },
    [{ category: "Rent", bucket: "fixed", amount: 1200 }],
  );
  const wa = await wrap(a.headers);
  assert.equal(wa.window.partial_month, "2026-12");
  assert.equal(wa.intro.partial_month_left_out, undefined);
  assert.deepEqual(wa.money.money_in, { amount: 5000, currency: "EUR" });

  /* It claims American Express, which has no December rows: ING's December is still its own rows. */
  const b = await owner();
  const hb = await household(b.scope);
  await hb.tx("2026-01-02", 3000, hb.c.salary);
  await hb.tx("2026-12-01", 2000, hb.c.salary);
  await b.scope.store.periods.create(
    { key: "2026-12", label: "December 2026", netIncome: 0, source: "manual", isDerived: false, coversSources: "amex" },
    [{ category: "Rent", bucket: "fixed", amount: 1200 }],
  );
  const wb = await wrap(b.headers);
  assert.equal(wb.window.partial_month, "2026-12");
  assert.equal(wb.intro.partial_month_left_out, undefined);
});

test("THE PLACE WITH THE MOST SPEND IS WITHHELD WHEN A PAYMENT WITH NO RATE AT ANOTHER PLACE COULD OUTRANK IT", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await pay(o.scope, h.account.id, h.c.food, "2026-03-07", -100, "CAFE KANTE");
  await o.scope.store.transactions.create({
    accountId: h.account.id, date: "2026-03-08", amount: -50, currency: NO_RATE, description: "HOTEL ABROAD",
    externalId: `wr-m-${randomUUID()}`, categoryId: h.c.food,
  });
  const m = merchantOf(await wrap(o.headers))!;
  assert.equal(m.most_spent.status, "WITHHELD", "the hotel's amount is unknown, so it may be the biggest");
  assert.match((m.most_spent as { reason: string }).reason, /no exchange rate/);
  assert.equal(m.unconverted, 1);

  /* The only unconverted payment is at the winner: it can only add to the winner's lead. */
  const p = await owner();
  const hp = await household(p.scope);
  await pay(p.scope, hp.account.id, hp.c.food, "2026-03-07", -100, "CAFE KANTE");
  await pay(p.scope, hp.account.id, hp.c.food, "2026-03-09", -20, "BAECKEREI KRAUS");
  await p.scope.store.transactions.create({
    accountId: hp.account.id, date: "2026-03-08", amount: -50, currency: NO_RATE, description: "CAFE KANTE",
    externalId: `wr-m-${randomUUID()}`, categoryId: hp.c.food,
  });
  const mp = merchantOf(await wrap(p.headers))!;
  assert.equal(mp.most_spent.status, "KNOWN");
  assert.equal((mp.most_spent as { name: string }).name, "Cafe Kante");
});

test("TRAVEL'S HOME IS THE PROFILE'S RESIDENCE", async () => {
  const o = await owner();
  /* No per-year residence any more (#177): where the reader says they live is home. */
  await o.scope.store.meta.save({ residence: "ES" });
  const bunq = await travelSource(o.scope, "bunq", "api");
  await bunq("2026-02-01", -5, { country: "ES" });
  const w = await wrap(o.headers);
  assert.equal(w.travel?.home, "ES", "one home country for the whole story");
});

test("A SOURCE REFUSED BEFORE ITS SYNC STARTS DOES NOT STOP THE WRAP: IT IS NAMED, AND THE OTHERS ARE STILL SYNCED", async () => {
  const o = await owner(SYNCING);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  /* Connected, but its credentials are gone: `requestSync` refuses it in the precheck, before any job. */
  const refused = await source(o.scope);
  await o.scope.store.connections.patch(refused.id, { secret: null });
  const good = await source(o.scope);
  const w = await wrap(o.headers);
  assert.equal(good.asked.length, 1, "the Source after the refused one is synced all the same");
  assert.deepEqual(w.sync_failures, [refused.name]);
});

test("A CONNECTION IN ERROR OR EXPIRED IS NOT SYNCED BY THE WRAP, AND IS NAMED AS NOT SYNCED", async () => {
  const o = await owner(SYNCING);
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  const broken = await source(o.scope);
  await setStatus(o.scope, broken.id, "error", "bad key");
  const lapsed = await source(o.scope);
  await setStatus(o.scope, lapsed.id, "expired", "consent ended");
  const fine = await source(o.scope);
  const w = await wrap(o.headers);
  assert.equal(broken.asked.length + lapsed.asked.length, 0);
  assert.equal(fine.asked.length, 1);
  assert.deepEqual(w.sync_failures, [broken.name, lapsed.name].sort((a, b) => a.localeCompare(b)));
});

test("WRAPPING WITHOUT PERMISSION TO SYNC LEAVES A MARK ON THE FROZEN STORY, NOT ONLY ON THE JOB", async () => {
  const o = await owner();
  const h = await household(o.scope);
  await h.tx("2026-03-02", 3000, h.c.salary);
  await source(o.scope);
  const w = await wrap(o.headers) as Wrapped & { intro: { sync_skipped?: boolean } };
  assert.equal(w.intro.sync_skipped, true);

  /* With permission, nothing is skipped. */
  const p = await owner(SYNCING);
  const hp = await household(p.scope);
  await hp.tx("2026-03-02", 3000, hp.c.salary);
  const wp = await wrap(p.headers) as Wrapped & { intro: { sync_skipped?: boolean } };
  assert.equal(wp.intro.sync_skipped, false);
});

test("THE READER WHO PRESSES WRAP IS PRESENT: THEIR PSU HEADERS REACH THE BANK, AS THE SYNC BUTTON'S DO", async () => {
  const { wrapYear } = await import("@/services/wrapped");
  const { findJob } = await import("@/lib/jobs");
  const o = await owner(SYNCING);
  await o.scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  const fake = fakeAggregator({ banks: [{ name: "Example Bank", country: "DE", accounts: [{ iban: "DE00000000000000000002", name: "Current", balance: 1, rows: [] }] }] });
  const restore = installAggregator(() => fake);
  process.env.APP_BASE_URL ??= "https://khipu.example.invalid";
  try {
    const ctx = sessionContext(o.scope);
    const started = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
    const state = new URL(started.url ?? "about:blank").searchParams.get("state")!;
    const done = await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
    if (done.job) await settled(o.headers, done.job.id);
    const psu = { "Psu-Ip-Address": "203.0.113.9", "Psu-User-Agent": "Test browser" };
    const job = await wrapYear(ctx, { year: 2026, psu });
    for (let i = 0; i < 300 && (await findJob(o.scope, Number(job.id)))?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(fake.calls.filter((c) => c.op === "fetch").at(-1)?.psu, psu);
  } finally {
    restore();
  }
});

test("A DIVIDEND WITH NO RATE OUTSIDE THE WINDOW DOES NOT WITHHOLD THE YEAR'S DIVIDENDS; ONE INSIDE IT DOES", async () => {
  const o = await owner();
  await broker(o.scope);
  const account = (await o.scope.store.accounts.list()).find((a) => a.name === "Broker")!;
  const dividend = (date: string) => o.scope.store.transactions.create({
    accountId: account.id, date, amount: 7, currency: NO_RATE, description: "Dividend Wrapped test fund", externalId: `wrb-x-${randomUUID()}`,
  });
  await dividend("2025-05-02");
  await dividend("2026-12-27");
  assertYear(portfolioOf(await wrap(o.headers)));

  const p = await owner();
  await broker(p.scope);
  const inside = (await p.scope.store.accounts.list()).find((a) => a.name === "Broker")!;
  await p.scope.store.transactions.create({
    accountId: inside.id, date: "2026-06-02", amount: 7, currency: NO_RATE, description: "Dividend Wrapped test fund", externalId: `wrb-x-${randomUUID()}`,
  });
  const pp = portfolioOf(await wrap(p.headers));
  assert.equal(pp?.status, "KNOWN");
  assert.equal((pp as { dividends: { status: string } }).dividends.status, "WITHHELD");
});

test("AN ACCOUNT THAT BEGAN AFTER THE CUTOFF, HOLDING WHAT NO TRADE REBUILDS, DOES NOT WITHHOLD THE YEAR'S RETURN", async () => {
  /* Positions moved in on 2 January: they were not part of the year, whatever today's snapshot holds. */
  const later = async (firstDay: string | null) => {
    const o = await owner();
    await broker(o.scope);
    const account = await o.scope.store.accounts.create({
      name: "New broker", sourceKey: `new-broker-${o.scope.userId}`, institution: "scalable", kind: "brokerage", currency: "EUR",
    });
    await o.scope.store.holdings.replace([account.id], [{ accountId: account.id, name: "Moved-in fund", isin: "IE00TESTWRAP1", value: 500, shares: 5 }]);
    if (firstDay) {
      await o.scope.store.transactions.create({
        accountId: account.id, date: firstDay, amount: 1, currency: "EUR", description: "Interest", externalId: `wrb-n-${randomUUID()}`,
      });
    }
    return portfolioOf(await wrap(o.headers));
  };
  TODAY = "2027-01-03";
  try {
    assertYear(await later("2027-01-02"));
    const during = await later("2026-05-01");
    assert.equal(during?.status, "WITHHELD", "an account of the year holding what no trade rebuilds still withholds it");
    assert.match((during as { reason: string }).reason, /New broker/);
    const undated = await later(null);
    assert.equal(undated?.status, "WITHHELD", "an account with no rows cannot be dated, so it still withholds it");
  } finally {
    TODAY = "2026-12-23";
  }
});

test("PROVENANCE FOLLOWS THE OTHER HANDLERS: A RATE OVER STATED ROWS IS REPORTED, A READING KHIPU WORKS OUT IS DERIVED", async () => {
  const o = await owner();
  await fourMonths(o.scope, 3000, 1500, [1000, 1100, 1000, 1100]);
  const w = await wrap(o.headers) as Reviewed;
  const p = w.personality as unknown as Record<string, { provenance?: string; derived_from?: string[] }>;
  /* Cashflow's rate is REPORTED (`handlers/cashflow.ts`): invest over income, both sums of stated rows. */
  assert.equal((w.money.savings_rate as { provenance?: string }).provenance, "REPORTED");
  assert.equal(p.savings_rate!.provenance, "REPORTED");
  assert.equal(p.invested_share!.provenance, "REPORTED");
  /* The month-to-month change is a reading no institution states: Khipu works it out. */
  assert.equal(p.spend_change!.provenance, "DERIVED");
  assert.deepEqual(p.spend_change!.derived_from, ["each whole month's spending, month to month"]);
});

test("A STORED YEAR WHOSE FACTS ARE NOT THEIR VERSION'S SHAPE IS A 500, NEVER A STORY WITH NaN IN IT", async () => {
  const o = await owner();
  await o.scope.store.wrapped.insert({
    year: 2026, cutoff: "12-22", generatedAt: 1_798_000_000, factsVersion: 1, designVersion: "2026",
    benchmarks: null, inputsHash: "x", syncFailures: [],
    facts: { currency: "EUR", window: { from: "2026-01-01", through: "2026-12-22", wholeMonths: [], partialMonth: null },
      intro: { transactions: 1, sources: 1 }, money: { moneyIn: "3000" } },
  });
  const r = await callApi("GET", "/api/wrapped/2026", { headers: o.headers });
  assert.equal(r.status, 500);
  assert.equal((r.body as { type: string }).type, `${PROBLEM}internal-error`);
  assert.doesNotMatch(JSON.stringify(r.body), /NaN|3000/);
});
