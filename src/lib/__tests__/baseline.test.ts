import assert from "node:assert/strict";
import { test } from "node:test";
import { baseline, dataGaps, BASELINE_MONTHS, STALE_DAYS, type SourceSync } from "@/lib/baseline";
import type { Period } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Which months the headline figures are measured over.

   THE BUG THIS REPLACES SHIPPED ON THE HOME SCREEN. Three callers picked "the
   newest month with full coverage, else the newest month" — and a month is only
   ever "full" when a hand-built aggregate sits behind it, so for anyone who
   imports every month is partial and the fallback always won. The overview's
   surplus, savings rate and runway were the CURRENT month's, three days in:
   a surplus of a few euros, 0% saved, and a runway of zero months, all printed
   as facts. Found in testing on real data.

   A month counts when it is CLOSED: it has ended, and every API source has
   synced past its end. A source that stopped syncing mid-month leaves that
   month short of its transactions — a gap in the data, not in the finances —
   and averaging it in would report the gap as spending less, or earning less.
--------------------------------------------------------------------------- */

const month = (id: string, netIncome: number, fixed: number, invest: number, variable: number): Period => ({
  id, label: id, coverage: "partial", netIncome, derived: false,
  lines: [
    { category: "Rent", amount: fixed, bucket: "fixed" },
    { category: "ETF", amount: invest, bucket: "invest" },
    { category: "Food", amount: variable, bucket: "variable" },
  ],
} as Period);

// Newest first, as the read model hands them over.
const periods = [
  month("2026-10", 0, 0, 0, 40),             // three days in
  month("2026-09", 1_000, 900, 0, 300),      // bunq stopped on the 15th
  month("2026-08", 5_000, 1_800, 1_000, 1_200),
  month("2026-07", 5_000, 1_800, 1_000, 1_500),
  month("2026-06", 5_000, 1_800, 1_000, 900),
  month("2026-05", 5_000, 1_800, 1_000, 1_000),
];
const at = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;
const healthy: SourceSync[] = [{ sourceId: "kraken", name: "Kraken", lastSyncedAt: at("2026-10-03"), failing: false }];
const broken: SourceSync[] = [...healthy, { sourceId: "bunq", name: "bunq", lastSyncedAt: at("2026-09-15"), failing: true }];
const today = "2026-10-03";

test("THE RUNNING MONTH IS NEVER THE BASELINE, however its coverage is flagged", () => {
  const b = baseline(periods, { today, sources: healthy });
  assert.deepEqual(b.months, ["2026-09", "2026-08", "2026-07"]);
  assert.equal(b.months.length, BASELINE_MONTHS);
  assert.equal(b.heldBackBy, undefined);
});

test("A SOURCE THAT STOPPED SYNCING CLOSES NOTHING AFTER ITS LAST SYNC, and is named", () => {
  /* bunq last synced on 15 September, so September is short of its
     transactions: the baseline stops at August and says who stopped it. */
  const b = baseline(periods, { today, sources: broken });
  assert.deepEqual(b.months, ["2026-08", "2026-07", "2026-06"]);
  assert.deepEqual(b.heldBackBy, { name: "bunq", since: "2026-09-15" });
});

test("THE FIGURES ARE A TYPICAL MONTH — the median of each — and a rate is taken from those", () => {
  const m = baseline(periods, { today, sources: broken }).metrics!;
  assert.equal(m.netIncome, 5_000);
  assert.equal(m.fixed, 1_800);
  assert.equal(m.variable, 1_200, "the middle of 1,200, 1,500 and 900");
  assert.equal(m.surplus, 1_000);
  assert.equal(m.committed, 2_800);
  assert.equal(Math.round(m.savingsRate), 20, "1,000 of 5,000, not the mean of three rates");
});

test("A ONE-OFF MONTH DOES NOT SET THE GAUGE", () => {
  /* Picture one closed month carrying a bonus-and-equity payout four
     times a salary, and the MEAN of three months would put a monthly surplus of
     several times the real one on the home screen, beside a savings rate made
     to look low by the same swollen income. The median is the month a reader
     would recognise as normal. */
  const bonus = [
    month("2026-08", 5_000, 1_800, 1_000, 1_200),
    month("2026-07", 5_000, 1_800, 1_000, 1_500),
    month("2026-06", 25_000, 1_800, 1_000, 900),
  ];
  const m = baseline(bonus, { today, sources: healthy }).metrics!;
  assert.equal(m.netIncome, 5_000, "the bonus month set the income");
  assert.equal(m.surplus, 1_000);
  assert.equal(Math.round(m.savingsRate), 20);
});

test("WITH NO CLOSED MONTH THERE ARE NO FIGURES, rather than the running month's", () => {
  const b = baseline([periods[0]!], { today, sources: healthy });
  assert.deepEqual(b.months, []);
  assert.equal(b.metrics, undefined);
});

test("a source that has never synced holds nothing back — it has no months to be short of", () => {
  const b = baseline(periods, { today, sources: [...healthy, { sourceId: "x", name: "X", lastSyncedAt: null, failing: false }] });
  assert.deepEqual(b.months, ["2026-09", "2026-08", "2026-07"]);
});

test("derived pseudo-periods are not months", () => {
  const avg = { ...month("average", 9_999, 1, 1, 1), derived: true } as Period;
  assert.ok(!baseline([avg, ...periods], { today, sources: healthy }).months.includes("average"));
});

test("A GAP IS A FAILING SOURCE OR ONE A WEEK WITHOUT A SYNC, and nothing healthier", () => {
  const now = at(today) * 1000;
  assert.deepEqual(dataGaps(broken, now), [{ name: "bunq", since: "2026-09-15", failing: true }]);
  const quiet = { sourceId: "t212", name: "Trading 212", lastSyncedAt: at("2026-09-20"), failing: false };
  assert.deepEqual(dataGaps([quiet], now), [{ name: "Trading 212", since: "2026-09-20", failing: false }]);
  const recent = { ...quiet, lastSyncedAt: at("2026-09-30") };
  assert.deepEqual(dataGaps([recent], now), [], `under ${STALE_DAYS} days is not a gap`);
});

test("A RUNWAY WITH NOTHING COMMITTED IS UNKNOWN, NOT ZERO MONTHS", async () => {
  /* `liquid / committed` with nothing committed was written as 0, so a
     six-figure balance read "covers 0.0 months — a gap of €0", flagged amber.
     Nothing to divide by is not an empty emergency fund. */
  const { emergencyRunway } = await import("@/lib/selectors");
  const data = {
    accounts: [{ id: "a", name: "Cash", kind: "checking", currency: "EUR", balance: 50_000, baseBalance: 50_000 }],
    holdings: [], properties: [], pensions: [], loans: [],
  } as never;
  const none = emergencyRunway(data, 0);
  assert.equal(none.months, undefined);
  assert.equal(none.ok, false, "unknown is not a pass either");
  assert.equal(emergencyRunway(data, 5_000).months, 10);
});

test("THE SPEND BARS HATCH ONLY WHAT IS STILL OPEN, not every imported month", async () => {
  /* `coverage` is partial for every month without a hand-built aggregate, so
     the chart hatched all of them and the hatching meant nothing. Given the
     newest closed month, only what comes after it is partial. */
  const { monthlyBars } = await import("@/lib/selectors");
  const b = baseline(periods, { today, sources: broken });
  const bars = monthlyBars(periods, b.closedThrough);
  assert.deepEqual(bars.filter((x) => x.partial).map((x) => x.month), ["2026-09", "2026-10"]);
  assert.ok(monthlyBars(periods).every((x) => x.partial), "without a baseline, the stored flag as before");
});

test("THE YEAR IS TOTALS OVER UP TO TWELVE CLOSED MONTHS, and counts the months anything was invested", () => {
  /* The score's flow checks read a year, not a typical month: a bonus that was
     saved is real saving, and the median that steadies a gauge would throw it
     away (the owner's decision). The same closed-month rule applies. */
  const y = baseline(periods, { today, sources: broken }).year!;
  assert.equal(y.months, 4, "Aug, Jul, Jun, May — September is short of bunq");
  assert.equal(y.income, 20_000);
  assert.equal(y.fixed, 7_200);
  assert.equal(y.variable, 4_600);
  assert.equal(y.invest, 4_000);
  assert.equal(y.investedMonths, 4);
  assert.equal(baseline([periods[0]!], { today, sources: healthy }).year, undefined);
});

/* ---------------------------------------------------------------------------
   A MONTH WITH NO INCOME HAS NO SAVINGS RATE, AND IS NOT A TYPICAL MONTH.

   Invented months: the newest closed month paid nothing (a sabbatical, a salary
   that lands on the first of the next month). Its zero income would drag the
   median income down and its rate would be printed as 0%.
--------------------------------------------------------------------------- */

test("A CLOSED MONTH WITH NO INCOME IS LEFT OUT OF THE TYPICAL MONTH", () => {
  const ps = [
    month("2026-09", 0, 900, 0, 300),
    month("2026-08", 5_000, 1_800, 1_000, 1_200),
    month("2026-07", 5_000, 1_800, 1_000, 1_500),
    month("2026-06", 5_000, 1_800, 1_000, 900),
  ];
  const b = baseline(ps, { today: "2026-10-03", sources: healthy });
  assert.deepEqual(b.months, ["2026-08", "2026-07", "2026-06"], "the unpaid month is not one of the three");
  assert.equal(b.metrics?.netIncome, 5_000, "the median income was not dragged to nothing");
  assert.equal(b.metrics?.savingsRate, 20);
  assert.equal(b.metrics?.savingsWithheld, undefined);
  assert.equal(b.closedThrough, "2026-09", "what is closed is a fact about the sync, not about the pay");
});

test("WHEN NO CLOSED MONTH HAD INCOME THE RATE IS WITHHELD, never 0%", () => {
  const ps = [month("2026-09", 0, 900, 0, 300), month("2026-08", 0, 900, 0, 300)];
  const b = baseline(ps, { today: "2026-10-03", sources: healthy });
  assert.deepEqual(b.months, ["2026-09", "2026-08"]);
  assert.match(b.metrics?.savingsWithheld ?? "", /no income landed/);
});

test("THE YEAR'S TOTALS CARRY THE NET SALES OF THE MONTHS IT COVERS, and only then", () => {
  const withSale = { ...month("2026-08", 5_000, 1_800, 0, 1_200), netSales: 400 } as Period;
  const b = baseline([withSale, month("2026-07", 5_000, 1_800, 1_000, 1_500)], { today: "2026-10-03", sources: healthy });
  assert.equal(b.year?.netSales, 400);
  const none = baseline([month("2026-07", 5_000, 1_800, 1_000, 1_500)], { today: "2026-10-03", sources: healthy });
  assert.equal(none.year?.netSales, undefined);
});
