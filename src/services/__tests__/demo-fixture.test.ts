import assert from "node:assert/strict";
import { before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { systemContext, type Ctx } from "@/services/operation";
import { getOverview } from "@/services/overview";
import { getCashflow } from "@/services/cashflow";
import { getBudgets } from "@/services/budgets";
import { listTransactions } from "@/services/transactions";
import { getSubscriptionProposals, getSubscriptions } from "@/services/subscriptions";
import { getHoldings, getDividends, getPortfolioPage, type PortfolioReading } from "@/services/portfolio";
import { getNetWorth } from "@/services/net-worth";
import { getPropertiesPage } from "@/services/property";
import { getEmployers, getEquitySummary } from "@/services/equity";
import { getGoals, getRetirement } from "@/services/goals";
import { getProfile, getFirstRun } from "@/services/profile";
import { listRules } from "@/services/rules";
import { loadDemo } from "../../../scripts/demo/load";

/* ---------------------------------------------------------------------------
   THE DEMO FIXTURE, LOADED AND READ BACK THROUGH THE PAGES' OWN OPERATIONS.

   `npm run seed:demo` exists so a fresh machine opens onto every screen with
   something on it. What can go wrong without anyone noticing is a screen that
   is EMPTY — a refused Operation swallowed, a category the rules never reach, a
   pension that cannot be projected — while the command still prints "done". So
   this loads the fixture into a fresh scope on the throwaway store and asks each
   feature's read whether it has a reading, not whether the loader returned.

   Figures are not asserted beyond what the fixture states outright: the clock
   moves the history, and the demo's own arithmetic is the app's to do. What is
   asserted is that each surface has the thing that makes it worth opening.

   No network: prices, logos and models stay unreached, which is why the
   retirement projection is asked for its provision rather than its pot.
--------------------------------------------------------------------------- */

/* THE REAL CLOCK, unlike the generator's test: the app decides which months are
   closed from today's date, so a fixture anchored anywhere else would be read as
   history that ended early or has not happened yet. */
const TODAY = new Date().toISOString().slice(0, 10);
let ctx: Ctx;

before(async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `demo-${scope.userId}@example.invalid` });
  ctx = systemContext(scope);
  await loadDemo(ctx, { today: TODAY });
});

test("the profile is saved, so the first-run step is not shown, and residence is Germany", async () => {
  assert.equal((await getFirstRun(ctx)).needed, false);
  const p = await getProfile(ctx);
  assert.equal(p.residence, "DE");
  assert.equal(p.currency, "EUR");
  assert.ok(p.preferences.retirementDate > TODAY);
});

test("every health check has its data, so the score is out of 100", async () => {
  const { health } = await getOverview(ctx);
  assert.equal(health.measurable, 100, JSON.stringify(health.checks.map((c) => [c.id, c.points, c.max])));
  assert.equal(health.checks.length, 9);
});

test("the cashflow has months, and almost every transaction is filed by a rule", async () => {
  const cash = await getCashflow(ctx, {});
  assert.ok(cash.months.length >= 18, `months: ${cash.months.length}`);
  const all = await listTransactions(ctx, { filter: { view: "all" }, limit: 1 });
  const open = await listTransactions(ctx, { filter: { view: "uncategorised" }, limit: 1 });
  assert.ok(all.total > 600, `transactions: ${all.total}`);
  assert.ok(open.total > 0, "a short queue is left to work through");
  assert.ok(open.total < all.total * 0.08, `uncategorised: ${open.total} of ${all.total}`);
  assert.ok((await listRules(ctx)).length >= 20);
});

test("budgets are set and have a month of spending against them", async () => {
  const b = await getBudgets(ctx);
  assert.equal(b.summary.budgetedCount, 5);
  assert.ok(b.summary.totalBudgeted > 1_000);
});

test("subscriptions include a detected one, a cancelled one and a hand-entered yearly insurance", async () => {
  const subs = await getSubscriptions(ctx);
  const names = subs.map((s) => `${s.name}:${s.status}`);
  assert.ok(names.some((n) => /netflix.*active/i.test(n)), names.join(", "));
  assert.ok(names.some((n) => /disney.*ended/i.test(n)), names.join(", "));
  assert.ok(subs.some((s) => s.cycle === "yearly" && s.kind === "insurance"), names.join(", "));
  assert.ok(subs.some((s) => s.kind === "bill" && /wohnungsbau/i.test(s.name)), "rent is filed as a bill, not a choice");
  const inbox = await getSubscriptionProposals(ctx);
  assert.deepEqual(inbox.active.map((p) => p.name).sort(), ["APPLE.COM/BILL iCloud", "Spotify"], "two left to confirm or dismiss");
});

test("the portfolio holds ETFs, a stock, a coin and gold; pays dividends; and has a realised disposal", async () => {
  const h = await getHoldings(ctx);
  const classes = new Set(h.rows.map((r) => r.assetClass));
  assert.ok(h.rows.length >= 8, `holdings: ${h.rows.length}`);
  assert.ok(classes.size >= 4, [...classes].join(", "));
  const d = await getDividends(ctx);
  assert.equal(d.empty, false);
  const { realised } = await getPortfolioPage(ctx, { reading: "realised", params: {} });
  assert.ok(realised, "the realised tab reads the disposals");
  assert.ok(realised.rows.length > 0, "SAP was sold");
});

test("EACH PORTFOLIO TAB READS ONLY WHAT IT DRAWS (ADR-0030)", async () => {
  /* The tab's server time is what it computes. Asserted as absence: a field that
     is undefined was never built, which is the only way a test can see that the
     331ms performance walk was not paid to draw Allocation. `holdingPeriod` is the
     jurisdiction rule, present or absent by residence, so it is not counted. */
  const reads = async (reading: PortfolioReading) => {
    const p = await getPortfolioPage(ctx, { reading, params: {} });
    return Object.keys(p).filter((k) => k !== "data" && k !== "holdingPeriod" && p[k as keyof typeof p] !== undefined).sort();
  };
  for (const r of ["allocation", "positions", "today"] as const) {
    assert.deepEqual(await reads(r), [], `${r} computed more than the holdings`);
  }
  assert.deepEqual(await reads("returns"), ["performance"]);
  assert.deepEqual(await reads("months"), ["performance"]);
  assert.deepEqual(await reads("income"), ["dividends"]);
  assert.deepEqual(await reads("crypto"), ["hasTrades", "lots", "lotsAsOf"]);
  assert.deepEqual(await reads("realised"), ["hasTrades", "lotsAsOf", "realised"]);
});

test("net worth counts cash, investments, property, pensions and the mortgages", async () => {
  const { netWorth } = await getNetWorth(ctx);
  for (const line of ["liquid", "investments", "property", "pensions", "liabilities"] as const) {
    assert.ok((netWorth[line] ?? 0) > 0, `${line}: ${netWorth[line]}`);
  }
});

test("two properties: one held with a loan and a chosen valuation, one still being built", async () => {
  const { rows } = await getPropertiesPage(ctx);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.status).sort(), ["building", "held"]);
});

test("equity: a current employer with a price, and a former one with a payout", async () => {
  assert.equal((await getEmployers(ctx)).length, 2);
  const s = await getEquitySummary(ctx, {});
  assert.equal(s.priced, 3, "both employers carry a price, so every grant is in the scenario");
  assert.equal(s.withheld, 0);
  assert.equal(s.realised.total, 5_990, "the buy-back, traced to its Wise deposit");
  assert.equal(s.realised.traced, 1);
  assert.ok((s.total ?? 0) > 0);
});

test("goals are funded by accounts, and retirement has a state pension and a private one", async () => {
  const g = await getGoals(ctx);
  assert.equal(g.plan.goals.length, 3);
  assert.ok(g.plan.goals.every((x) => x.fundedBy.length > 0), "every goal names its accounts");
  const r = await getRetirement(ctx);
  assert.ok(r.provision.items.some((i) => i.basis === "reported"), "the Riester contract");
  assert.ok(r.provision.items.some((i) => i.basis !== "reported"), "the bAV funds");
  assert.ok(r.stateIncome.perYear > 0);
});
