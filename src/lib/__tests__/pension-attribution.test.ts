import assert from "node:assert/strict";
import { test } from "node:test";
import { netWorth } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   A Funded pension is counted once, and under provision.

   THE DEFECT: `netWorth` summed every holding regardless of which account held
   it, and separately summed every pension record. So a fund-based pension
   imported as an account with holdings landed in INVESTMENTS — and if a
   Reported pension row existed for the same plan, the same money was counted
   twice. Both halves individually plausible, the total silently wrong, and
   nothing on screen to suggest it.

   Why it happened is argued once, beside the mechanism, in `PENSION_ACCOUNT_KINDS`.

   THE SECOND HALF IS THE LABEL, and it is wrong even with no pension record at
   all: a reader with a fund-based pension saw its value filed under
   Investments, which is a claim about what kind of thing they own.

   Every assertion below is a mutation guard. Remove the attribution and the
   money reappears in `investments`; drop the pension cash and `assets` falls.
--------------------------------------------------------------------------- */

/** As `account-kinds.test.ts` does, plus the holdings this file is about. */
function data(
  accounts: Array<{ id: string; name: string; kind: string; balance: number; currency?: string;
    baseBalance?: number | null }>,
  holdings: Array<{ name: string; value: number; accountId?: string }> = [],
  pensions: Array<{ name: string; currentValue: number }> = [],
): FinanceData {
  return {
    accounts: accounts.map((a) => ({
      ...a,
      currency: a.currency ?? "EUR",
      baseBalance: a.baseBalance === undefined ? a.balance : a.baseBalance,
    })),
    holdings, properties: [], pensions, loans: [],
  } as unknown as FinanceData;
}

const CHECKING = { id: "cash", name: "Current", kind: "checking", balance: 1_000 };
const PENSION = { id: "pens", name: "Rürup", kind: "pension", balance: 0 };
const BROKER = { id: "brok", name: "Broker", kind: "brokerage", balance: 500 };

test("A FUNDED PENSION'S HOLDINGS ARE PROVISION, NOT INVESTMENTS", () => {
  /* The label half of the defect, and it bites with no pension record in sight.
     MUTATION GUARD: drop the attribution and `investments` absorbs the 40,000. */
  const nw = netWorth(data(
    [CHECKING, PENSION],
    [{ name: "World fund", value: 40_000, accountId: "pens" }],
  ));

  assert.equal(nw.investments, 0, "a pension's funds were filed as investments");
  assert.equal(nw.pensions, 40_000);
  assert.equal(nw.assets, 41_000);
});

test("THE DOUBLE COUNT: a Funded pension's money is in the total once", () => {
  /* The defect, stated as what the arithmetic can actually promise. A Funded
     pension of 40,000 alongside an unrelated Reported pension of 12,000 came to
     52,000 of provision AND 40,000 of investments — 92,000 of assets for 53,000
     of money. Asserted on `assets`, because that is the only place the
     duplication was visible: both halves looked right on their own.

     WHAT THIS CANNOT PROMISE, and it is worth being exact. Nothing links a
     pension ACCOUNT to a pension RECORD, so a reader who enters one plan as both
     gets both counted — the app has no way to know they are the same plan, and
     inventing one from matching names would be a guess about somebody's money.
     `GLOSSARY.md` draws the line instead: a Reported pension is provision whose
     contents CANNOT be seen, so a plan with holdings should not have one. khipu-private#60
     is where that becomes a surface a reader can get right. */
  const nw = netWorth(data(
    [CHECKING, PENSION],
    [{ name: "World fund", value: 40_000, accountId: "pens" }],
    [{ name: "Life policy", currentValue: 12_000 }],
  ));

  assert.equal(nw.investments, 0, "the funded pension is also counted as investments");
  assert.equal(nw.pensions, 52_000);
  assert.equal(nw.assets, 53_000, "40,000 of funds is in the total twice");
});

test("an ordinary holding is still an investment — attribution, not exclusion", () => {
  /* Without this, the tests above pass against an implementation that has simply
     stopped counting holdings at all. */
  const nw = netWorth(data(
    [CHECKING, BROKER],
    [{ name: "World fund", value: 40_000, accountId: "brok" }],
  ));

  assert.equal(nw.investments, 40_500, "40,000 of funds plus 500 of uninvested broker cash");
  assert.equal(nw.pensions, 0);
});

test("a holding belonging to no account stays an investment rather than vanishing", () => {
  /* `accountId` is optional in the read model. Dropping such a holding would
     silently shrink net worth, which is worse than filing it in the bucket it
     has always been in. */
  const nw = netWorth(data([CHECKING], [{ name: "Legacy fund", value: 7_000 }]));

  assert.equal(nw.investments, 7_000);
  assert.equal(nw.assets, 8_000);
});

test("PENSION CASH IS UNINVESTED MONEY IN THE WRAPPER, not money that disappears", () => {
  /* Before this it was in neither the liquid set nor the brokerage filter, so a
     contribution sitting in cash inside the pension contributed nothing to net
     worth at all — an understatement, which is the quieter failure. It is the
     same argument brokerage cash already wins. */
  const nw = netWorth(data([CHECKING, { ...PENSION, balance: 2_000 }]));

  assert.equal(nw.pensions, 2_000, "cash inside a pension reached no total");
  assert.equal(nw.liquid, 1_000, "and it is not spendable cash");
  assert.equal(nw.assets, 3_000);
});

test("a Reported pension is unchanged — one figure, still counted once", () => {
  const nw = netWorth(data([CHECKING], [], [{ name: "Life policy", currentValue: 12_000 }]));

  assert.equal(nw.pensions, 12_000);
  assert.equal(nw.investments, 0);
});

test("NET WORTH IS UNTOUCHED FOR A DATABASE WITH NO PENSION ACCOUNT", () => {
  /* The regression that matters most: this changes a load-bearing selector, and
     almost every reader has no pension account at all. */
  const nw = netWorth(data(
    [CHECKING, BROKER],
    [{ name: "World fund", value: 40_000, accountId: "brok" }],
    [{ name: "Life policy", currentValue: 12_000 }],
  ));

  assert.equal(nw.liquid, 1_000);
  assert.equal(nw.investments, 40_500);
  assert.equal(nw.pensions, 12_000);
  assert.equal(nw.assets, 53_500);
  assert.equal(nw.net, 53_500);
});

test("an unconvertible pension balance is named, not converted at par", () => {
  /* It was in no total before, so it was never named either. Counting it makes
     naming it necessary — the glossary's rule for Unconvertible, and the same
     treatment liquid and brokerage accounts already get. */
  const nw = netWorth(data([
    CHECKING,
    { ...PENSION, currency: "XYZ", balance: 9_000, baseBalance: null },
  ]));

  assert.equal(nw.pensions, 0, "a balance with no rate was added at par");
  assert.deepEqual(nw.unconvertible.map((u) => u.name), ["Rürup"]);
});

/* The equivalent guarantee for `custody` is owned by `account-kinds.test.ts` and
   is deliberately not restated here — two copies of one assertion is two places
   for it to be weakened from. */
