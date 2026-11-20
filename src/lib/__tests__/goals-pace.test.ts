import assert from "node:assert/strict";
import { test } from "node:test";
import { planGoals, type GoalInput } from "@/lib/goals/plan";
import { PACE_WINDOW_MONTHS, type PaceCredit } from "@/lib/goals/pace";

/* ---------------------------------------------------------------------------
   Pace: what has actually been arriving in a Goal's Funding source.

   THE FAILURE THIS FILE GUARDS IS A WINDFALL READ AS A HABIT. One €6,000 credit
   inside six months is €1,000 a month on paper, and a reader who sees "€1,000 a
   month" believes they are saving at that rate. So the cases that matter are the
   ones where two histories with the SAME total must read differently: a standing
   transfer and a single large credit.

   THE OTHER FAILURE IS A CONFIDENT ZERO. A source nothing arrived in has no
   Pace, and says so, because "€0 a month" is a measurement and an empty window
   is the absence of one.

   TODAY IS A PARAMETER, so the window is a literal and nothing here rots.
--------------------------------------------------------------------------- */

const TODAY = "2026-08-24";
const eur = (id: string, name: string, balance: number) => ({
  id, name, currency: "EUR", balance, baseBalance: balance,
});

const credit = (date: string, amount: number, over: Partial<PaceCredit> = {}): PaceCredit => ({
  accountId: "a1", date, amount, currency: "EUR", baseAmount: amount,
  counterparty: null, description: "Credit", peerAccountId: null, ...over,
});

const goal = (credits: PaceCredit[], over: Partial<GoalInput> = {}): GoalInput => ({
  id: "g1", name: "New roof", target: 10_000, targetDate: "2027-08-24",
  funding: [eur("a1", "Savings", 4_000)], credits, ...over,
});

const pace = (credits: PaceCredit[], over: Partial<GoalInput> = {}) =>
  planGoals([goal(credits, over)], TODAY).goals[0]!.pace;

const figure = (p: ReturnType<typeof pace>) => {
  assert.ok(!("withheld" in p), `expected a figure, got: ${JSON.stringify(p)}`);
  return p;
};
const why = (p: ReturnType<typeof pace>) => {
  assert.ok("withheld" in p, `expected a withheld reason, got: ${JSON.stringify(p)}`);
  return p.withheld;
};

const standing = (amount: number, day = "05") => [
  credit(`2026-03-${day}`, amount, { counterparty: "Own current account" }),
  credit(`2026-04-${day}`, amount, { counterparty: "Own current account" }),
  credit(`2026-05-${day}`, amount, { counterparty: "Own current account" }),
  credit(`2026-06-${day}`, amount, { counterparty: "Own current account" }),
  credit(`2026-07-${day}`, amount, { counterparty: "Own current account" }),
  credit(`2026-08-${day}`, amount, { counterparty: "Own current account" }),
];

test("THE WINDOW IS STATED WITH THE FIGURE, as dates and a month count", () => {
  const p = figure(pace(standing(500)));

  assert.deepEqual(p.window, { from: "2026-02-24", to: TODAY, months: PACE_WINDOW_MONTHS });
});

test("a standing transfer is a monthly pace", () => {
  const p = figure(pace(standing(500)));

  assert.equal(p.total, 3_000);
  assert.equal(p.perMonth, 500);
  assert.equal(p.standing.perMonth, 500);
  assert.equal(p.irregular.total, 0);
  assert.equal(p.lumpy, false);
});

test("A SINGLE LARGE CREDIT IS NOT A STANDING TRANSFER, though the totals match", () => {
  const windfall = pace([credit("2026-06-15", 3_000, { counterparty: "Estate of A. Person" })]);
  const habit = pace(standing(500));

  const w = figure(windfall);
  const h = figure(habit);

  /* The same money in the window... */
  assert.equal(w.total, h.total);
  /* ...and opposite readings of it. */
  assert.equal(w.standing.perMonth, 0, "a one-off was read as a standing transfer");
  assert.equal(w.irregular.total, 3_000);
  assert.equal(w.irregular.count, 1);
  assert.deepEqual(w.irregular.largest, { date: "2026-06-15", amount: 3_000 });
  assert.equal(w.lumpy, true);
  assert.equal(h.lumpy, false);
});

test("a windfall on top of a standing transfer leaves the standing figure alone", () => {
  const p = figure(pace([...standing(500), credit("2026-07-20", 9_000, { counterparty: "Bonus" })]));

  assert.equal(p.standing.perMonth, 500);
  assert.equal(p.irregular.total, 9_000);
  assert.equal(p.perMonth, (3_000 + 9_000) / PACE_WINDOW_MONTHS);
  assert.equal(p.lumpy, true, "a windfall four times the standing money did not flag");
});

test("two credits in one month from one payer are not a standing transfer", () => {
  const p = figure(pace([
    credit("2026-07-02", 400, { counterparty: "Friend" }),
    credit("2026-07-20", 400, { counterparty: "Friend" }),
    credit("2026-08-02", 400, { counterparty: "Friend" }),
  ]));

  assert.equal(p.standing.perMonth, 0, "three credits in two months counted as standing");
});

test("MONEY FROM OUTSIDE THE READER'S OWN ACCOUNTS COUNTS: salary paid straight to savings", () => {
  const salary = [3, 4, 5, 6, 7].map((m) =>
    credit(`2026-0${m}-28`, 1_200, {
      counterparty: "ACME GmbH", peerAccountId: null,
    }));
  const p = figure(pace(salary));

  assert.ok(p.perMonth > 0);
  assert.equal(p.total, 6_000);
});

test("an internal transfer counts the same as an external credit", () => {
  const p = figure(pace([
    credit("2026-05-01", 300, { peerAccountId: "current" }),
    credit("2026-06-01", 300, { peerAccountId: "current" }),
    credit("2026-07-01", 300, { peerAccountId: "current" }),
  ]));

  assert.equal(p.total, 900);
  assert.equal(p.standing.perMonth, 150);
});

test("NO CREDITS IN THE WINDOW IS A STATED REASON, not a zero", () => {
  const reason = why(pace([]));

  assert.match(reason, /nothing arrived/);
  assert.match(reason, /last 6 months/, "the reason did not name the window it looked in");
  assert.doesNotMatch(reason, /\d{4}-\d{2}-\d{2}/, "a raw date in prose cannot follow the reader's format");
});

test("credits outside the window do not count, and leave it empty", () => {
  const p = pace([credit("2026-02-24", 800), credit("2025-12-01", 800)]);

  /* The window is (from, to]: the day six months ago is outside it. */
  assert.match(why(p), /nothing arrived/);
});

test("the last day of the window counts", () => {
  const p = figure(pace([credit(TODAY, 600)]));

  assert.equal(p.total, 600);
});

test("a credit dated after today is not arrival yet", () => {
  assert.match(why(pace([credit("2026-09-01", 600)])), /nothing arrived/);
});

test("credits into an account that is not a Funding source are ignored", () => {
  const p = pace([credit("2026-07-01", 999, { accountId: "someone-else" })]);

  assert.match(why(p), /nothing arrived/);
});

test("NO FUNDING SOURCE: there is nothing to read arrivals from, and it says so", () => {
  const p = pace([], { funding: [] });

  assert.match(why(p), /funding source/);
});

test("a credit with no exchange rate is left out, counted, and never taken at par", () => {
  const p = figure(pace([
    credit("2026-07-01", 600),
    credit("2026-07-02", 5_000, { currency: "BRL", baseAmount: null }),
  ]));

  assert.equal(p.total, 600, "an unconvertible credit was added at par");
  assert.equal(p.unconverted, 1);
});

test("every credit unconvertible: withheld, with the currency named", () => {
  const p = pace([credit("2026-07-02", 5_000, { currency: "BRL", baseAmount: null })]);

  assert.match(why(p), /BRL/);
});

test("a goal given no credits at all says Pace was not read, rather than that nothing arrived", () => {
  const g = planGoals([{ ...goal([]), credits: undefined }], TODAY).goals[0]!;

  assert.ok("withheld" in g.pace);
  assert.doesNotMatch(g.pace.withheld, /nothing arrived/);
});

test("PACE IS NOT A DIFFERENCE OF BALANCES: moving the balance moves nothing", () => {
  const credits = standing(500);
  const low = figure(pace(credits, { funding: [eur("a1", "Savings", 1_000)] }));
  const high = figure(pace(credits, { funding: [eur("a1", "Savings", 90_000)] }));

  assert.deepEqual(low, high);
});

test("a stream is told apart by payer, so two payers do not merge into one standing transfer", () => {
  const p = figure(pace([
    credit("2026-05-05", 500, { counterparty: "Alice" }),
    credit("2026-06-05", 500, { counterparty: "Bob" }),
    credit("2026-07-05", 500, { counterparty: "Carol" }),
  ]));

  assert.equal(p.standing.perMonth, 0);
  assert.equal(p.irregular.count, 3);
});

test("a payer is matched ignoring case and surrounding space", () => {
  const p = figure(pace([
    credit("2026-05-05", 500, { counterparty: "Own Account" }),
    credit("2026-06-05", 500, { counterparty: " own account " }),
    credit("2026-07-05", 500, { counterparty: "OWN ACCOUNT" }),
  ]));

  assert.equal(p.standing.perMonth, 250);
});

test("A TRANSFER BETWEEN THE GOAL'S OWN FUNDING ACCOUNTS IS NOT ARRIVING", () => {
  const funding = [eur("a1", "Savings", 2_000), eur("a2", "Pot", 2_000)];
  const base = standing(500);
  const reshuffle = [
    credit("2026-06-10", 800, { accountId: "a2", peerAccountId: "a1" }),
    credit("2026-06-10", 800, { accountId: "a1", peerAccountId: "a2" }),
  ];

  const without = figure(pace(base, { funding }));
  const withIt = figure(pace([...base, ...reshuffle], { funding }));

  assert.deepEqual(withIt, without, "a reshuffle inside the Goal moved its Pace");
});

test("a transfer in from an account OUTSIDE the funding set still counts", () => {
  const p = figure(pace([credit("2026-06-10", 800, { peerAccountId: "current" })]));

  assert.equal(p.total, 800);
});

/* ---------------------------------------------------------------------------
   A SOURCE YOUNGER THAN THE WINDOW is divided by its own age, not by six months.
--------------------------------------------------------------------------- */

test("A NEW ACCOUNT IS NOT DIVIDED BY SIX: the window starts at its first transaction", () => {
  // First transaction 2026-06-24: the window is (06-23, 08-24], 62 days = 2.04 months.
  const p = figure(pace([credit("2026-07-01", 2_000)], { firstTransaction: "2026-06-24" }));

  assert.equal(p.window.from, "2026-06-23");
  assert.equal(p.window.firstTransaction, "2026-06-24");
  assert.ok(Math.abs(p.window.months - 62 / (365.2425 / 12)) < 1e-9, `months ${p.window.months}`);
  assert.ok(Math.abs(p.perMonth - 2_000 / p.window.months) < 1e-9);
  assert.ok(p.perMonth > 900, `${p.perMonth} a month looks like it was still divided by six`);
});

test("a source older than the window keeps the six months, unchanged", () => {
  const p = figure(pace(standing(500), { firstTransaction: "2025-01-01" }));
  assert.deepEqual(p.window, { from: "2026-02-24", to: TODAY, months: PACE_WINDOW_MONTHS });
  assert.equal(p.perMonth, 500);
});

test("a first transaction not read leaves the window as it was", () => {
  const p = figure(pace(standing(500), { firstTransaction: null }));
  assert.equal(p.window.months, PACE_WINDOW_MONTHS);
  assert.equal(p.window.firstTransaction, undefined);
});

test("a history under a month long has no monthly pace, and says why", () => {
  const p = pace([credit("2026-08-10", 2_000)], { firstTransaction: "2026-08-05" });
  assert.match(why(p), /under a month/);
  assert.equal(p.window.firstTransaction, "2026-08-05", "the window it looked in is still stated");
});
