import assert from "node:assert/strict";
import { test } from "node:test";
import { planGoals, type GoalInput } from "@/lib/goals/plan";

/** The figure, or fail loudly. Keeps every assertion below about arithmetic. */
const amount = (r: { amount: number } | { withheld: string }) => {
  assert.ok("amount" in r, `expected a figure, got: ${JSON.stringify(r)}`);
  return r.amount;
};
const perMonth = (f: { perMonth: number; months: number } | { withheld: string }) => {
  assert.ok("perMonth" in f, `expected a monthly figure, got: ${JSON.stringify(f)}`);
  return f;
};
const why = (x: { withheld: string } | object) => {
  assert.ok("withheld" in x, `expected a withheld reason, got: ${JSON.stringify(x)}`);
  return (x as { withheld: string }).withheld;
};

/* ---------------------------------------------------------------------------
   What a Goal still needs, and what that costs a month.

   THE FAILURES HERE ARE ARITHMETIC ONES THAT LOOK FINE. A target date already
   past divides by a negative number of months and produces a negative monthly
   figure — which renders as a plausible-looking credit. A date inside the
   current month divides by zero and produces Infinity, which renders as "€∞" or,
   worse, as a rounded number nobody questions. Both are the shape this app keeps
   having to design against: a wrong figure that reads as a right one.

   AND `requiredFunding` IS WITHHELD RATHER THAN ZEROED wherever it cannot be
   computed, for the same reason progress is. Zero here would mean "this needs
   nothing from you", which is a claim, and it is the opposite of the truth for
   an overdue goal.

   TODAY IS A PARAMETER. The function has no clock of its own, so every case
   below is a literal and none of them rots.
--------------------------------------------------------------------------- */

const TODAY = "2026-08-24";

const eur = (id: string, name: string, balance: number) => ({
  id, name, currency: "EUR", balance, baseBalance: balance,
});

const goal = (over: Partial<GoalInput> = {}): GoalInput => ({
  id: "g1", name: "New roof", target: 10_000, targetDate: "2027-08-24",
  funding: [eur("a1", "Savings", 4_000)], ...over,
});

const read = (over: Partial<GoalInput> = {}, today = TODAY) =>
  planGoals([goal(over)], today).goals[0]!;

test("a Goal states the distance still to go", () => {
  assert.equal(amount(read().remaining), 6_000);
});

test("REQUIRED FUNDING IS THE DISTANCE OVER THE MONTHS LEFT", () => {
  /* Twelve months to the day, 6,000 to go. */
  const g = read();

  assert.deepEqual(perMonth(g.funding), { perMonth: 500, months: 12 });
});

test("A TARGET DATE ALREADY PAST SAYS SO, rather than reporting a negative monthly figure", () => {
  /* Dividing by a negative month count yields a negative "required funding",
     which renders as a credit — a number that looks like good news. */
  const g = read({ targetDate: "2026-01-01" });

  assert.equal(g.overdue, true);
  assert.equal(amount(g.remaining), 6_000, "the distance is still real and worth stating");
  assert.match(why(g.funding), /passed/i);
});

test("A DATE INSIDE THIS MONTH ASKS FOR THE WHOLE REMAINDER, not Infinity", () => {
  /* Zero whole months left divides by zero. The honest answer is not a monthly
     rate at all — it is the whole distance, due now. */
  const g = read({ targetDate: "2026-09-01" });

  assert.deepEqual(perMonth(g.funding), { perMonth: 6_000, months: 1 });
  assert.ok(Number.isFinite(perMonth(g.funding).perMonth), "the figure was not finite");
});

test("a Goal due today is not overdue, and asks for what is left", () => {
  const g = read({ targetDate: TODAY });

  assert.equal(g.overdue, false, "the last day is still a day you can pay on");
  assert.equal(perMonth(g.funding).perMonth, 6_000);
});

test("AN OPEN-ENDED GOAL WITHHOLDS ITS MONTHLY FIGURE AND SAYS WHY", () => {
  /* Distance is knowable without a date; a rate is not. */
  const g = read({ targetDate: undefined });

  assert.equal(amount(g.remaining), 6_000);
  assert.match(why(g.funding), /no target date/i);
});

test("A GOAL ALREADY MET STOPS ASKING FOR MONEY", () => {
  const g = read({ target: 3_000 });

  assert.equal(g.met, true);
  assert.equal(amount(g.remaining), 0, "a met goal reported a negative distance");
  assert.match(why(g.funding), /target reached/i);
});

test("a Goal met but past its date is met, not overdue", () => {
  /* Reaching the target late is still reaching it. Reporting both would put a
     warning on a goal that has nothing left to do. */
  const g = read({ target: 3_000, targetDate: "2026-01-01" });

  assert.equal(g.met, true);
  assert.equal(g.overdue, false);
  assert.match(why(g.funding), /target reached/i);
});

test("a Goal whose progress cannot be stated cannot state a distance either", () => {
  /* Withheld progress means the distance is unknown too — subtracting from an
     unknown gives an unknown, and 10,000 "still to go" would be a claim that the
     reader has saved nothing. */
  const g = read({ funding: [] });

  assert.equal(g.progress, null);
  assert.match(why(g.remaining), /not known/i);
  assert.match(why(g.funding), /not known/i);
});

test("the monthly figure is not rounded away — a long horizon still asks for something", () => {
  /* 6,000 over 30 years is 16.67 a month. Flooring the months or rounding the
     result to a whole number of euros are both ways to turn a real commitment
     into zero. */
  const g = read({ targetDate: "2056-08-24" });

  const f = perMonth(g.funding);
  assert.equal(f.months, 360);
  assert.ok(f.perMonth > 16 && f.perMonth < 17);
});

test("months are counted by the calendar, not by dividing days", () => {
  /* 365/30 is 12.17, which would make the monthly figure quietly too small. */
  const g = read({ targetDate: "2027-02-24" });

  assert.deepEqual(perMonth(g.funding), { perMonth: 1_000, months: 6 });
});

test("MONTH-END CLAMPING IS COUNTED RIGHT — 31 January to 28 February is one payment", () => {
  /* `addMonths` clamps into a shorter month rather than overflowing, so a naive
     count can read the end of February as being two months out and halve the
     figure. Untested until the review asked for it. */
  const jan31 = (until: string) => perMonth(read({ targetDate: until }, "2026-01-31").funding);

  assert.equal(jan31("2026-02-28").months, 1);
  assert.equal(jan31("2026-03-01").months, 2, "the day after is a second payment");
  assert.equal(jan31("2026-03-31").months, 2);
});

test("a date one day out is one payment, not none", () => {
  assert.equal(perMonth(read({ targetDate: "2026-08-25" }).funding).months, 1);
});

test("THE PART-MONTH AT THE END IS STILL A PAYMENT", () => {
  /* Eleven whole months and three weeks is twelve payments. Flooring would
     spread the money over a period that ends before the date does, and the
     reader would arrive short. */
  assert.equal(perMonth(read({ targetDate: "2027-08-14" }).funding).months, 12);
  assert.equal(perMonth(read({ targetDate: "2027-08-24" }).funding).months, 12);
  assert.equal(perMonth(read({ targetDate: "2027-08-25" }).funding).months, 13);
});
