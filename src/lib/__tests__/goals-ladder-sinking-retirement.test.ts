import assert from "node:assert/strict";
import { test } from "node:test";
import { INTERNAL_WORDS, KIND_TITLE, goalLadder, type LadderInput } from "@/lib/goals/ladder";
import { fundingFactor, projectPot } from "@/lib/goals/projection";
import type { CashContext } from "@/lib/goals/reach";
import { contributionToClose, shortfallAgainstTarget, type ShortfallAssumptions } from "@/lib/goals/shortfall";
import type { ProvisionItem } from "@/lib/goals/provision";
import { sinkingFundFrom, type IrregularCharge } from "@/lib/goals/sinking";
import { GENERIC } from "@/lib/tax/jurisdictions";

/* khipu-private#294: sinking funds and the retirement gap. Pure: living 1,000, six months. */

const cash = (surplus: number, liquid = 6000): CashContext =>
  ({ surplus, emergency: { target: 6000, liquid } });

const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(2000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "EUR",
  jurisdiction: GENERIC, existing: [], today: "2026-01-01", ...over,
});
const run = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("candidates" in l);
  return l;
};
const kinds = (i: LadderInput) => run(i).candidates.map((c) => c.kind);
const na = (i: LadderInput, kind: string) => run(i).notApplicable.filter((n) => n.kind === kind);

const charge = (over: Partial<IrregularCharge> = {}): IrregularCharge =>
  ({ source: "subscription", name: "Insurance", date: "2026-06-01", amount: 600, currency: "EUR", base: 600, ...over });

/* ------------------------------ sinking funds ------------------------------ */

test("a known year of irregular bills is a monthly set-aside, each source named", () => {
  const f = sinkingFundFrom([
    charge(),
    charge({ source: "commitment", name: "Car tax", amount: 300, base: 300 }),
    charge({ source: "property-cost", name: "Property tax", amount: 240, base: 240 }),
    charge({ source: "property-instalment", name: "Property instalment", amount: 60, base: 60 }),
  ]);
  assert.equal(f.total, 1200);
  assert.equal(f.perMonth, 100);
  assert.deepEqual(f.bySource.map((s) => s.source),
    ["subscription", "commitment", "property-instalment", "property-cost"]);
});

test("a charge with no exchange rate is named and never summed at face value", () => {
  const f = sinkingFundFrom([charge(), charge({ name: "US bill", currency: "USD", amount: 900, base: null })]);
  assert.equal(f.total, 600);
  assert.deepEqual(f.excluded, [{ name: "US bill", currency: "USD" }]);
});

test("the sinking-fund candidate follows debt and draws on the surplus before tax and long-term", () => {
  const sinking = sinkingFundFrom([charge({ amount: 1200, base: 1200 })]);
  const l = run(base({ sinking, debts: [{ id: "c", name: "Card", balance: 600, rate: 20 }] }));
  assert.deepEqual(l.candidates.map((c) => c.kind), ["high-interest-debt", "sinking-fund", "long-horizon"]);
  const s = l.candidates[1]!;
  assert.equal(s.target, 1200);
  assert.equal(s.by, "2027-01-01");
  assert.ok(s.basis.some((b) => b.includes("Insurance") && b.includes("€1,200")));
  /* 2000 surplus - 600/12 debt - 100 set aside = 1850 left for the long horizon. */
  assert.equal(l.candidates[2]!.target, 1850 * 12 * 15);
});

test("no known irregular bill: not applicable, and nothing is estimated", () => {
  const n = na(base({ sinking: sinkingFundFrom([]) }), "sinking-fund");
  assert.equal(n.length, 1);
  assert.ok(!kinds(base({ sinking: sinkingFundFrom([]) })).includes("sinking-fund"));
});

test("an unchecked sinking fund says so, and one with no surplus left says that", () => {
  assert.equal(na(base(), "sinking-fund").length, 1);
  const none = na(base({ cash: cash(0), sinking: sinkingFundFrom([charge()]) }), "sinking-fund");
  assert.ok(none.some((x) => x.reason.includes("Nothing is left")));
});

test("an unconvertible bill is named in not-applicable beside a candidate from the rest", () => {
  const sinking = sinkingFundFrom([charge(), charge({ name: "US bill", currency: "USD", base: null })]);
  assert.ok(kinds(base({ sinking })).includes("sinking-fund"));
  assert.ok(na(base({ sinking }), "sinking-fund").some((x) => x.reason.includes("US bill")));
});

/* ----------------------------- retirement gap ------------------------------ */

const TODAY = "2026-01-01";
const RETIRE = "2056-01-01";
const item = (value: number): ProvisionItem => ({
  id: "p", name: "Fund", basis: "funded", provider: null, value, valueDate: null, marketValue: value, unpriced: [],
  withheld: null,
});
const retirement = (over: { value?: number; target?: number; ret?: number; date?: string | null; funding?: number } = {}) => {
  const projection = projectPot({
    provision: over.value === 0 ? [] : [item(over.value ?? 100_000)], today: TODAY,
    assumptions: { realReturn: over.ret ?? 3, monthlyFunding: over.funding ?? 0,
      retirementDate: over.date === undefined ? RETIRE : over.date },
  });
  const assumptions: ShortfallAssumptions = { targetMonthlyIncome: over.target ?? 2000, withdrawalRate: 4 };
  return { projection, shortfall: shortfallAgainstTarget({ projection, stateItems: [], currency: "EUR", assumptions }) };
};

test("the contribution is the projection's own: adding it makes the shortfall vanish", () => {
  const { projection, shortfall } = retirement();
  assert.equal(shortfall.kind, "shortfall");
  if (shortfall.kind !== "shortfall" || projection.kind !== "projected") return;
  const c = contributionToClose(shortfall, projection);
  assert.ok(c > 0);
  /* Independent check: re-run the projection with that much more funding. */
  const again = projectPot({
    provision: [item(100_000)], today: TODAY,
    assumptions: { realReturn: 3, monthlyFunding: c, retirementDate: RETIRE },
  });
  const closed = shortfallAgainstTarget({
    projection: again, stateItems: [], currency: "EUR",
    assumptions: { targetMonthlyIncome: 2000, withdrawalRate: 4 },
  });
  assert.ok(Math.abs(closed.kind === "withheld" ? NaN : closed.perYear) < 0.01, `left ${closed.kind}`);
});

test("fundingFactor is 12 payments a year at no return, and compounds above it", () => {
  assert.equal(fundingFactor(0, 24), 24);
  assert.ok(fundingFactor(3, 360) > 360);
});

test("a retirement-gap candidate is dated at the retirement date, after sinking funds and before tax", () => {
  const sinking = sinkingFundFrom([charge({ amount: 1200, base: 1200 })]);
  const l = run(base({ sinking, retirement: retirement() }));
  assert.deepEqual(l.candidates.map((c) => c.kind), ["sinking-fund", "retirement-gap", "long-horizon"]);
  const r = l.candidates[1]!;
  assert.equal(r.by, RETIRE);
  assert.ok(r.target > 0);
  assert.ok(r.basis.some((b) => b.includes("3%")));
});

test("a contribution larger than what is left is capped at what is left and says so", () => {
  const l = run(base({ cash: cash(50), retirement: retirement({ value: 1000, target: 5000 }) }));
  const r = l.candidates.find((c) => c.kind === "retirement-gap")!;
  assert.ok(r.basis.some((b) => /only/i.test(b)));
  assert.equal(l.candidates.some((c) => c.kind === "long-horizon"), false);
});

test("no target, no date, no pension: not applicable, in plain words", () => {
  for (const r of [retirement({ target: 0 }), retirement({ date: null }), retirement({ value: 0 })]) {
    const n = na(base({ retirement: r }), "retirement-gap");
    assert.equal(n.length, 1);
    assert.ok(!kinds(base({ retirement: r })).includes("retirement-gap"));
  }
  assert.ok(na(base({ retirement: retirement({ target: 0 }) }), "retirement-gap")[0]!.reason.includes("income"));
});

test("a surplus rather than a gap is not applicable", () => {
  const n = na(base({ retirement: retirement({ target: 100 }) }), "retirement-gap");
  assert.equal(n.length, 1);
  assert.ok(n[0]!.reason.includes("on track"));
});

test("an unchecked retirement plan says so", () => {
  assert.equal(na(base(), "retirement-gap").length, 1);
});

/* --------------------------------- plain words ----------------------------- */

test("titles exist and no reason or title contains an internal word", () => {
  assert.equal(KIND_TITLE["sinking-fund"], "Saving for bills that don't come every month");
  assert.ok(KIND_TITLE["retirement-gap"]);
  const scenarios: LadderInput[] = [
    base(), base({ sinking: sinkingFundFrom([]), retirement: retirement({ target: 0 }) }),
    base({ cash: cash(0), sinking: sinkingFundFrom([charge()]), retirement: retirement() }),
    base({ sinking: sinkingFundFrom([charge({ base: null, name: "US bill" })]), retirement: retirement({ target: 100 }) }),
    base({ existing: [{ name: "Yearly bills" }, { name: "Retirement top-up" }],
      sinking: sinkingFundFrom([charge()]), retirement: retirement() }),
    ...(["no-date", "none"] as const).map((k) =>
      base({ retirement: retirement(k === "no-date" ? { date: null } : { value: 0 }) })),
    base({ retirement: retirement({ date: "2025-01-01" }) }),
  ];
  const reasons = scenarios.flatMap((i) => run(i).notApplicable.map((n) => n.reason));
  for (const r of reasons) for (const w of INTERNAL_WORDS) assert.ok(!r.toLowerCase().includes(w), `"${r}" has "${w}"`);
  for (const t of [KIND_TITLE["sinking-fund"], KIND_TITLE["retirement-gap"]]) for (const w of INTERNAL_WORDS) assert.ok(!t.toLowerCase().includes(w));
  const basis = scenarios.flatMap((i) => run(i).candidates.flatMap((c) => c.basis));
  for (const b of basis) assert.ok(!/NaN|undefined|Infinity/.test(b), b);
});
