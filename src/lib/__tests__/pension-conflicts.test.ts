import assert from "node:assert/strict";
import { test } from "node:test";
import { pensionConflicts } from "@/lib/pensions/conflicts";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   One pension plan recorded both as a Reported pension and as a Funded account.
   Net worth counts both, so the check that names the pair is what tells the
   reader the Pensions figure may be counted twice (khipu-private#60).
--------------------------------------------------------------------------- */

type Acc = { id: string; name: string; kind: string; balance: number };
type Pen = { id: string; name: string; currentValue: number };

function data(accounts: Acc[], pensions: Pen[] = []): FinanceData {
  return {
    accounts: accounts.map((a) => ({ ...a, currency: "EUR", baseBalance: a.balance })),
    holdings: [], properties: [], pensions, loans: [],
  } as unknown as FinanceData;
}

test("a Reported and a Funded pension of the same plan is a conflict, whatever the case and accents", () => {
  const d = data(
    [{ id: "a1", name: "Rürup  Plan", kind: "pension", balance: 100 }],
    [{ id: "p1", name: "rurup plan", currentValue: 900 }],
  );
  assert.deepEqual(pensionConflicts(d).map((c) => [c.plan, c.reported.id, c.funded.id]), [["rurup plan", "p1", "a1"]]);
});

test("different plans, or two of the same basis, are no conflict", () => {
  const d = data(
    [{ id: "a1", name: "Fund wrapper", kind: "pension", balance: 1 }, { id: "a2", name: "Fund wrapper", kind: "pension", balance: 1 }],
    [{ id: "p1", name: "Policy", currentValue: 9 }, { id: "p2", name: "Policy", currentValue: 9 }],
  );
  assert.deepEqual(pensionConflicts(d), []);
});

test("an account that is not a pension never conflicts with a Reported pension of its name", () => {
  const d = data(
    [{ id: "a1", name: "Policy", kind: "checking", balance: 1 }],
    [{ id: "p1", name: "Policy", currentValue: 9 }],
  );
  assert.deepEqual(pensionConflicts(d), []);
});
