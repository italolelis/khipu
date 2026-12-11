import assert from "node:assert/strict";
import { test } from "node:test";
import { baseline } from "@/lib/baseline";
import { PACE_MIN_DAY, paceOf, pickMonth } from "@/lib/cashflow-month";
import { financeSchema } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Which month Cashflow opens on, and the one line of pace for the month still
   running (ADR-0038).

   PURE, SO THE CLAIM "ON ANY DAY OF THE CURRENT MONTH" IS TESTED WITH A CLOCK
   THE TEST OWNS. `baseline()` takes `today` as an argument, which is what lets
   the last case below walk the calendar: a page that opens on the closed month
   on the 1st and on the 31st is a claim about a loop, and a loop is cheap here.
--------------------------------------------------------------------------- */

const ids = ["2026-12", "2026-11", "2026-10"];

test("with no month in the URL, the page opens on the last CLOSED month, not the newest", () => {
  assert.equal(pickMonth(ids, undefined, "2026-11"), "2026-11");
});

test("a month the URL names is honoured, including the one still running", () => {
  assert.equal(pickMonth(ids, "2026-12", "2026-11"), "2026-12");
  assert.equal(pickMonth(ids, "2026-10", "2026-11"), "2026-10");
});

test("a month that does not exist lands on the closed month, never on a partial one", () => {
  assert.equal(pickMonth(ids, "1999-01", "2026-11"), "2026-11");
  assert.equal(pickMonth(ids, "not-a-month", "2026-11"), "2026-11");
});

test("a closed month with no row of its own falls to the newest month that has one", () => {
  /* `closedThrough` is a fact about the calendar and the syncs; the rollup may
     hold no row for it (a quiet month of a new account). Asking for a month
     that is not there would be an empty page, so the newest that is wins. */
  assert.equal(pickMonth(["2026-12", "2026-09"], undefined, "2026-11"), "2026-09");
});

test("with nothing closed yet there is no closed month to prefer, so the newest it is", () => {
  assert.equal(pickMonth(["2026-12"], undefined, undefined), "2026-12");
  assert.equal(pickMonth([], undefined, undefined), undefined);
});

test("EVERY DAY OF THE CURRENT MONTH OPENS ON LAST MONTH, whatever the clock says", () => {
  const month = (id: string) => ({
    id, label: id, shortLabel: id, netIncome: 1, income: [], derived: false,
    lines: [{ category: "Rent", categoryId: "c1", amount: 1, bucket: "fixed" }],
  });
  const periods = financeSchema.parse({
    meta: {}, periods: ["2026-12", "2026-11", "2026-10"].map(month),
  }).periods;
  for (let day = 1; day <= 31; day++) {
    const today = `2026-12-${String(day).padStart(2, "0")}`;
    const b = baseline(periods, { today, sources: [] });
    assert.equal(
      pickMonth(ids, undefined, b.closedThrough), "2026-11",
      `on ${today} Cashflow opened on a month that had not ended`,
    );
  }
});

/* ------------------------------- the pace line ----------------------------- */

const open = { id: "2026-12", label: "December 2026", soFar: 656 };

test("pace is day-of-month arithmetic over the month still running", () => {
  const p = paceOf({ today: "2026-12-10", open, typical: 1_166 });
  assert.ok(p);
  assert.equal(p.day, 10);
  assert.equal(p.daysInMonth, 31);
  assert.equal(p.soFar, 656);
  assert.equal(p.typical, 1_166);
  assert.ok(p.projected !== undefined);
  assert.ok(Math.abs(p.projected - (656 / 10) * 31) < 1e-9);
});

test("PACE IS WITHHELD UNTIL THERE ARE DAYS ENOUGH TO EXTRAPOLATE", () => {
  /* Three days of spending scaled to a month is the partial-month mistake in a
     new coat: the rent and the annual premium land on the 1st and the 2nd. */
  const early = paceOf({ today: `2026-12-0${PACE_MIN_DAY - 1}`, open, typical: 1_166 });
  assert.ok(early);
  assert.equal(early.projected, undefined);
  assert.equal(early.soFar, 656, "what was spent so far is a fact and still stands");
  assert.ok(paceOf({ today: `2026-12-0${PACE_MIN_DAY}`, open, typical: 1_166 })?.projected !== undefined);
});

test("no typical month means no comparison, and the projection is still stated", () => {
  const p = paceOf({ today: "2026-12-20", open, typical: undefined });
  assert.ok(p);
  assert.equal(p.typical, undefined);
  assert.ok(p.projected !== undefined);
});

test("February is counted as the month it is", () => {
  const p = paceOf({ today: "2028-02-14", open: { id: "2028-02", label: "February 2028", soFar: 290 }, typical: undefined });
  assert.equal(p?.daysInMonth, 29);
});

test("there is no pace for a month that is not the one running", () => {
  /* A month an offline source holds open has ended; "by day 10" would be a lie. */
  assert.equal(paceOf({ today: "2027-01-10", open, typical: 1_166 }), undefined);
  assert.equal(paceOf({ today: "2026-12-10", open: undefined, typical: 1_166 }), undefined);
});
