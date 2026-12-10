import assert from "node:assert/strict";
import { test } from "node:test";
import { leftOver } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   LEFT OVER (GLOSSARY.md): money in, less what was spent and what was invested,
   over a window of Closed months. One function, because the Overview leads with
   it and the Cashflow Sankey reads it too (#117): two surfaces that each
   subtracted for themselves could print two different figures under one name.

   The inputs are the window's TOTALS and the number of Closed months they span;
   the answer is a typical month's figure, which is what the page leads with, and
   the window's whole. Worked by hand, never by repeating the function's own
   subtraction.
--------------------------------------------------------------------------- */

test("AN EMPTY WINDOW HAS NO LEFT OVER, and says so instead of printing zero", () => {
  const r = leftOver({ months: 0, moneyIn: 0, spent: 0, invested: 0 });
  assert.equal(r.kind, "withheld");
  /* The reason names the condition, not the absence (AGENTS.md § A figure that
     is not there says why). */
  assert.match(r.kind === "withheld" ? r.reason : "", /no month has closed/);
});

test("A SINGLE CLOSED MONTH IS ITS OWN TYPICAL MONTH and its own whole", () => {
  const r = leftOver({ months: 1, moneyIn: 5_000, spent: 3_000, invested: 1_000 });
  assert.ok(r.kind === "known");
  assert.equal(r.perMonth, 1_000);
  assert.equal(r.total, 1_000);
  assert.equal(r.months, 1);
  /* A share of money in, as a percentage: 1,000 of 5,000. */
  assert.equal(r.share, 20);
});

test("A WINDOW OF SEVERAL MONTHS IS AVERAGED, and its total is the whole of it", () => {
  /* Twelve months: 60,000 in, 36,000 spent, 12,000 invested leaves 12,000, which
     is 1,000 in a typical month. */
  const r = leftOver({ months: 12, moneyIn: 60_000, spent: 36_000, invested: 12_000 });
  assert.ok(r.kind === "known");
  assert.equal(r.perMonth, 1_000);
  assert.equal(r.total, 12_000);
});

test("INVESTING LARGER THAN WHAT REMAINED LEAVES A NEGATIVE, never a clamp to zero", () => {
  /* 4,000 in, 3,000 spent leaves 1,000; investing 1,500 goes 500 past it. The
     money came from somewhere already held, and a floor of zero would hide it. */
  const r = leftOver({ months: 1, moneyIn: 4_000, spent: 3_000, invested: 1_500 });
  assert.ok(r.kind === "known");
  assert.equal(r.perMonth, -500);
  assert.equal(r.total, -500);
  assert.equal(r.share, -12.5);
});

test("NO MONEY IN LEAVES AN AMOUNT BUT NO SHARE: a share of nothing is not zero", () => {
  const r = leftOver({ months: 2, moneyIn: 0, spent: 800, invested: 0 });
  assert.ok(r.kind === "known");
  assert.equal(r.perMonth, -400);
  assert.equal(r.share, undefined);
});

test("NEVER A NEGATIVE ZERO", () => {
  const r = leftOver({ months: 1, moneyIn: 100, spent: 100, invested: 0 });
  assert.ok(r.kind === "known");
  assert.ok(Object.is(r.perMonth, 0));
  assert.ok(Object.is(r.total, 0));
});
