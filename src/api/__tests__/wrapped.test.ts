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

/* --- #157 --- */
/* THE TRAVEL CARD'S FACTS. A country counts only where a Source recorded it, and
   whether a Source CAN record one is what its adapter declares (bunq's API does,
   for payments made at a place), never whether its rows happen to carry one. */

/** A second account at `institution`, its rows arriving by `route`, with the payments given. */
async function source(scope: Scope, institution: string, route: "api" | "statement" | "aggregator" | null = null) {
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
  const bunq = await source(o.scope, "bunq", "api");
  const ing = await source(o.scope, "ing", "statement");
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
test("TRAVEL: A SOURCE THAT ONLY RECEIVED MONEY IS NOT A GAP, SO A HOME YEAR FROM BUNQ ALONE IS EXACT", async () => {
  const o = await owner();
  await o.scope.store.meta.save({ residence: "DE" });
  const bunq = await source(o.scope, "bunq", "api");
  const ing = await source(o.scope, "ing", "statement");
  await bunq("2026-02-01", -5, { country: "DE" });
  await bunq("2026-02-02", -5, { country: "DE" });
  /* ING only paid the salary in: no payment there could have been abroad. */
  await ing("2026-02-01", 3000);
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: false });
  assert.deepEqual(w.travel?.days, [{ country: "DE", days: 2 }]);
  assert.deepEqual(w.travel?.no_country, []);
});

test("TRAVEL: NO CARD WHEN NO PAYMENT HAS A RECORDED COUNTRY, AND BUNQ THROUGH AN AGGREGATOR CANNOT RECORD ONE", async () => {
  const none = await owner();
  const ing = await source(none.scope, "ing", "statement");
  await ing("2026-06-01", -30);
  assert.equal((await wrap(none.headers)).travel, undefined, "ING alone cannot record a country");

  const placeless = await owner();
  const bunq = await source(placeless.scope, "bunq", "api");
  await bunq("2026-06-01", -30);
  assert.equal((await wrap(placeless.headers)).travel, undefined, "bunq could have, and recorded nothing: no home year on no evidence");

  const mixed = await owner();
  const api = await source(mixed.scope, "bunq", "api");
  const via = await source(mixed.scope, "bunq", "aggregator");
  await api("2026-06-01", -30, { country: "NL" });
  await via("2026-06-02", -30);
  const w = await wrap(mixed.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
  assert.deepEqual(w.travel?.no_country, ["bunq"], "the Aggregator's Route records no country");
});
test("TRAVEL: CURRENCIES ARE WHAT PAYMENTS WERE MADE IN PLUS THE REPORTING CURRENCY, AND AN OWN CONVERSION IS NOT ONE", async () => {
  const o = await owner();
  const bunq = await source(o.scope, "bunq", "api");
  const tr = await source(o.scope, "traderepublic", "statement");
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
  const bunq = await source(o.scope, "bunq", "api");
  await bunq("2026-08-01", -30, { country: "GB" });
  await bunq("2026-08-03", -12, { isManual: true });
  const w = await wrap(o.headers);
  assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
  assert.deepEqual(w.travel?.no_country, ["transactions you added by hand"]);
  assert.deepEqual(w.travel?.no_original_amount, ["bunq", "transactions you added by hand"]);
});
/* --- end #157 --- */
