import assert from "node:assert/strict";
import { test } from "node:test";
import { propertyShare, usableRows } from "@/lib/net-worth-parts";
import { financeSchema, type FinanceData } from "@/lib/schema";
import { netWorth } from "@/lib/selectors";

/* What the total is made of. It adds nothing up itself: the amounts are `netWorth()`'s. */

const data = (over: Record<string, unknown> = {}): FinanceData => financeSchema.parse({
  meta: { currency: "EUR" },
  periods: [],
  accounts: [
    { id: "a1", name: "Main", institution: "Bank", kind: "checking", balance: 6_000, baseBalance: 6_000 },
    { id: "a2", name: "Pot", institution: "Bank", kind: "savings", balance: 4_000, baseBalance: 4_000 },
  ],
  holdings: [{ name: "World fund", value: 20_000, marketValue: 30_000, shares: 10 }],
  ...over,
});
const flat = {
  id: 1, name: "Flat", countryCode: "DE", use: "own", status: "owned", currency: "EUR", atCost: 200_000,
  value: 200_000, valueBasis: "cost", baseValue: 200_000, debt: 150_000,
};
const loan = {
  id: 1, propertyId: 1, name: "Mortgage", lender: "Bank", currency: "EUR", facility: 160_000, drawn: 160_000,
  outstanding: 150_000, baseOutstanding: 150_000,
};

test("SOONEST USABLE FIRST, AND THE SHARES ARE OF EVERYTHING OWNED", () => {
  const d = data();
  const rows = usableRows(d, netWorth(d));
  assert.deepEqual(rows.map((r) => [r.key, r.amount, Math.round(r.share)]), [["cash", 10_000, 25], ["investments", 30_000, 75]]);
  assert.equal(rows[0]!.madeOf, "2 bank accounts");
  assert.equal(rows[1]!.madeOf, "1 position");
});

test("A PART THAT IS NOTHING IS NO ROW, rather than a zero to read past", () => {
  const d = data({ holdings: [] });
  assert.deepEqual(usableRows(d, netWorth(d)).map((r) => r.key), ["cash"]);
});

test("A PROPERTY SAYS WHICH CLAIM ITS VALUE IS: what it cost, or a valuation", () => {
  const at = (valueBasis: string) => {
    const d = data({ properties: [{ ...flat, valueBasis }] });
    return usableRows(d, netWorth(d)).find((r) => r.key === "property")!.madeOf;
  };
  assert.equal(at("cost"), "1 property, at what it cost");
  assert.equal(at("valuation"), "1 property, at the valuation you chose");
});

test("HOW MUCH OF THE PROPERTY IS YOURS, and nothing where that cannot be said", () => {
  const of = (over: Record<string, unknown>) => propertyShare(data(over));
  const share = of({ properties: [flat], loans: [loan] })!;
  assert.deepEqual([share.value, share.owed, share.yours, share.pct, share.name, share.atCost],
    [200_000, 150_000, 50_000, 25, "Flat", true]);
  assert.equal(of({ properties: [flat] }), null, "no loan: it is all theirs, and there is nothing to split");
  assert.equal(of({ properties: [flat], loans: [{ ...loan, propertyId: null }] }), null, "a loan on nothing here");
  assert.equal(of({ properties: [flat], loans: [{ ...loan, baseOutstanding: null }] }), null, "a loan with no rate");
});
