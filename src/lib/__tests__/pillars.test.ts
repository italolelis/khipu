import assert from "node:assert/strict";
import { test } from "node:test";
import { asPrinted, moneyFlow, monthPace, PACE_FROM_DAY } from "@/lib/pillars";
import { FIXED_FULL_AT, VARIABLE_FULL_AT } from "@/lib/health-score";

/* ---------------------------------------------------------------------------
   The cockpit's gauges, judged.

   THE WORDS ARE THE FINANCIAL HEALTH NETWORK'S — Healthy, Coping, Vulnerable —
   because a status a reader can look up is better than one this app invented.
   The lines between them are each gauge's own, named where they are set, and
   every one is a default from the reader's preferences or a published rule of
   thumb, never a judgement made up here.
--------------------------------------------------------------------------- */

test("THE MONTH'S PACE IS DISCRETIONARY SPEND, projected only once the month has said something", () => {
  /* Fixed costs land on the first — rent, insurance — so a whole-spend pace on
     the 3rd reads as wildly over. Only the discretionary part is paced, and
     not before `PACE_FROM_DAY`, when one weekend is still the whole sample. */
  const early = monthPace({ spentVariable: 400, day: 3, days: 31, typicalVariable: 3_100 });
  assert.equal(early.projected, undefined);
  const mid = monthPace({ spentVariable: 1_500, day: 15, days: 30, typicalVariable: 2_400 });
  assert.equal(mid.projected, 3_000);
  assert.equal(mid.verdict, "over");
  assert.equal(monthPace({ spentVariable: 1_000, day: 15, days: 30, typicalVariable: 2_400 }).verdict, "under");
  assert.equal(monthPace({ spentVariable: 1_220, day: 15, days: 30, typicalVariable: 2_400 }).verdict, "on");
  assert.ok(PACE_FROM_DAY > 3);
});

/* ---------------------------------------------------------------------------
   THE MONEY FLOW: where a month's income goes, as one equation the reader can
   check by subtracting — in, less spent, less invested, is what is left. Read
   over the same closed months the score's Monthly flow checks read, against the
   same lines, so a tile and the points it explains cannot disagree.
--------------------------------------------------------------------------- */

const year = (over: Partial<Parameters<typeof moneyFlow>[0] & object> = {}) => ({
  months: 12, ids: [], income: 72_000, fixed: 21_600, variable: 7_200, invest: 14_400, investedMonths: 12, ...over,
});

test("THE EQUATION HOLDS: in, less spent, less invested, is what is left — a month, over the closed months", () => {
  const f = moneyFlow(year(), 20);
  assert.equal(f.kind, "known");
  if (f.kind !== "known") return;
  assert.equal(f.months, 12);
  assert.equal(f.income, 6_000);
  assert.equal(f.fixed.amount, 1_800);
  assert.equal(f.dayToDay.amount, 600);
  assert.equal(f.spent.amount, 2_400);
  assert.equal(f.invested.amount, 1_200);
  assert.equal(f.left.amount, 6_000 - 2_400 - 1_200);
  assert.equal(f.income - f.spent.amount - f.invested.amount, f.left.amount);
  assert.equal(f.spent.share, 40);
  assert.equal(f.invested.share, 20);
  assert.equal(f.left.share, 40);
});

test("EACH SHARE IS JUDGED BY THE SCORE'S OWN LINE, and the reader's target for investing", () => {
  /* 39,600 of 72,000 is 55% fixed, over the 50% line; 24,000 is a third on
     day-to-day, over 30%; 7,200 is 10% invested against a 25% target. */
  const f = moneyFlow(year({ fixed: 39_600, variable: 24_000, invest: 7_200 }), 25);
  assert.equal(f.kind, "known");
  if (f.kind !== "known") return;
  assert.equal(f.fixed.limit, FIXED_FULL_AT * 100);
  assert.equal(f.dayToDay.limit, VARIABLE_FULL_AT * 100);
  assert.equal(f.fixed.within, false);
  assert.equal(f.dayToDay.within, false);
  assert.equal(f.invested.target, 25);
  assert.equal(f.invested.met, false);
  /* AND WHAT CLOSING EACH WOULD TAKE, a month: 3,300 fixed against a 3,000
     line, 2,000 day-to-day against 1,800, and 600 invested against 1,500. */
  assert.equal(Math.round(f.fixed.over), 300);
  assert.equal(Math.round(f.dayToDay.over), 200);
  assert.equal(Math.round(f.invested.short), 900);

  const ok = moneyFlow(year(), 20);
  assert.equal(ok.kind, "known");
  if (ok.kind !== "known") return;
  assert.equal(ok.fixed.within, true, "30% fixed is within 50%");
  assert.equal(ok.dayToDay.within, true, "10% day-to-day is within 30%");
  assert.equal(ok.invested.met, true, "20% invested meets a 20% target");
  assert.ok(Object.is(ok.fixed.over, 0) && Object.is(ok.dayToDay.over, 0) && Object.is(ok.invested.short, 0),
    "a line kept costs nothing to close, and is not a negative amount");
});

test("MORE OUT THAN IN IS A NEGATIVE LEFT OVER, said as one rather than hidden as zero", () => {
  const f = moneyFlow(year({ fixed: 48_000, variable: 24_000, invest: 12_000 }), 20);
  assert.equal(f.kind, "known");
  if (f.kind !== "known") return;
  assert.equal(f.left.amount, -1_000);
  assert.ok(f.left.share < 0);
});

test("NO CLOSED MONTH, OR NO INCOME IN THEM, WITHHOLDS THE WHOLE FLOW WITH THE REASON", () => {
  const none = moneyFlow(undefined, 20);
  assert.equal(none.kind, "withheld");
  if (none.kind === "withheld") assert.match(none.reason, /no month has closed/);
  const empty = moneyFlow(year({ months: 0 }), 20);
  assert.equal(empty.kind, "withheld");
  const broke = moneyFlow(year({ income: 0 }), 20);
  assert.equal(broke.kind, "withheld");
  if (broke.kind === "withheld") assert.match(broke.reason, /no income/);
  for (const f of [none, empty, broke]) assert.doesNotMatch(JSON.stringify(f), /NaN|Infinity|null/);
});

test("A LEFT OVER OF EXACTLY NOTHING IS ZERO, NOT NEGATIVE ZERO", () => {
  const f = moneyFlow(year({ fixed: 36_000, variable: 21_600, invest: 14_400 }), 20);
  assert.equal(f.kind, "known");
  if (f.kind === "known") assert.ok(Object.is(f.left.amount, 0) && Object.is(f.left.share, 0));
});

test("AS PRINTED, THE TILES SUBTRACT EXACTLY: left over takes the rounding, never the judged three", () => {
  /* A third each: rounded one by one, 33% + 33% + 33% is not the whole of anything. */
  const thirds = moneyFlow(year({ months: 1, income: 300, fixed: 100, variable: 0, invest: 100 }), 20);
  assert.equal(thirds.kind, "known");
  if (thirds.kind !== "known") return;
  const t = asPrinted(thirds);
  assert.deepEqual([t.spentShare, t.investedShare, t.leftShare], [33, 33, 34]);

  /* Over three months: 333.33 in, 166.67 spent, 66.67 invested, 100 left. Each
     rounded alone, 333 − 167 − 67 is 99, and the page would print 100. */
  const odd = moneyFlow(year({ months: 3, income: 1_000, fixed: 500, variable: 0, invest: 200 }), 20);
  assert.equal(odd.kind, "known");
  if (odd.kind !== "known") return;
  const m = asPrinted(odd);
  assert.deepEqual([m.income, m.spent, m.invested], [333, 167, 67], "the judged three at their own nearest");
  assert.equal(m.left, m.income - m.spent - m.invested);
  assert.equal(m.left, 99);

  const over = moneyFlow(year({ fixed: 48_000, variable: 24_000, invest: 12_000 }), 20);
  if (over.kind === "known") {
    const o = asPrinted(over);
    assert.equal(o.left, -1_000, "a negative remainder survives");
    assert.equal(o.spentShare + o.investedShare + o.leftShare, 100);
  }
});

test("AS PRINTED, THE GAPS TO EACH LINE ARE WHOLE UNITS TOO", () => {
  const f = moneyFlow(year({ months: 3, income: 1_000, fixed: 700, variable: 400, invest: 10 }), 20);
  assert.equal(f.kind, "known");
  if (f.kind !== "known") return;
  assert.ok(![f.fixed.over, f.dayToDay.over, f.invested.short].some(Number.isInteger), "precondition: each carries cents");
  const p = asPrinted(f);
  assert.deepEqual([p.fixedOver, p.dayToDayOver, p.investedShort],
    [f.fixed.over, f.dayToDay.over, f.invested.short].map(Math.round));
});
