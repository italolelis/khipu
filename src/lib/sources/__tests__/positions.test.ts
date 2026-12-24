import assert from "node:assert/strict";
import { test } from "node:test";
import { accumulate, held, toHolding, type PositionMove } from "../positions";

/* ---------------------------------------------------------------------------
   Cost carried across an ISIN change.

   THE FIXTURES ARE INVENTED. An ISIN change is two legs on one day in one
   account — the old identifier out, the new one in — with no price and no cash,
   so each leg alone has no cost: the out leg takes cost away at the running
   average, and the in leg arrives with none. Folded naively the new
   identifier reads as shares nobody paid for, which is a gain of the whole
   market value. These tests pin the pairing, and what it refuses to pair.
--------------------------------------------------------------------------- */

const OLD = "US0000000001";
const NEW = "US0000000009";
const OTHER_OLD = "US0000000002";
const OTHER_NEW = "US0000000008";

const buy = (securityId: string, quantity: number, cost: number): PositionMove =>
  ({ securityId, quantity, pricePerShare: cost / quantity, amount: -cost });

const leg = (
  securityId: string, quantity: number, which: "out" | "in",
  where = "acct|2026-07-02",
): PositionMove => ({ securityId, quantity, isinChange: { leg: which, where } });

test("AN UNPAIRED IN LEG FOLLOWED BY A BUY DOES NOT PROJECT A PARTIAL COST AS COMPLETE", () => {
  const position = accumulate([leg(NEW, 10, "in"), buy(NEW, 5, 500)]).get(NEW)!;
  assert.equal(position.cost, 500);
  assert.equal(position.costUnknown, true);
  const holding = toHolding(position, "account");
  assert.equal(holding.value, 0);
  assert.equal(holding.costBasis, 0);
});

test("THE COST OF AN ISIN CHANGE MOVES TO THE NEW IDENTIFIER, so the new shares are not a free gain", () => {
  const positions = accumulate([buy(OLD, 10, 1000), leg(OLD, -10, "out"), leg(NEW, 10, "in")]);
  const arrived = positions.get(NEW)!;
  assert.equal(arrived.shares, 10);
  assert.equal(arrived.cost, 1000);
  assert.equal(arrived.costUnknown, false);
  assert.equal(positions.get(OLD)!.cost, 0);
});

test("THE LEG ORDER WITHIN THE DAY DOES NOT MATTER: stored rows come back in id order, which is arbitrary", () => {
  const positions = accumulate([buy(OLD, 10, 1000), leg(NEW, 10, "in"), leg(OLD, -10, "out")]);
  assert.equal(positions.get(NEW)!.cost, 1000);
  assert.equal(positions.get(NEW)!.costUnknown, false);
});

test("A TRANSFER OUT THAT LEAVES THE OLD IDENTIFIER HELD IS NOT A CHANGE: a spin-off has no cost to carry", () => {
  /* FOUND IN VALIDATION. The adapter labels two transfers of one size on one day as
     a change, so a spin-off delivered beside an unrelated transfer out of a parent
     that stays held was paired, and the parent's basis followed the child. A change
     closes the old position; this one left six of ten. */
  const positions = accumulate([buy(OLD, 10, 1000), leg(OLD, -4, "out"), leg(NEW, 4, "in")]);
  assert.equal(positions.get(NEW)!.costUnknown, true, "a spin-off inherited the parent's basis");
  assert.equal(positions.get(NEW)!.cost, 0);
  assert.equal(positions.get(OLD)!.shares, 6);
});

test("A LEG INTO AN INSTRUMENT ALREADY HELD DOES NOT OPEN A NEW POSITION, so its cost is unknown", () => {
  const positions = accumulate([
    buy(OLD, 10, 1000), buy(NEW, 5, 200), leg(OLD, -10, "out"), leg(NEW, 10, "in"),
  ]);
  const arrived = positions.get(NEW)!;
  assert.equal(arrived.costUnknown, true);
  assert.equal(arrived.shares, 15);
});

test("A SAME-DAY SALE FIRST, THEN A CHANGE OF THE REST, IS STILL A CHANGE", () => {
  // No price and no cash: the cost leaves at the running average, as a Degiro transfer does.
  const sale: PositionMove = { securityId: OLD, quantity: -5 };
  const positions = accumulate([buy(OLD, 15, 1500), sale, leg(OLD, -10, "out"), leg(NEW, 10, "in")]);
  assert.equal(positions.get(NEW)!.costUnknown, false);
  assert.equal(positions.get(NEW)!.cost, 1000);
});

test("THE PAIR IS MATCHED ON RAW QUANTITIES, not on the split-restated ones", () => {
  // A later 2-for-1 on the old identifier restates its leg to 20 shares; the legs still pair.
  const positions = accumulate([
    { ...buy(OLD, 10, 1000), splitFactor: 2 },
    { ...leg(OLD, -10, "out"), splitFactor: 2 },
    leg(NEW, 10, "in"),
  ]);
  assert.equal(positions.get(NEW)!.cost, 1000);
  assert.equal(positions.get(NEW)!.costUnknown, false);
});

test("TWO CHANGES OF ONE SIZE ON ONE DAY ARE AMBIGUOUS, so neither is paired and the cost is unknown", () => {
  const positions = accumulate([
    buy(OLD, 10, 1000), buy(OTHER_OLD, 10, 500),
    leg(OLD, -10, "out"), leg(OTHER_OLD, -10, "out"),
    leg(NEW, 10, "in"), leg(OTHER_NEW, 10, "in"),
  ]);
  for (const id of [NEW, OTHER_NEW]) {
    assert.equal(positions.get(id)!.cost, 0);
    assert.equal(positions.get(id)!.costUnknown, true, "a guessed pairing was reported as a known cost");
  }
});

test("A LEG WITH NO PARTNER, OR OF A DIFFERENT SIZE, IS COST-UNKNOWN", () => {
  const lone = accumulate([buy(OLD, 10, 1000), leg(NEW, 10, "in")]);
  assert.equal(lone.get(NEW)!.costUnknown, true);
  const unequal = accumulate([buy(OLD, 10, 1000), leg(OLD, -10, "out"), leg(NEW, 9, "in")]);
  assert.equal(unequal.get(NEW)!.costUnknown, true);
});

test("AN OUT LEG WITH NO SHARES BEHIND IT HAS NO COST TO CARRY", () => {
  // A partial history: the buy is not in the data, so the cost is unknown, not zero.
  const positions = accumulate([leg(OLD, -10, "out"), leg(NEW, 10, "in")]);
  assert.equal(positions.get(NEW)!.costUnknown, true);
  assert.deepEqual(held(positions).map((p) => p.securityId), [NEW]);
});

test("A LEG IN ANOTHER ACCOUNT OR ON ANOTHER DAY IS NOT A PARTNER", () => {
  const positions = accumulate([
    buy(OLD, 10, 1000),
    leg(OLD, -10, "out", "acct|2026-07-02"), leg(NEW, 10, "in", "acct|2026-07-03"),
  ]);
  assert.equal(positions.get(NEW)!.costUnknown, true);
});
