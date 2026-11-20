import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERNAL_WORDS, goalLadder, type LadderInput } from "@/lib/goals/ladder";
import {
  PROPERTY_SHARE_NOTE_ABOVE, investFrom, SPLIT_BY_RISK, idlePlan, splitAmount, type IdleHolding, type IdleInvest,
} from "@/lib/goals/idle-plan";
import { analysePortfolio } from "@/lib/portfolio";
import type { FinanceData } from "@/lib/schema";
import { portfolioHoldings } from "@/lib/selectors";
import { GENERIC } from "@/lib/tax/jurisdictions";

const AMOUNT = 32_000;
const invest = (over: Partial<IdleInvest> = {}): IdleInvest => ({
  accounts: [{ id: "tr", name: "Trade Republic" }], holdings: [], ...over,
});
const plan = (inv: IdleInvest, risk = "moderate", amount = AMOUNT) =>
  idlePlan({ amount, currency: "EUR", riskTolerance: risk, invest: inv })!;
const h = (over: Partial<IdleHolding> & Pick<IdleHolding, "name">): IdleHolding => ({
  accountId: "tr", accountName: "Trade Republic", assetClass: "equity-etf", marketValue: 1000, ...over,
});

test("every row of the split table adds up to a hundred", () => {
  for (const [risk, row] of Object.entries(SPLIT_BY_RISK)) {
    assert.equal(row.shares + row.bonds + row.cash, 100, risk);
  }
});

test("the owner's example: moderate splits 32,000 into 19,200, 9,600 and 3,200", () => {
  const p = plan(invest({ holdings: [h({ name: "iShares Core MSCI World UCITS ETF" })] }));
  assert.deepEqual(p.split.map((s) => [s.cls, s.amount]), [["shares", 19_200], ["bonds", 9_600], ["cash", 3_200]]);
  assert.equal(
    p.summary,
    "Move €32,000 into your Trade Republic account and split it like this: €19,200 in shares, €9,600 in bonds, " +
    "€3,200 kept as cash. You already hold iShares Core MSCI World UCITS ETF there; adding to it keeps things simple.");
});

test("the parts always add up to the whole, to the cent, for awkward amounts", () => {
  for (const risk of Object.keys(SPLIT_BY_RISK)) {
    for (const amount of [0.01, 1, 33.33, 100.01, 1234.56, 99_999.99, 7]) {
      const parts = splitAmount(amount, SPLIT_BY_RISK[risk]!);
      const sum = Math.round(parts.reduce((s, x) => s + x.amount, 0) * 100);
      assert.equal(sum, Math.round(amount * 100), `${risk} ${amount}`);
      for (const x of parts) assert.ok(x.amount >= 0 && Number.isFinite(x.amount));
    }
  }
});

test("riskier readers get more shares and less cash", () => {
  const sh = (r: string) => plan(invest(), r).split.find((s) => s.cls === "shares")!.amount;
  assert.ok(sh("conservative") < sh("moderate") && sh("moderate") < sh("aggressive"));
  assert.equal(idlePlan({ amount: 100, currency: "EUR", riskTolerance: "reckless", invest: invest() }), null);
  assert.equal(idlePlan({ amount: 0, currency: "EUR", riskTolerance: "moderate", invest: invest() }), null);
});

test("with no brokerage account the plan says so and names none", () => {
  const p = plan(invest({ accounts: [] }));
  assert.equal(p.destination, null);
  assert.ok(p.summary.startsWith("Move €32,000 into a brokerage account and split"), p.summary);
  assert.ok(!p.summary.includes("You already hold"));
});

test("with several brokerage accounts the one holding the most matching funds wins", () => {
  const p = plan(invest({
    accounts: [{ id: "a", name: "Alpha" }, { id: "b", name: "Bravo" }, { id: "c", name: "Charlie" }],
    holdings: [
      h({ name: "World ETF", accountId: "b", accountName: "Bravo" }),
      h({ name: "Euro Government Bond ETF", accountId: "b", accountName: "Bravo", assetClass: "bond-etf" }),
      h({ name: "Other ETF", accountId: "a", accountName: "Alpha", marketValue: 9e6 }),
      /* A single company does not count as a matching fund. */
      h({ name: "Acme Corp", accountId: "c", accountName: "Charlie", assetClass: "stock", isin: "US0378331005" }),
      h({ name: "Acme Two", accountId: "c", accountName: "Charlie", assetClass: "stock", isin: "US0378331005" }),
      h({ name: "Acme Three", accountId: "c", accountName: "Charlie", assetClass: "stock", isin: "US0378331005" }),
    ],
  }));
  assert.equal(p.destination, "Bravo");
  assert.match(p.summary, /into your Bravo account/);
});

test("existing holdings come by class, at market value, funds only, with the unpriced counted", () => {
  const p = plan(invest({
    holdings: [
      h({ name: "World ETF", marketValue: 5000 }),
      h({ name: "Euro Bond ETF", assetClass: "bond-etf", marketValue: 2000 }),
      h({ name: "Acme Corp", assetClass: "stock", isin: "US0378331005", marketValue: 9000 }),
      h({ name: "Bitcoin", assetClass: "crypto", marketValue: 8000 }),
      h({ name: "Unpriced ETF", marketValue: undefined }),
    ],
  }));
  assert.deepEqual(p.holdings.map((x) => [x.cls, x.name, x.marketValue]),
    [["shares", "World ETF", 5000], ["bonds", "Euro Bond ETF", 2000]]);
  assert.equal(p.unpriced, 1);
  assert.ok(!JSON.stringify(p).includes("Acme") && !JSON.stringify(p).includes("Bitcoin"));
});

test("concentration is stated only above its named thresholds", () => {
  assert.deepEqual(plan(invest({ propertyShare: PROPERTY_SHARE_NOTE_ABOVE, top: { name: "X", weight: 25 } })).concentration, []);
  const c = plan(invest({ propertyShare: 62.4, top: { name: "World ETF", weight: 41.2 } })).concentration;
  assert.equal(c.length, 2);
  assert.match(c[0]!, /Property is about 62% of everything you own/);
  assert.match(c[1]!, /World ETF, is about 41% of your investments/);
});

test("the ladder attaches the plan to the idle-cash candidate, and only when it can", () => {
  const base: LadderInput = {
    cash: { surplus: 2000, emergency: { target: 6000, liquid: 38_000 } }, living: 1000, emergencyMonths: 6, dependants: 0,
    currency: "EUR", jurisdiction: GENERIC, existing: [], today: "2026-01-01",
    idle: { total: 40_000, accounts: 1, rate: 1 },
  };
  const get = (i: LadderInput) => {
    const l = goalLadder(i);
    assert.ok("candidates" in l);
    return l.candidates.find((c) => c.kind === "idle-cash")!;
  };
  const withPlan = get({ ...base, riskTolerance: "moderate", invest: invest() });
  assert.equal(withPlan.target, 32_000);
  const total = withPlan.plan!.split.reduce((s, x) => s + x.amount, 0);
  assert.equal(Math.round(total * 100), Math.round(withPlan.target * 100));
  assert.equal(get(base).plan, undefined);
  assert.equal(get({ ...base, riskTolerance: "x", invest: invest() }).plan, undefined);
  assert.ok(withPlan.basis.length <= 3);
});

test("the plan's sentences are plain words with formatted money", () => {
  const p = plan(invest({
    holdings: [h({ name: "World ETF" })], propertyShare: 70, top: { name: "World ETF", weight: 50 },
  }), "aggressive", 1234.56);
  for (const line of [p.summary, ...p.concentration]) {
    for (const w of INTERNAL_WORDS) assert.ok(!line.toLowerCase().includes(w), `"${line}" has "${w}"`);
    assert.ok(!/NaN|undefined|Infinity|null/.test(line), line);
    assert.ok(!/\d{4,}(\.\d{2})? [A-Z]{3}\b/.test(line), `bare amount: ${line}`);
  }
  assert.match(p.summary, /€1,234\.56/);
});

test("the top holding's weight is the Portfolio page's own figure, over its own base", () => {
  /* A pension holding is outside the Portfolio, so it must be outside this weight too:
     one CONCENTRATION_WARN threshold, one percentage. */
  const hold = (id: string, accountId: string, marketValue: number) => ({
    id, name: id, accountId, assetClass: "equity-etf", marketValue, value: marketValue, quantity: 1,
    currency: "EUR", priced: true,
  });
  const d = {
    accounts: [
      { id: "tr", name: "Trade Republic", kind: "brokerage", currency: "EUR", balance: 0, baseBalance: 0 },
      { id: "pen", name: "Pension", kind: "pension", currency: "EUR", balance: 0, baseBalance: 0 },
    ],
    holdings: [hold("A", "tr", 600), hold("B", "tr", 400), hold("BIG", "pen", 9000)],
    properties: [], pensions: [], loans: [],
  } as unknown as FinanceData;
  const top = investFrom(d).top;
  const portfolio = analysePortfolio(portfolioHoldings(d), new Map(d.accounts.map((a) => [a.id, a.name])));
  assert.ok(top);
  assert.equal(top.weight, portfolio.concentration.top1);
  assert.equal(Math.round(top.weight), 60, "the pension's 9,000 is not in the base");
});
