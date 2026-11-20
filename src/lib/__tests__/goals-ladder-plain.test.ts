import assert from "node:assert/strict";
import { test } from "node:test";
import { goalPrompt } from "@/lib/ai/goal-proposals";
import {
  DEBT_MAX_MONTHS, INTERNAL_WORDS, KIND_TITLE, debtsFrom, goalLadder,
  type CandidateKind, type LadderDebt, type LadderInput,
} from "@/lib/goals/ladder";
import { projectPot } from "@/lib/goals/projection";
import type { ProvisionItem } from "@/lib/goals/provision";
import type { CashContext } from "@/lib/goals/reach";
import { shortfallAgainstTarget, type ShortfallAssumptions } from "@/lib/goals/shortfall";
import { monthlyInstalmentStreams, sinkingFundFrom, type IrregularCharge } from "@/lib/goals/sinking";
import { GENERIC, JURISDICTIONS } from "@/lib/tax/jurisdictions";

/* Coverage the per-kind tests cannot give: every sentence a reader or a model is
   shown, from fixtures that exercise each kind and each branch (capped and not), and
   the one invariant that makes the ladder honest: the draws never exceed the surplus. */

const GB = JURISDICTIONS.find((j) => j.code === "GB")!;
const TODAY = "2026-01-01";
const RETIRE = "2056-01-01";

const cash = (surplus: number, liquid = 6000): CashContext =>
  ({ surplus, emergency: { target: 6000, liquid } });

const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(2000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "GBP",
  jurisdiction: GENERIC, existing: [], today: TODAY, ...over,
});
const run = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("candidates" in l);
  return l;
};

const charge = (over: Partial<IrregularCharge> = {}): IrregularCharge =>
  ({ source: "subscription", name: "Netflix Premium", date: "2026-06-01", amount: 600, currency: "GBP", base: 600, ...over });

const item = (value: number): ProvisionItem => ({
  id: "p", name: "Fund", basis: "funded", provider: null, value, valueDate: null, marketValue: value, unpriced: [],
  withheld: null,
});
const retirement = (target = 2000) => {
  const projection = projectPot({
    provision: [item(100_000)], today: TODAY,
    assumptions: { realReturn: 3, monthlyFunding: 0, retirementDate: RETIRE },
  });
  const assumptions: ShortfallAssumptions = { targetMonthlyIncome: target, withdrawalRate: 4 };
  return { projection, shortfall: shortfallAgainstTarget({ projection, stateItems: [], currency: "GBP", assumptions }) };
};

const DEBTS: LadderDebt[] = [
  { id: "account-1", name: "Barclaycard Platinum", balance: 6000, rate: 24, kind: "card" },
  { id: "loan-2", name: "Orchard Car Loan", balance: 3000, rate: 9, kind: "loan" },
  { id: "account-3", name: "Hidden Rate Card", balance: 500, rate: undefined, kind: "card" },
  { id: "account-4", name: "Dollar Card", balance: null, rate: 20, kind: "card" },
];
const SINKING = sinkingFundFrom([
  charge(), charge({ source: "commitment", name: "Allianz Car Insurance", amount: 1200, base: 1200 }),
  charge({ source: "property-cost", name: "Property tax", amount: 240, base: 240 }),
  charge({ name: "US Bill", currency: "USD", base: null }),
]);

/** Every scenario that reaches a branch of a basis line or a reason. */
const SCENARIOS: LadderInput[] = [
  base(),
  base({ cash: cash(2000, 0), dependants: 2 }),
  base({ cash: cash(100, 0) }),
  base({ debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB }),
  base({ cash: cash(150), debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB }),
  base({ cash: cash(200), debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB }),
  base({ cash: cash(3), debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB }),
  base({ cash: cash(0), debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB }),
  base({ cash: cash(2000, 20_000), idle: { total: 5000, accounts: 2, rate: 1 }, jurisdiction: GB }),
  base({ cash: cash(2000, 7000), idle: { total: 400, accounts: 1, rate: 1 } }),
  base({ cash: cash(1500), jurisdiction: GB, sinking: SINKING, retirement: retirement() }),
  base({ debts: [{ id: "m", name: "Mortgage", balance: 9e4, rate: 3, kind: "loan" }] }),
  base({ cash: cash(500), payments: [{ id: "payment-instalment-1", name: "Property handover payment", date: "2026-09-15", total: 12_000 }] }),
  base({ payments: [{ id: "payment-instalment-1", name: "Property handover payment", date: "2026-09-15", total: 1_200 }] }),
  base({ cash: { surplus: 100, emergency: { withheld: "x" } }, retirement: retirement(0) }),
  base({
    existing: [{ name: "Pay off Barclaycard Platinum" }, { name: "Yearly bills" }, { name: "Retirement top-up" },
      { name: "ISA allowance" }, { name: "Long-term savings" }, { name: "Move idle cash to investing" }],
    debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB,
    idle: { total: 5000, accounts: 2, rate: 1 }, cash: cash(2000, 20_000),
  }),
  base({
    cash: cash(2000, 6000),
    accounts: [
      { id: "1", name: "Everyday Current", currency: "GBP", balance: 4000, rate: 0.1 },
      { id: "2", name: "Nest Saver", currency: "GBP", balance: 2000, rate: 2.5 },
      { id: "3", name: "Hidden Rate Account", currency: "GBP", balance: 900, rate: undefined },
    ],
  }),
];

test("the draws on the surplus never add up to more than the surplus", () => {
  for (const surplus of [3, 10, 50, 100, 150, 200, 300, 800, 2000, 6000]) {
    for (const liquid of [0, 2000, 6000]) {
      const i = base({
        cash: cash(surplus, liquid), debts: DEBTS, sinking: SINKING, retirement: retirement(), jurisdiction: GB,
        idle: { total: 100, accounts: 1, rate: 1 },
      });
      const l = run(i);
      const drawn = l.candidates.reduce((n, c) => n + (c.monthly ?? 0), 0);
      assert.ok(drawn <= surplus + 0.05, `surplus ${surplus} liquid ${liquid}: drew ${drawn}`);
      for (const c of l.candidates) {
        if (c.kind !== "idle-cash" && c.kind !== "better-rate") assert.ok(c.monthly !== undefined && c.monthly > 0, `${c.id} has no draw`);
      }
    }
  }
});

test("a debt the surplus cannot clear in twelve months moves out and says so", () => {
  /* Buffer met, 200 a month left, a 6,000 balance: 6000 / 200 = 30 months. */
  const l = run(base({ cash: cash(200), debts: [DEBTS[0]!] }));
  const d = l.candidates.find((c) => c.kind === "high-interest-debt")!;
  assert.equal(d.monthly, 200);
  assert.equal(d.target, 6000);
  assert.equal(d.by, "2028-07-01");
  assert.ok(d.basis[0]!.includes("Only £200 a month is left"), d.basis[0]);
  assert.ok(d.basis[0]!.includes("takes about 30 months"), d.basis[0]);
  /* Everything below sees nothing left. */
  assert.ok(!l.candidates.some((c) => c.kind === "long-horizon"));
});

test("a debt that fits keeps its twelve months and says what it takes a month", () => {
  const d = run(base({ debts: [{ ...DEBTS[0]!, balance: 1200 }] })).candidates.find((c) => c.kind === "high-interest-debt")!;
  assert.equal(d.by, "2027-01-01");
  assert.equal(d.monthly, 100);
  assert.equal(
    d.basis[0], "Clearing the £1,200 balance on Barclaycard Platinum in 12 months takes about £100 a month.");
  assert.equal(d.basis[1], "It charges 24% a year, at or above the 7% you treat as expensive debt.");
});

test("a payoff longer than the cap is reported as not applicable, never dated", () => {
  const l = run(base({ cash: cash(1), debts: [{ ...DEBTS[0]!, balance: 100_000 }] }));
  assert.ok(!l.candidates.some((c) => c.kind === "high-interest-debt"));
  assert.ok(l.notApplicable.some((n) => n.kind === "high-interest-debt" && n.reason.includes(`${DEBT_MAX_MONTHS / 12} years`)));
});

test("bills that the surplus cannot set aside in full cover part and say how much", () => {
  const sinking = sinkingFundFrom([charge({ amount: 2400, base: 2400 })]);
  const s = run(base({ cash: cash(50), sinking })).candidates.find((c) => c.kind === "sinking-fund")!;
  assert.equal(s.monthly, 50);
  assert.equal(s.target, 600);
  assert.ok(s.basis.some((b) => b.includes("Only £50 a month is left") && b.includes("£600 of the £2,400")), s.basis.join("|"));
});

test("a title, a reason and every basis line of every kind is plain words", () => {
  const seen = new Set<CandidateKind>();
  const lines: string[] = Object.values(KIND_TITLE);
  for (const i of SCENARIOS) {
    const l = run(i);
    for (const c of l.candidates) {
      seen.add(c.kind);
      lines.push(...c.basis, ...(c.forModel?.basis ?? []));
    }
    for (const n of l.notApplicable) lines.push(n.reason, ...(n.forModel ? [n.forModel] : []));
  }
  assert.deepEqual([...seen].sort(), Object.keys(KIND_TITLE).sort(), "every kind is exercised");
  for (const line of lines) {
    for (const w of INTERNAL_WORDS) assert.ok(!line.toLowerCase().includes(w.toLowerCase()), `"${line}" has "${w}"`);
    assert.ok(!/NaN|undefined|Infinity|null/.test(line), line);
  }
  /* Lines are one or two short sentences. */
  for (const line of lines) {
    assert.ok((line.match(/[.!?](\s|$)/g) ?? []).length <= 3, `too long: ${line}`);
    assert.ok(line.length <= 300, `too long: ${line}`);
  }
  /* No bare amount: every figure went through the money formatter ("1234.50 GBP" is not one). */
  for (const line of lines) {
    assert.ok(!/\d{4,}(\.\d{2})? [A-Z]{3}\b/.test(line), `bare amount: ${line}`);
    assert.ok(!/\d [A-Z]{3} a month/.test(line), `bare amount: ${line}`);
  }
  assert.equal(KIND_TITLE["tax-advantaged"], "Saving with tax benefits");
});

test("a card has at most three basis lines and never states a line twice", () => {
  for (const i of SCENARIOS) {
    for (const c of run(i).candidates) {
      assert.ok(c.basis.length <= 3, `${c.id}: ${c.basis.length} lines`);
      assert.equal(new Set(c.basis).size, c.basis.length, `${c.id} repeats a line`);
      assert.ok(c.basis.some((b) => /[£€$]\d/.test(b)), `${c.id} states no formatted figure`);
    }
  }
});

test("a long list of bill names is a count with at most three examples", () => {
  const many = ["1Password", "ADAC", "Spotify", "Dropbox", "Notion", "Figma"]
    .map((name) => charge({ name, amount: 100, base: 100 }));
  const s = run(base({ sinking: sinkingFundFrom(many) })).candidates.find((c) => c.kind === "sinking-fund")!;
  const line = s.basis.find((b) => b.includes("6 subscriptions"))!;
  assert.ok(line, s.basis.join("|"));
  assert.ok(line.includes("such as 1Password, ADAC and Dropbox"), line);
  assert.ok(!line.includes("Notion") && !line.includes("Figma"), line);
  assert.ok(!s.forModel!.basis.join(" ").includes("1Password"));
});

test("the text a model is sent carries no debt, bill or property name", () => {
  const names = ["Barclaycard", "Orchard", "Hidden Rate", "Dollar Card", "Nest Saver", "Everyday Current", "Netflix", "Allianz", "US Bill"];
  let prompted = 0;
  for (const i of SCENARIOS) {
    const l = run(i);
    const prompt = goalPrompt(l.candidates, { riskTolerance: "balanced", horizonYears: 15, dependants: 0 }, l.notApplicable);
    for (const n of names) assert.ok(!prompt.includes(n), `prompt carries "${n}"`);
    prompted += l.candidates.length + l.notApplicable.length;
    /* The screen keeps them. */
  }
  assert.ok(prompted > 40);
  const screen = run(SCENARIOS[3]!);
  assert.ok(screen.candidates.some((c) => c.basis.join(" ").includes("Barclaycard")));
  assert.ok(screen.candidates.some((c) => c.basis.join(" ").includes("Netflix")));
  assert.ok(screen.notApplicable.some((n) => n.reason.includes("US Bill")));
});

test("a credit account's interest rate is read as what it CHARGES", () => {
  const d = debtsFrom({
    loans: [],
    accounts: [
      { id: "c1", name: "Card", kind: "credit", currency: "GBP", balance: -900, baseBalance: -900, interestRate: 21 },
      /* A savings account's rate is what it PAYS: never a debt, whatever the rate. */
      { id: "s1", name: "Saver", kind: "savings", currency: "GBP", balance: 900, baseBalance: 900, interestRate: 21 },
    ],
  } as never);
  assert.deepEqual(d.map((x) => [x.name, x.rate, x.kind]), [["Card", 21, "card"]]);
  const c = run(base({ debts: d })).candidates.find((x) => x.kind === "high-interest-debt")!;
  assert.ok(c.basis.some((b) => b.includes("charges 21% a year")));
});

test("instalments billed monthly are left out of the irregular set; one-offs and sparse plans are not", () => {
  const monthly = ["2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01"].map((dueOn) => ({ propertyId: 1, kind: "instalment", dueOn }));
  const quarterly = ["2026-02-01", "2026-05-01", "2026-08-01"].map((dueOn) => ({ propertyId: 1, kind: "top-up", dueOn }));
  const oneOff = [{ propertyId: 1, kind: "handover", dueOn: "2026-09-01" }];
  const otherProperty = ["2026-02-01", "2026-03-01"].map((dueOn) => ({ propertyId: 2, kind: "top-up", dueOn }));
  const s = monthlyInstalmentStreams([...monthly, ...quarterly, ...oneOff, ...otherProperty]);
  assert.deepEqual([...s].sort(), ["1:instalment", "2:top-up"]);
});
