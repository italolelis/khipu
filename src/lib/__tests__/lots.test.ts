import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLots, DISPOSAL_ORDER, ledgerOverHolding, type LotTrade } from "@/lib/lots";

/* ---------------------------------------------------------------------------
   Which coins did I sell?

   A position carries one cost figure today, which answers "what did this cost
   me" and cannot answer that question — and every disposal and every holding
   period rests on the answer. So acquisitions are kept as LOTS, and a disposal
   consumes them in a stated order.

   THE ORDER IS THE WHOLE RISK. FIFO, LIFO and highest-cost-first all produce a
   different gain for the same trades, all of them plausible, and the difference
   is invisible once chosen: nothing on screen would betray a portfolio that
   silently switched. So the order is named, it is one order rather than a
   preference, and it is asserted here rather than left as whatever the sort
   happened to do.

   Tested against literal trade sequences with no database, which is the seam
   the ticket named — every failure in this file is arithmetic over a list.
--------------------------------------------------------------------------- */

/** A buy: quantity positive, amount negative — money leaving, as the feed has it. */
const buy = (date: string, quantity: number, unit: number): LotTrade =>
  ({ date, quantity, amount: -(quantity * unit) });

/** A sell: quantity negative. The amount is proceeds and does not set cost. */
const sell = (date: string, quantity: number, unit: number): LotTrade =>
  ({ date, quantity: -quantity, amount: quantity * unit });

const remaining = (r: ReturnType<typeof buildLots>) =>
  r.lots.map((l) => [l.date, l.quantity, l.unitCost] as const);

test("EACH ACQUISITION IS ITS OWN LOT, with its date, quantity and unit cost", () => {
  /* Folded into a running total, two purchases at different prices become one
     average and the information needed to answer "which did I sell" is gone —
     not approximated, gone, and unrecoverable from the total. */
  const r = buildLots([buy("2024-01-01", 1, 100), buy("2024-06-01", 2, 250)]);
  assert.deepEqual(remaining(r), [
    ["2024-01-01", 1, 100],
    ["2024-06-01", 2, 250],
  ]);
});

test("THE DISPOSAL ORDER IS FIRST IN, FIRST OUT, and it is named", () => {
  /* Named so the screen can say it. An order that is only implied by a sort is
     one nobody can check and one that changes without a diff saying so. */
  assert.equal(DISPOSAL_ORDER, "first-in, first-out");

  const r = buildLots([buy("2024-01-01", 1, 100), buy("2024-06-01", 1, 300), sell("2024-07-01", 1, 400)]);
  // The January coin went, not the June one — which is the whole claim.
  assert.deepEqual(remaining(r), [["2024-06-01", 1, 300]]);
  assert.equal(r.disposals[0]?.consumed[0]?.date, "2024-01-01");
});

test("a partial disposal leaves the rest of the lot, at the same unit cost", () => {
  const r = buildLots([buy("2024-01-01", 4, 100), sell("2024-02-01", 1.5, 200)]);
  assert.deepEqual(remaining(r), [["2024-01-01", 2.5, 100]]);
});

test("ONE DISPOSAL CAN EMPTY SEVERAL LOTS, and reports what it took from each", () => {
  const r = buildLots([
    buy("2024-01-01", 1, 100),
    buy("2024-02-01", 1, 200),
    buy("2024-03-01", 1, 300),
    sell("2024-04-01", 2.5, 400),
  ]);
  assert.deepEqual(remaining(r), [["2024-03-01", 0.5, 300]]);
  assert.deepEqual(
    r.disposals[0]!.consumed.map((c) => [c.date, c.quantity, c.unitCost]),
    [["2024-01-01", 1, 100], ["2024-02-01", 1, 200], ["2024-03-01", 0.5, 300]],
  );
  // Cost of what left, which is what a gain is measured against.
  assert.equal(r.disposals[0]!.cost, 100 + 200 + 150);
});

test("a disposal that exactly empties a lot leaves no zero-quantity remnant", () => {
  /* An emptied lot lingering at quantity zero is not wrong arithmetically and is
     wrong on screen: it reads as a position still held. */
  const r = buildLots([buy("2024-01-01", 1, 100), buy("2024-02-01", 1, 200), sell("2024-03-01", 1, 400)]);
  assert.deepEqual(remaining(r), [["2024-02-01", 1, 200]]);
});

test("A DISPOSAL LARGER THAN THE LOTS ON RECORD IS REFUSED, never a negative lot", () => {
  /* A partial export is the ordinary cause: sells imported without the buys
     that preceded them. Carrying the excess as a negative lot produces a
     position that owes coins, and every figure downstream inherits it. */
  const r = buildLots([buy("2024-01-01", 1, 100), sell("2024-02-01", 3, 400)]);
  assert.deepEqual(remaining(r), []);
  assert.equal(r.refusals.length, 1);
  assert.equal(r.refusals[0]!.date, "2024-02-01");
  assert.equal(r.refusals[0]!.quantity, 2, "the unmatched quantity is reported, not swallowed");
  assert.match(r.refusals[0]!.reason, /more than/i);
  assert.ok(r.lots.every((l) => l.quantity > 0));
});

test("A REFUSAL'S QUANTITIES ARE FORMATTED, never a float's whole tail", () => {
  /* Found in testing: the remainder of a subtraction, printed as the arithmetic
     left it — "the 0.0003100000000000004 on record". Invented figures. */
  const r = buildLots([
    buy("2024-01-01", 0.00031, 100), sell("2024-02-01", 0.0052, 400),
    { date: "2024-03-01", quantity: 0.1 + 0.2, amount: 0 },
    { date: "2024-04-01", quantity: -(0.1 + 0.2) / 3, amount: 0, movement: "transfer" },
  ]);
  const reasons = r.refusals.map((x) => x.reason);
  assert.equal(reasons.length, 3, JSON.stringify(reasons));
  for (const reason of reasons) assert.doesNotMatch(reason, /\d\.\d{9,}/, `a raw float: ${reason}`);
  assert.match(reasons[0]!, /0\.0052.*0\.00031/);
});

test("THE LEDGER IS ONLY OVER THE HOLDING WHEN IT EXCEEDS IT BEYOND ROUNDING", () => {
  const lots = [{ date: "2024-01-01", quantity: 1.5, unitCost: 10 }, { date: "2024-02-01", quantity: 0.5, unitCost: 12 }];
  assert.equal(ledgerOverHolding(lots, 2), undefined, "an exact match was refused");
  assert.equal(ledgerOverHolding(lots, 2.00001), undefined);
  assert.equal(ledgerOverHolding(lots, 1.995), undefined, "a half per cent of rounding was refused");
  assert.equal(ledgerOverHolding(lots, 1e-8), 2, "a coin the exchange says is gone kept its lots");
  assert.equal(ledgerOverHolding(lots, 3), undefined, "a holding LARGER than the lots is not this refusal");
});

test("AN ISIN CHANGE CARRIES THE LOTS OVER, with their own dates and costs", () => {
  /* The out-leg consumes the old instrument's lots and the in-leg receives them,
     rather than the first being refused as "left for nothing" and the second as
     an acquisition with no cost. The dates are the ORIGINAL purchases': a holding
     period does not restart because a broker renamed the line. */
  const old = buildLots([
    buy("2020-01-01", 20, 10), buy("2021-06-01", 10, 20),
    { date: "2026-08-19", quantity: -30, amount: 0, movement: "transfer", continues: true },
  ]);
  assert.deepEqual(old.refusals, [], "a continuation was refused as a transfer out");
  assert.deepEqual(old.lots, []);
  assert.equal(old.continued?.length, 1);

  const next = buildLots([{
    date: "2026-08-19", quantity: 30, amount: 0, movement: "transfer",
    carry: old.continued![0]!.consumed,
  }]);
  assert.deepEqual(next.refusals, []);
  assert.deepEqual(remaining(next), [["2020-01-01", 20, 10], ["2021-06-01", 10, 20]]);
});

test("A CONTINUATION CARRIES ONLY WHAT THE LOTS ON RECORD COVER; the rest is refused as before", () => {
  const old = buildLots([
    buy("2020-01-01", 10, 10),
    { date: "2026-08-19", quantity: -30, amount: 0, movement: "transfer", continues: true },
  ]);
  /* 20 of the 30 had no lot on record, so the old side says so... */
  assert.deepEqual(old.refusals.map((r) => [r.kind, r.quantity]), [["unmatched", 20]]);
  /* ...and the new side carries 10 and refuses 20 as having no cost. */
  const next = buildLots([{
    date: "2026-08-19", quantity: 30, amount: 0, movement: "transfer",
    carry: old.continued![0]!.consumed,
  }]);
  assert.deepEqual(remaining(next), [["2020-01-01", 10, 10]]);
  assert.deepEqual(next.refusals.map((r) => [r.kind, r.quantity]), [["uncosted", 20]]);
});

test("a carried lot keeps the queue in date order, so FIFO still takes the oldest first", () => {
  const next = buildLots([
    buy("2026-01-01", 5, 50),
    { date: "2026-08-19", quantity: 10, amount: 0, movement: "transfer",
      carry: [{ date: "2020-01-01", quantity: 10, unitCost: 10 }] },
    sell("2026-09-01", 12, 60),
  ]);
  assert.deepEqual(remaining(next), [["2026-01-01", 3, 50]]);
});

test("PROCEEDS ARE PRORATED TO WHAT WAS MATCHED, or the row reports a gain it did not make", () => {
  /* Sell three against one on record. `cost` covers the one matched, so leaving
     `proceeds` as all three fetched makes the row report the profit of three
     sales against the cost of one — self-consistent on its face, and wrong by a
     factor of three. The refusal beside it does not rescue a number that is
     wrong on its own. */
  const r = buildLots([buy("2024-01-01", 1, 100), sell("2024-02-01", 3, 400)]);
  const d = r.disposals[0]!;
  assert.equal(d.quantity, 1);
  assert.equal(d.cost, 100);
  assert.equal(d.proceeds, 400, "proceeds still covered the two units that were refused");
  assert.equal(d.proceeds - d.cost, 300);
});

test("a disposal with no lots at all is refused rather than inventing one", () => {
  const r = buildLots([sell("2024-02-01", 1, 400)]);
  assert.deepEqual(r.lots, []);
  assert.equal(r.refusals.length, 1);
  assert.equal(r.refusals[0]!.quantity, 1);
});

test("THE LOTS CANNOT DISAGREE WITH THE COST BASIS THEY CAME FROM", () => {
  /* The detail must reconcile to the total, or the app has two answers for what
     a position cost. Note which total: the one derived from THESE trades, not
     the broker's own figure — a broker export covering part of the history
     disagrees with its own trades and `reconcilePositions` already owns that. */
  const trades = [
    buy("2024-01-01", 3, 100), buy("2024-02-01", 2, 150),
    sell("2024-03-01", 1.5, 200), buy("2024-04-01", 1, 90), sell("2024-05-01", 2, 210),
  ];
  const r = buildLots(trades);

  const spent = trades.filter((t) => t.quantity > 0).reduce((s, t) => s - t.amount, 0);
  const disposed = r.disposals.reduce((s, d) => s + d.cost, 0);
  const held = r.lots.reduce((s, l) => s + l.quantity * l.unitCost, 0);
  assert.ok(Math.abs(held - (spent - disposed)) < 1e-9,
    `lots hold ${held}, trades say ${spent - disposed}`);
});

test("the same trades always produce the same lots, in any order given", () => {
  /* Idempotent by construction: a pure function of the trade history, derived
     on read and never stored, so there is no second copy to drift. Order
     independence matters because the caller reads rows from SQLite, and a query
     without an ORDER BY is a query whose order is the planner's business. */
  const trades = [buy("2024-02-01", 2, 150), sell("2024-03-01", 1, 200), buy("2024-01-01", 3, 100)];
  const a = buildLots(trades);
  const b = buildLots([...trades].reverse());
  assert.deepEqual(remaining(a), remaining(b));
  assert.deepEqual(remaining(a), remaining(buildLots(trades)));
});

test("two trades on one day are consumed in the order the history lists them", () => {
  /* A date is not a total order and real feeds put several fills on one day.
     Falling back to the given order keeps the result stable rather than
     leaving it to a sort's tie-breaking, which differs between engines. */
  const r = buildLots([buy("2024-01-01", 1, 100), buy("2024-01-01", 1, 300), sell("2024-02-01", 1, 400)]);
  assert.deepEqual(remaining(r), [["2024-01-01", 1, 300]]);
});

test("a unit cost that overflows to Infinity is refused, not stored", () => {
  /* THE FIRST VERSION OF THIS TEST COULD NOT FAIL. It divided 1e-6 by 1e-8,
     which is a perfectly finite 100, so the guard it named was never reached
     and `.every()` over the resulting single good lot passed regardless.
     Overflow needs the smallest representable quantity against a huge amount. */
  const r = buildLots([{ date: "2024-01-01", quantity: Number.MIN_VALUE, amount: -1e308 }]);
  assert.deepEqual(r.lots, []);
  assert.equal(r.refusals.length, 1);
  assert.match(r.refusals[0]!.reason, /not a number/);
});

test("AN ACQUISITION THAT COST NOTHING IS REFUSED, because a zero basis is pure gain for ever", () => {
  /* Units do arrive without money — a spin-off, a staking reward — and what
     they cost has two defensible answers. Recording zero picks one silently and
     the error never self-corrects: every future disposal of that lot reports
     its entire proceeds as profit. */
  const free = buildLots([{ date: "2024-01-01", quantity: 5, amount: 0 }]);
  assert.deepEqual(free.lots, []);
  assert.match(free.refusals[0]!.reason, /no cost/);

  /* Money arriving ALONGSIDE units is not a purchase either, and this is the
     direction the old `Math.abs` hid: it would have priced an inflow as an
     outflow and produced a plausible lot from a row that means something else. */
  const inflow = buildLots([{ date: "2024-01-01", quantity: 5, amount: 250 }]);
  assert.deepEqual(inflow.lots, []);
  assert.equal(inflow.refusals.length, 1);
});

test("A DISPOSAL LEAVES NO FLOAT RESIDUE BEHIND IT", () => {
  /* Repeated subtraction of floats does not land on zero. Ten disposals of a
     tenth each leave about 1e-17 of a share, and without the epsilon that
     residue survives as a lot — a spent position still rendering as held, at a
     quantity no format can show. */
  const r = buildLots([
    buy("2024-01-01", 1, 100),
    ...Array.from({ length: 10 }, (_, i) => sell(`2024-02-${String(i + 1).padStart(2, "0")}`, 0.1, 200)),
  ]);
  assert.deepEqual(r.lots, [], `residue left: ${JSON.stringify(r.lots)}`);
  assert.deepEqual(r.refusals, [], "float residue was reported as an over-disposal");
});

test("a disposal too small to consume anything is a no-op, in both directions", () => {
  /* Not a guard, an emergent property, and pinned because it is the kind of
     thing a later epsilon change would break silently: below the floor the
     consume loop takes nothing and the refusal test is false, so no lot moves
     and nothing is reported. Both halves matter — a dust sale that quietly
     emptied a lot, or one that reported an over-disposal, would each be wrong. */
  const r = buildLots([buy("2024-01-01", 1, 100), { date: "2024-02-01", quantity: -1e-15, amount: 0 }]);
  assert.deepEqual(remaining(r), [["2024-01-01", 1, 100]]);
  assert.deepEqual(r.disposals, []);
  assert.deepEqual(r.refusals, []);
});

test("SHARES THAT LEAVE WITHOUT BEING SOLD ARE NOT A DISPOSAL AT ZERO", () => {
  /* A transfer out to another broker moves shares and no money, so the row
     reaches here with a quantity and an amount of nothing. Priced as a sale it
     books proceeds of zero against the full cost of the lots it consumes — a
     realised loss of the entire basis, on units the owner still holds
     somewhere else.

     The acquisition branch above already refuses the mirror of this rather
     than assigning a zero basis, for the same reason and in the same words.
     This is that rule applied to the other direction.

     The shares ARE gone from this account, so the lots are still consumed —
     leaving them would make the ledger disagree with the position. What is
     refused is calling it a sale. */
  const led = buildLots([
    { date: "2024-01-10", quantity: 10, amount: -1_000 },
    { date: "2024-04-24", quantity: -4, amount: 0 },
  ]);

  assert.deepEqual(led.disposals, [], "a transfer out was booked as a sale");
  assert.equal(led.refusals.length, 1);
  assert.equal(led.refusals[0]?.kind, "transferred");
  assert.equal(led.refusals[0]?.quantity, 4);
  assert.equal(led.lots.reduce((n, l) => n + l.quantity, 0), 6,
    "the shares left the account, so the lots have to go with them");
});

test("and a real sale is still a disposal", () => {
  /* The guard keys on there being no consideration at all. A sale at a loss is
     a figure, not a refusal, and must not be swept up by it. */
  const led = buildLots([
    { date: "2024-01-10", quantity: 10, amount: -1_000 },
    { date: "2024-04-24", quantity: -4, amount: 200 },
  ]);

  assert.equal(led.refusals.length, 0);
  assert.equal(led.disposals.length, 1);
  assert.equal(led.disposals[0]?.proceeds, 200);
  assert.equal(led.disposals[0]?.cost, 400);
});

test("A TRANSFER OUT IS REFUSED WHATEVER IT CARRIES, because the type says so (khipu-private#99)", () => {
  /* The amount is a fact about how a feed fills its columns. A delivery that
     arrives with a non-zero figure (a market value, a fee netted in) is still
     not a sale, and booking it as one fabricates a gain on shares still held
     elsewhere. */
  const led = buildLots([
    { date: "2024-01-10", quantity: 10, amount: -1_000 },
    { date: "2024-04-24", quantity: -4, amount: 600, movement: "transfer" },
  ]);
  assert.deepEqual(led.disposals, []);
  assert.equal(led.refusals[0]?.kind, "transferred");
  assert.equal(led.lots.reduce((n, l) => n + l.quantity, 0), 6);
});

test("A SALE THAT FETCHED NOTHING IS A SALE, not a transfer (khipu-private#99)", () => {
  /* A fractional-share sweep whose proceeds round to zero. Same amount as a
     transfer; only the type differs. It is a disposal with zero proceeds, not
     ignored below a floor: it consumed real lots, and its loss is the cost of
     a sliver, which is true. */
  const led = buildLots([
    { date: "2024-01-10", quantity: 0.01, amount: -1 },
    { date: "2024-04-24", quantity: -0.01, amount: 0, movement: "trade" },
  ]);
  assert.deepEqual(led.refusals, []);
  assert.equal(led.disposals.length, 1);
  assert.equal(led.disposals[0]?.proceeds, 0);
  assert.equal(led.disposals[0]?.cost, 1);
});

test("an unknown type keeps the old reading: zero amount out is a transfer (khipu-private#99)", () => {
  /* Rows imported before the type was recorded carry null. They must not turn
     into sales. */
  for (const movement of [undefined, null] as const) {
    const led = buildLots([
      { date: "2024-01-10", quantity: 1, amount: -100 },
      { date: "2024-04-24", quantity: -1, amount: 0, movement },
    ]);
    assert.deepEqual(led.disposals, []);
    assert.equal(led.refusals[0]?.kind, "transferred");
  }
});

test("proceeds that are not a number are refused, never reported (khipu-private#99)", () => {
  const led = buildLots([
    { date: "2024-01-10", quantity: 1, amount: -100 },
    { date: "2024-04-24", quantity: -1, amount: Number.NaN, movement: "trade" },
  ]);
  assert.deepEqual(led.disposals, []);
  assert.equal(led.refusals[0]?.kind, "unpriced");
});

test("A REWARD IS A LOT AT ITS MARKET VALUE ON ARRIVAL, and only a reward is (khipu-private#31)", () => {
  /* GLOSSARY.md § Reward: income at market value on the day it arrived, which
     becomes the lot's cost basis. So the unit cost is the basis over the
     units, the holding period starts that day, and a later sale is measured
     against what the coins were worth when they came — not against zero. */
  const r = buildLots([
    buy("2024-01-01", 1, 100),
    { date: "2024-03-01", quantity: 0.5, amount: 0, basis: 60 },
    sell("2024-06-01", 1.5, 200),
  ]);
  assert.deepEqual(r.refusals, []);
  assert.equal(r.disposals[0]?.cost, 160, "the reward entered the sale at a zero basis");
  assert.deepEqual(r.disposals[0]?.consumed.map((c) => [c.date, c.unitCost]),
    [["2024-01-01", 100], ["2024-03-01", 120]]);

  /* A BASIS IS NOT A LICENCE. Money moving alongside units is still not a
     reward, and a basis that is no figure is still no cost — both stay
     refused, exactly as without one. */
  for (const t of [
    { date: "2024-01-01", quantity: 5, amount: 250, basis: 250 },
    { date: "2024-01-01", quantity: 5, amount: -250, basis: 999 },
    { date: "2024-01-01", quantity: 5, amount: 0, basis: 0 },
    { date: "2024-01-01", quantity: 5, amount: 0, basis: Number.NaN },
  ] satisfies LotTrade[]) {
    const led = buildLots([t]);
    if (t.amount < 0) {
      // A purchase is costed by what left the account; a basis cannot restate it.
      assert.equal(led.lots[0]?.unitCost, 50);
    } else {
      assert.deepEqual(led.lots, [], `${JSON.stringify(t)} became a lot`);
      assert.equal(led.refusals[0]?.kind, "uncosted");
    }
  }
});
