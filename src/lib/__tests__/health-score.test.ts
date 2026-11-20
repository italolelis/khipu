import assert from "node:assert/strict";
import { test } from "node:test";
import { healthScore, band, type ScoreInputs } from "@/lib/health-score";

/* ---------------------------------------------------------------------------
   The financial health score: nine checks, 100 points, every point traceable.

   WHAT THIS PROTECTS IS LEGIBILITY. A score a reader cannot take apart is a
   number they have to trust, which this app refuses to ask for — so the
   result is the checks, each with what it found and what full marks needs,
   and the score is only their sum. A check whose data is missing is left out
   and named, and the score is out of what could be measured, never padded
   with zeroes for things the app was not told.
--------------------------------------------------------------------------- */

/** Twelve closed months of a household doing everything right. */
const strong = (over: Partial<ScoreInputs> = {}): ScoreInputs => ({
  months: 12,
  income: 60_000, fixed: 24_000, variable: 12_000, invest: 18_000,
  investedMonths: 12,
  checking: 2_500, savings: 30_000,
  emergencyMonths: 9, targetInvestRate: 25,
  pension: { held: 20_000, contributing: true },
  classes: [
    { label: "Cash", value: 32_500 }, { label: "Property", value: 300_000 },
    { label: "Equity ETF", value: 120_000 }, { label: "Individual stocks", value: 30_000 },
    { label: "Crypto", value: 10_000 }, { label: "Pension", value: 20_000 },
  ],
  ...over,
});
const check = (r: ReturnType<typeof healthScore>, id: string) => r.checks.find((c) => c.id === id)!;

test("THE SCORE IS THE SUM OF NINE CHECKS IN THREE AREAS, AND THE AREAS ARE 30/35/35", () => {
  const r = healthScore(strong());
  assert.equal(r.checks.length, 9);
  assert.deepEqual(r.areas.map((a) => [a.id, a.max]), [["safety", 30], ["flow", 35], ["investing", 35]]);
  assert.equal(r.score, r.checks.reduce((n, c) => n + (c.points ?? 0), 0));
  assert.equal(r.score, 100, JSON.stringify(r.checks.filter((c) => c.points !== c.max)));
  assert.equal(r.measurable, 100);
  assert.equal(band(r.score, r.measurable), "strong");
});

test("SAFETY NET: a month of fixed costs in the current account, then N months of living costs in SAVINGS", () => {
  /* Savings accounts only — cash sitting in a current account is spending money
     that happens to be large, not a fund set aside (the owner's decision). */
  const half = healthScore(strong({ checking: 1_000, savings: 13_500 }));
  assert.equal(check(half, "buffer").points, 5, "1,000 of a 2,000 month of fixed costs");
  assert.equal(check(half, "emergency").points, 10, "13,500 of 9 × 3,000 a month of living costs is half of 20");
});

test("MONTHLY FLOW: fixed ≤ 50% and day-to-day ≤ 30% of income for full marks, nothing past 70% and 50%", () => {
  const r = healthScore(strong({ fixed: 36_000 }));   // 60% of income: halfway from 50 to 70
  assert.equal(check(r, "fixed-share").points, 6);
  assert.equal(check(healthScore(strong({ fixed: 45_000 })), "fixed-share").points, 0);
  assert.equal(check(healthScore(strong({ variable: 24_000 })), "variable-share").points, 4, "40% is halfway from 30 to 50");
});

test("INVESTING AGAINST THE READER'S TARGET, partially", () => {
  const r = healthScore(strong({ invest: 9_000 }));  // 15% of income against a 25% target
  assert.equal(check(r, "invest-rate").points, 9);
});

test("PENSION, ETFS, DIVERSIFICATION AND CONSISTENCY", () => {
  const none = healthScore(strong({ pension: { held: 0, contributing: false } }));
  assert.equal(check(none, "pension").points, 0);
  assert.match(check(none, "pension").found, /none on record/i, "an absence is said as an absence of records");

  const allStocks = healthScore(strong({
    classes: [{ label: "Cash", value: 10_000 }, { label: "Individual stocks", value: 90_000 }],
  }));
  assert.equal(check(allStocks, "etfs").points, 0);
  assert.ok(check(allStocks, "diversification").points! < 5, "two classes is not diversified");

  const irregular = healthScore(strong({ investedMonths: 5 }));
  assert.equal(check(irregular, "consistency").points, 4, "5 of the 10 months full marks needs");
});

test("A CHECK WITHOUT ITS DATA IS LEFT OUT AND NAMED, and the score is out of what was measured", () => {
  /* No closed month: nothing about flow, the buffer or the emergency fund can
     be said — the investing checks still can. */
  const r = healthScore(strong({ months: 0, income: 0, fixed: 0, variable: 0, invest: 0, investedMonths: 0 }));
  const missing = r.checks.filter((c) => c.points === undefined).map((c) => c.id).sort();
  assert.deepEqual(missing, ["buffer", "consistency", "emergency", "fixed-share", "invest-rate", "variable-share"]);
  assert.ok(r.checks.filter((c) => c.points === undefined).every((c) => c.withheld && c.withheld.length > 10));
  assert.equal(r.measurable, 27, "pension 8 + ETFs 9 + diversification 10");
  assert.ok(r.score <= r.measurable);
});

test("THE BANDS ARE KHIPU'S OWN WORDS, judged on the share of what was measurable", () => {
  assert.equal(band(85, 100), "strong");
  assert.equal(band(65, 100), "steady");
  assert.equal(band(45, 100), "fragile");
  assert.equal(band(30, 100), "at-risk");
  assert.equal(band(20, 25), "strong", "80% of what could be measured");
  assert.equal(band(0, 0), undefined, "nothing measurable is no band, not 'at risk'");
});

test("EVERY CHECK SAYS WHAT IT FOUND, AND WHAT FULL MARKS NEEDS WHEN IT FALLS SHORT", () => {
  const r = healthScore(strong({ checking: 1_000, invest: 9_000 }));
  for (const c of r.checks) assert.ok(c.found.length > 5, `${c.id} says nothing about what it found`);
  assert.match(check(r, "buffer").next ?? "", /1,000 more/);
  assert.equal(check(healthScore(strong()), "buffer").next, undefined, "a check at full marks asks for nothing");
});

test("FULL MARKS ONLY WHEN THE TARGET IS MET — partial points round down", () => {
  /* Found in testing: day-to-day costs at 31% of income earned 7.6 of 8,
     rounded to 8 — full marks beside "bring them to 30% for full marks". A
     check that says what is missing must not also say nothing is. */
  const c = healthScore(strong({ variable: 18_600 })).checks.find((x) => x.id === "variable-share")!;
  assert.equal(c.points, 7);
  assert.ok(c.next);
});

test("A SHORT EMERGENCY FUND BESIDE A FULL CURRENT ACCOUNT SAYS WHERE TO LOOK", () => {
  /* Found in testing: the fund read 0 of 20 while the money sat in a savings
     pot the bank had sent as a current account. Savings accounts are what
     counts (the owner's rule), so when current accounts hold well beyond their
     month the advice names the other fix: mark the account that is the fund. */
  const misfiled = healthScore(strong({ checking: 40_000, savings: 2_000 }));
  assert.match(misfiled.checks.find((c) => c.id === "emergency")!.next ?? "", /mark it as Savings on the Accounts page/);
  const genuinelyShort = healthScore(strong({ checking: 2_000, savings: 2_000 }));
  assert.doesNotMatch(genuinelyShort.checks.find((c) => c.id === "emergency")!.next ?? "", /Accounts page/);
});
