import assert from "node:assert/strict";
import { test } from "node:test";
import { emergencyRunway, netWorth } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   AN ACCOUNT WITH NO KNOWN BALANCE IS NOT AN EMPTY ONE.

   A bank connected through an Aggregator may send no booked balance (the feed
   report records why), and the read model used to turn that into a `0` that
   net worth summed as though the account held nothing. The total was then a
   complete-looking figure that quietly left money out. `balanceWithheld` is
   how the read model says "nobody has a balance for this account", and
   `netWorth().unvalued` is how the total names it, beside itself, in every
   bucket the account would have entered. Invented figures only.
--------------------------------------------------------------------------- */

const acct = (over: Record<string, unknown>) =>
  ({ id: "x", name: "X", kind: "checking", currency: "EUR", balance: 0, baseBalance: 0, ...over });

const data = (accounts: unknown[]) =>
  ({ accounts, holdings: [], properties: [], pensions: [], loans: [] }) as unknown as FinanceData;

const WHY = "the bank sent no booked balance for it";

test("AN ACCOUNT WITH NO KNOWN BALANCE IS NAMED, WITH WHY, AND IS NOT A VALUE IN THE TOTAL", () => {
  const nw = netWorth(data([
    acct({ id: "a", name: "Main", balance: 1_000, baseBalance: 1_000 }),
    acct({ id: "b", name: "Savings pot", kind: "savings", balanceWithheld: WHY }),
  ]));

  assert.deepEqual(nw.unvalued, [{ name: "Savings pot", currency: "EUR", reason: WHY, bucket: "liquid" }]);
  assert.equal(nw.liquid, 1_000, "what is known still adds up");
  assert.equal(nw.net, 1_000);
  // A named gap is neither a derived balance nor a missing exchange rate: three different claims.
  assert.deepEqual(nw.derived, []);
  assert.deepEqual(nw.unconvertible, []);
});

test("IT IS NAMED IN THE BUCKET IT WOULD HAVE ENTERED, brokerage and pension included", () => {
  const nw = netWorth(data([
    acct({ id: "c", name: "Broker cash", kind: "brokerage", balanceWithheld: WHY }),
    acct({ id: "d", name: "Pension pot", kind: "pension", balanceWithheld: WHY }),
  ]));

  assert.deepEqual(nw.unvalued.map((u) => [u.name, u.bucket]), [
    ["Broker cash", "investments"], ["Pension pot", "pensions"],
  ]);
});

test("AN ACCOUNT NAMED ELSEWHERE IS NOT NAMED TWICE: no rate wins, and a kind in no total is not named at all", () => {
  const nw = netWorth(data([
    // No exchange rate AND no balance: the rate is the first thing that stops it being summed.
    acct({ id: "e", name: "Foreign", currency: "BRL", baseBalance: null, balanceWithheld: WHY }),
    // A credit card reaches no total, so nothing is missing from one.
    acct({ id: "f", name: "Card", kind: "credit", balanceWithheld: WHY }),
  ]));

  assert.deepEqual(nw.unvalued, []);
  assert.deepEqual(nw.unconvertible.map((a) => a.name), ["Foreign"]);
});

test("AN ACCOUNT THAT REALLY HOLDS NOTHING IS NOT A GAP", () => {
  /* A reported zero is a figure; only `balanceWithheld` says there is none. */
  const nw = netWorth(data([acct({ id: "g", name: "Empty", balance: 0, baseBalance: 0, balanceSource: "reported" })]));

  assert.deepEqual(nw.unvalued, []);
});

test("THE EMERGENCY RUNWAY NAMES THE LIQUID ACCOUNTS IT LEFT OUT, AND ITS FIGURE IS OF WHAT IS KNOWN", () => {
  /* The runway divides liquid cash by committed spend. An account with no known balance is not in `liquid`, and
     the runway used to leave it out without saying so: the months read as complete. */
  const r = emergencyRunway(data([
    acct({ id: "a", name: "Main", balance: 6_000, baseBalance: 6_000 }),
    acct({ id: "b", name: "Savings pot", kind: "savings", balanceWithheld: WHY }),
    acct({ id: "c", name: "Broker cash", kind: "brokerage", balanceWithheld: WHY }),
  ]), 2_000);

  assert.equal(r.liquid, 6_000);
  assert.equal(r.months, 3);
  assert.deepEqual(r.unvalued, [{ name: "Savings pot", currency: "EUR", reason: WHY }], "only liquid accounts are in the runway");
  assert.deepEqual(emergencyRunway(data([acct({ id: "a", name: "Main", balance: 6_000, baseBalance: 6_000 })]), 2_000).unvalued, []);
});
