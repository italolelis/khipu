import assert from "node:assert/strict";
import { test } from "node:test";
import { pensionConflicts, provisionFrom } from "@/lib/goals/provision";
import { netWorth } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   The provision the Retirement reading lists (khipu-private#60).

   THE ASSERTION THAT MATTERS IS ARITHMETIC, NOT WORDING: what this lists must
   sum to what `netWorth` already counts under pensions, because the reading
   tells the reader "this is already inside net worth" and a list that stopped
   adding up to it would leave every sentence intact and be wrong.
--------------------------------------------------------------------------- */

type Acc = { id: string; name: string; kind: string; balance: number; currency?: string; baseBalance?: number | null };
type Hold = { name: string; value: number; accountId?: string; marketValue?: number };
type Pen = { id: string; name: string; currentValue: number; kind?: string; valueDate?: string };

function data(accounts: Acc[], holdings: Hold[] = [], pensions: Pen[] = []): FinanceData {
  return {
    accounts: accounts.map((a) => ({
      ...a, currency: a.currency ?? "EUR",
      baseBalance: a.baseBalance === undefined ? a.balance : a.baseBalance,
    })),
    holdings, properties: [], pensions, loans: [],
  } as unknown as FinanceData;
}

test("a Reported pension carries the date its provider gave", () => {
  const p = provisionFrom(data([], [], [
    { id: "p1", name: "Policy", currentValue: 18_000, kind: "private", valueDate: "2026-03-31" },
  ]));
  assert.equal(p.items.length, 1);
  assert.deepEqual(
    { ...p.items[0] },
    { id: "p1", name: "Policy", basis: "reported", provider: "private", value: 18_000, valueDate: "2026-03-31",
      marketValue: null, unpriced: [], withheld: null },
  );
  assert.equal(p.total, 18_000);
});

test("a Reported pension with no date says none was given, rather than inventing one", () => {
  const p = provisionFrom(data([], [], [{ id: "p1", name: "Policy", currentValue: 5 }]));
  assert.equal(p.items[0]!.valueDate, null);
});

test("a Funded pension is listed with its holdings plus its cash, and no date", () => {
  const p = provisionFrom(data(
    [{ id: "a1", name: "Fund wrapper", kind: "pension", balance: 100 }],
    [{ name: "ETF", value: 900, accountId: "a1" }, { name: "Other", value: 50_000, accountId: "elsewhere" }],
  ));
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0]!.basis, "funded");
  assert.equal(p.items[0]!.value, 1_000);
  assert.equal(p.items[0]!.valueDate, null);
  assert.equal(p.total, 1_000);
});

test("a Funded pension also states its market value, only when every holding is priced", () => {
  const priced = provisionFrom(data(
    [{ id: "a1", name: "W", kind: "pension", balance: 0 }],
    [{ name: "A", value: 100, marketValue: 130, accountId: "a1" }],
  ));
  assert.equal(priced.items[0]!.marketValue, 130);
  const part = provisionFrom(data(
    [{ id: "a1", name: "W", kind: "pension", balance: 0 }],
    [{ name: "A", value: 100, marketValue: 130, accountId: "a1" }, { name: "B", value: 10, accountId: "a1" }],
  ));
  assert.equal(part.items[0]!.marketValue, null);
  assert.deepEqual(part.items[0]!.unpriced, ["B"]);
});

test("a Funded pension holding only cash is priced: cash is worth what it says", () => {
  const p = provisionFrom(data([{ id: "a1", name: "W", kind: "pension", balance: 40 }]));
  assert.equal(p.items[0]!.marketValue, 40);
  assert.deepEqual(p.items[0]!.unpriced, []);
});

test("THE LIST SUMS TO WHAT NET WORTH ALREADY COUNTS AS PENSIONS", () => {
  const d = data(
    [{ id: "a1", name: "W", kind: "pension", balance: 250 }, { id: "c", name: "Cash", kind: "checking", balance: 9_999 }],
    [{ name: "A", value: 750, accountId: "a1" }, { name: "Not pension", value: 4_000 }],
    [{ id: "p1", name: "Policy", currentValue: 12_345.5 }],
  );
  assert.equal(provisionFrom(d).total, netWorth(d).pensions);
  assert.equal(provisionFrom(d).total, 13_345.5);
});

test("a Funded pension whose cash has no rate is withheld, named, and kept out of the total", () => {
  const p = provisionFrom(data(
    [{ id: "a1", name: "US wrapper", kind: "pension", balance: 500, currency: "USD", baseBalance: null }],
    [{ name: "A", value: 100, accountId: "a1" }],
    [{ id: "p1", name: "Policy", currentValue: 10 }],
  ));
  const funded = p.items.find((i) => i.basis === "funded")!;
  assert.equal(funded.value, null);
  assert.match(funded.withheld!, /USD/);
  assert.equal(p.total, 10);
  assert.deepEqual(p.excluded.map((e) => e.name), ["US wrapper"]);
});

test("nothing recorded is a total of zero with no items, which is a fact and not a gap", () => {
  const p = provisionFrom(data([]));
  assert.deepEqual(p.items, []);
  assert.equal(p.total, 0);
});

test("A REPORTED AND A FUNDED PENSION OF THE SAME PLAN IS A CONFLICT, kept in the list, never silently summed", () => {
  const d = data(
    [{ id: "a1", name: "Rürup  Plan", kind: "pension", balance: 100 }],
    [],
    [{ id: "p1", name: "rurup plan", currentValue: 900, valueDate: "2026-03-31" }],
  );
  const p = provisionFrom(d);
  assert.equal(p.items.length, 2, "neither side is dropped");
  assert.equal(p.total, 1_000, "the total is what net worth counts, and says so through the conflict");
  assert.deepEqual(p.conflicts.map((c) => [c.reported.id, c.funded.id]), [["p1", "a1"]]);
  assert.deepEqual(pensionConflicts(d).map((c) => c.plan), ["rurup plan"]);
});

test("different plans, or two of the same basis, are no conflict", () => {
  const d = data(
    [{ id: "a1", name: "Fund wrapper", kind: "pension", balance: 1 }, { id: "a2", name: "Fund wrapper", kind: "pension", balance: 1 }],
    [], [{ id: "p1", name: "Policy", currentValue: 9 }, { id: "p2", name: "Policy", currentValue: 9 }],
  );
  assert.deepEqual(provisionFrom(d).conflicts, []);
});
