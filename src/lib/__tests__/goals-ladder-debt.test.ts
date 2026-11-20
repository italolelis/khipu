import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERNAL_WORDS, KIND_TITLE, debtsFrom, goalLadder, type LadderInput } from "@/lib/goals/ladder";
import type { CashContext } from "@/lib/goals/reach";
import { GENERIC } from "@/lib/tax/jurisdictions";

/* khipu-private#293: high-interest debt and idle cash. Pure: living 1,000, six months. */

const cash = (surplus: number, liquid = 0): CashContext =>
  ({ surplus, emergency: { target: 6000, liquid } });

const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(2000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "GBP",
  jurisdiction: GENERIC, existing: [], today: "2026-01-01", ...over,
});

const run = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("candidates" in l);
  return l;
};
const list = (i: LadderInput) => run(i).candidates;
const na = (i: LadderInput) => run(i).notApplicable;

test("debts at or above the threshold follow the emergency fund, highest rate first", () => {
  const c = list(base({
    debts: [
      { id: "a", name: "Card A", balance: 1200, rate: 9 },
      { id: "b", name: "Card B", balance: 600, rate: 21 },
      { id: "c", name: "Mortgage", balance: 90000, rate: 3 },
    ],
  }));
  assert.deepEqual(c.map((x) => x.kind).slice(0, 3), ["emergency", "high-interest-debt", "high-interest-debt"]);
  assert.deepEqual(c.slice(1, 3).map((x) => x.target), [600, 1200]);
  assert.ok(!c.some((x) => x.name.includes("Mortgage")));
  assert.ok(c.findIndex((x) => x.kind === "long-horizon") > 2);
});

test("a debt exactly at the threshold qualifies; the threshold is the preference", () => {
  const n = (i: Partial<LadderInput>) =>
    list(base(i)).filter((x) => x.kind === "high-interest-debt").length;
  assert.equal(n({ debts: [{ id: "a", name: "Card", balance: 500, rate: 7 }] }), 1);
  assert.equal(n({ highInterestRate: 10, debts: [{ id: "a", name: "Card", balance: 500, rate: 9 }] }), 0);
});

test("a debt with no stated rate, or no exchange rate, is named and never counted", () => {
  const debts = [
    { id: "a", name: "Mystery", balance: 500, rate: undefined },
    { id: "b", name: "Dollar card", balance: null, rate: 25 },
  ];
  const d = na(base({ debts })).filter((x) => x.kind === "high-interest-debt");
  assert.equal(d.length, 2);
  assert.ok(d.some((x) => x.reason.includes("Mystery")) && d.some((x) => x.reason.includes("Dollar card")));
  assert.ok(!list(base({ debts })).some((x) => x.kind === "high-interest-debt"));
});

test("only when no debt qualifies at all is the kind reported not applicable", () => {
  const none = na(base({ debts: [{ id: "m", name: "Mortgage", balance: 9e4, rate: 3 }] }))
    .filter((x) => x.kind === "high-interest-debt");
  assert.equal(none.length, 1);
  assert.ok(!none[0]!.reason.includes("Mortgage"));
  assert.equal(na(base({ debts: [{ id: "a", name: "Card", balance: 500, rate: 20 }] }))
    .filter((x) => x.kind === "high-interest-debt").length, 0);
});

test("debtsFrom reads the CURRENT loan balance, converted, and credit balances owed", () => {
  const d = debtsFrom({
    loans: [{ id: 1, propertyId: null, name: "Loan", lender: null, currency: "USD", facility: 100, drawn: 100,
      outstanding: 80, baseOutstanding: 70, annualRate: 8 }],
    accounts: [
      { id: "c1", name: "Card", kind: "credit", currency: "EUR", balance: -300, baseBalance: -300, interestRate: 19 },
      { id: "c2", name: "Paid card", kind: "credit", currency: "EUR", balance: 0, baseBalance: 0 },
      { id: "s1", name: "Savings", kind: "savings", currency: "EUR", balance: -5, baseBalance: -5 },
    ],
  } as never);
  assert.deepEqual(d.map((x) => [x.name, x.balance, x.rate]), [["Loan", 70, 8], ["Card", 300, 19]]);
});

test("idle cash is the excess above the emergency TARGET, capped at what sits idle", () => {
  const c = list(base({ cash: cash(0, 9000), idle: { total: 4000, accounts: 2, rate: 1 } }));
  assert.equal(c.find((x) => x.kind === "idle-cash")!.target, 3000);
  const capped = list(base({ cash: cash(0, 9000), idle: { total: 1000, accounts: 1, rate: 1 } }));
  assert.equal(capped.find((x) => x.kind === "idle-cash")!.target, 1000);
});

test("idle cash never double counts with a buffer gap", () => {
  const i = base({ cash: cash(2000, 5000), idle: { total: 5000, accounts: 1, rate: 1 } });
  assert.ok(!list(i).some((x) => x.kind === "idle-cash"));
  assert.ok(na(i).some((x) => x.kind === "idle-cash"));
});

test("idle cash is measured above the dependant-scaled target", () => {
  const c = list(base({ dependants: 2, cash: cash(0, 10000), idle: { total: 9000, accounts: 1, rate: 1 } }));
  assert.equal(c.find((x) => x.kind === "idle-cash")!.target, 10000 - 9000);
});

/* ---- plain reasons: every notApplicable line reads without finance jargon ---- */

test("no reason in any scenario contains an internal word", () => {
  const scenarios: LadderInput[] = [
    base(),
    base({ cash: cash(2000, 6000), debts: [{ id: "m", name: "Mortgage", balance: 9e4, rate: 3 }],
      idle: { total: 0, accounts: 0, rate: 1 } }),
    base({ cash: cash(2000, 5000), idle: { total: 5000, accounts: 1, rate: 1 } }),
    base({ cash: cash(2000, 6500), idle: { total: 400, accounts: 1, rate: 1 } }),
    base({ cash: cash(0, 6000),
      existing: [{ name: "Long-term savings" }, { name: "Pay off Card" }, { name: "Move idle cash to investing" }],
      debts: [{ id: "a", name: "Card", balance: 500, rate: 20 }, { id: "b", name: "Dollar", balance: null, rate: 9 },
        { id: "c", name: "Mystery", balance: 5, rate: undefined }], idle: { total: 900, accounts: 1, rate: 1 } }),
    base({ cash: { surplus: 100, emergency: { withheld: "x" } } }),
    base({ living: 0 }),
  ];
  const reasons = scenarios.flatMap((i) => na(i).map((n) => n.reason));
  assert.ok(reasons.length >= 12, `only ${reasons.length} reasons exercised`);
  for (const r of reasons) {
    for (const w of INTERNAL_WORDS) assert.ok(!r.toLowerCase().includes(w), `"${r}" contains "${w}"`);
  }
  assert.equal(KIND_TITLE["high-interest-debt"], "Paying off expensive debt");
});
