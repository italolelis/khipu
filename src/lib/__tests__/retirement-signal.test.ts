import assert from "node:assert/strict";
import { test } from "node:test";
import type { ProvisionItem } from "@/lib/goals/provision";
import { projectPot, type ProjectionRefusal } from "@/lib/goals/projection";
import { retirementSignals } from "@/lib/goals/retirement-signal";
import { contributionToClose, shortfallAgainstTarget, type ShortfallAssumptions } from "@/lib/goals/shortfall";
import type { StateIncomeItem } from "@/lib/goals/state-income";
import { rankSignals, type Signal } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   A retirement Shortfall, on the overview.

   WHAT THIS GUARDS IS AGREEMENT AND SILENCE. The finding reads the Shortfall and
   `contributionToClose`, so its figures must equal the Retirement panel's to the
   cent, and every case where the panel shows no gap (a surplus, or any withheld
   reason) must produce nothing. Figures are worked by hand, as in
   `goals-shortfall.test.ts`: a pot of 300,000 at a 4% withdrawal rate yields
   12,000 a year, 1,000 a month.
--------------------------------------------------------------------------- */

const TODAY = "2026-01-01";
const RETIRE = "2056-01-01"; // 360 months on
const item = (value: number | null): ProvisionItem => ({
  id: "p", name: "Fund", basis: "funded", provider: null, value, valueDate: null, marketValue: value, unpriced: [],
  withheld: value === null ? "no rate" : null,
});
const state = (perYear: number, startsOn = "2055-06-01"): StateIncomeItem =>
  ({ id: "s", name: "State", amount: perYear, period: "year", currency: "EUR", startsOn, perYear, perYearBase: perYear });
const A = (over: Partial<ShortfallAssumptions> = {}): ShortfallAssumptions =>
  ({ targetMonthlyIncome: 2_000, withdrawalRate: 4, ...over });

/** The reading's own two functions over literal inputs, with a 0% real return so every figure is hand-checkable. */
function reading(opts: {
  pot?: number | null | "none"; retirementDate?: string | null; realReturn?: number;
  stateItems?: StateIncomeItem[]; assumptions?: ShortfallAssumptions;
} = {}) {
  const { pot = 300_000, retirementDate = RETIRE, realReturn = 0, stateItems = [], assumptions = A() } = opts;
  const projection = projectPot({
    provision: pot === "none" ? [] : [item(pot)], today: TODAY,
    assumptions: { realReturn, monthlyFunding: 0, retirementDate },
  });
  const shortfall = shortfallAgainstTarget({ projection, stateItems, currency: "EUR", assumptions });
  return { projection, shortfall };
}
const signals = (r = reading()) => retirementSignals(r, "EUR");
const text = (s: Signal) => [s.title, s.detail, s.action ?? "", ...s.basedOn].join("\n");

test("a shortfall produces exactly one finding, linking to the Retirement reading", () => {
  const out = signals();
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "retirement-shortfall");
  assert.equal(out[0].domain, "retirement");
  assert.equal(out[0].href, "/goals/retirement");
});

test("it states the gap per month and the contribution that closes it, equal to the reading's own figures", () => {
  const r = reading({ pot: 200_000 });
  assert.equal(r.shortfall.kind, "shortfall");
  assert.equal(r.projection.kind, "projected");
  if (r.shortfall.kind !== "shortfall" || r.projection.kind !== "projected") return;
  /* Worked by hand: 200,000 yields 8,000 of 24,000, so 16,000 a year is 1,333.33 a month;
     a pot larger by 16,000 / 4% = 400,000, built over 360 months at 0%, is 1,111.11 a month. */
  assert.equal(r.shortfall.perMonth, 16_000 / 12);
  assert.equal(contributionToClose(r.shortfall, r.projection), 400_000 / 360);
  const [s] = signals(r);
  /* Whole units, as the panel prints them (`ProjectedPot`): 1,333.33 reads €1,333 on both. */
  assert.match(s.title, /€1,333 a month/);
  assert.match(s.detail, /€1,111 a month more/);
  assert.doesNotMatch(text(s), /\.\d\d\b/, "no cents anywhere in the finding");
});

test("it is high when the pot and state income cover under half the target, medium otherwise", () => {
  assert.equal(signals(reading({ pot: 200_000 }))[0].severity, "high");
  /* Exactly half is not under half. */
  assert.equal(signals(reading({ pot: 300_000 }))[0].severity, "medium");
  assert.equal(signals(reading({ pot: 299_000 }))[0].severity, "high");
  assert.equal(signals(reading({ pot: 350_000 }))[0].severity, "medium");
  /* State income counts towards what is covered: 8,000 + 3,999 of 24,000 is under half, 8,000 + 4,000 is half. */
  assert.equal(signals(reading({ pot: 200_000, stateItems: [state(3_999)] }))[0].severity, "high");
  assert.equal(signals(reading({ pot: 200_000, stateItems: [state(4_000)] }))[0].severity, "medium");
});

test("state income converted at the latest rate is named in basedOn, as the panel warns", () => {
  /* 5,000 a year of USD state income, put into EUR at the latest rate by the reader's read model. */
  const usd: StateIncomeItem = { ...state(6_000), currency: "USD", perYearBase: 5_000 };
  const [converted] = signals(reading({ pot: 200_000, stateItems: [usd] }));
  assert.ok(converted.basedOn.some((b) => /state income converted at the latest rate/i.test(b)), converted.basedOn.join("|"));
  /* The same gap with the income in the reporting currency says no such thing. */
  const [plain] = signals(reading({ pot: 200_000, stateItems: [state(5_000)] }));
  assert.ok(!plain.basedOn.some((b) => /converted/i.test(b)));
  const [none] = signals(reading({ pot: 200_000 }));
  assert.ok(!none.basedOn.some((b) => /converted/i.test(b)));
});

test("a surplus produces nothing", () => {
  assert.deepEqual(signals(reading({ pot: 700_000 })), []);
  /* Exactly meeting the target is a surplus of nothing, not a gap. */
  assert.deepEqual(signals(reading({ pot: 600_000 })), []);
});

test("every withheld reason produces nothing, and no placeholder reaches a finding", () => {
  const withheld: Array<[string, ReturnType<typeof reading>]> = [
    ["no-target", reading({ assumptions: A({ targetMonthlyIncome: 0 }) })],
    ["bad-assumption", reading({ assumptions: A({ withdrawalRate: 0 }) })],
    ["no-retirement-date", reading({ retirementDate: null })],
    ["date-not-ahead", reading({ retirementDate: TODAY })],
    ["no-provision", reading({ pot: "none" })],
    ["provision-unvalued", reading({ pot: null })],
    ["state-unconvertible", reading({ stateItems: [{ ...state(6_000), currency: "USD", perYearBase: null }] })],
  ];
  for (const [reason, r] of withheld) {
    assert.equal(r.shortfall.kind, "withheld", reason);
    if (r.shortfall.kind === "withheld") assert.equal(r.shortfall.reason as ProjectionRefusal | string, reason);
    assert.deepEqual(signals(r), [], reason);
  }
});

test("basedOn names the target income, withdrawal rate, real return and retirement date", () => {
  const [s] = signals(reading({ pot: 200_000, realReturn: 3.5, assumptions: A({ withdrawalRate: 3.5 }) }));
  assert.ok(s.basedOn.some((b) => b.includes("€2,000") && /target/i.test(b)), "target income");
  assert.ok(s.basedOn.some((b) => b.includes("3.5%") && /withdrawal/i.test(b)), "withdrawal rate");
  assert.ok(s.basedOn.some((b) => b.includes("3.5%") && /real return/i.test(b)), "real return");
  assert.ok(s.basedOn.some((b) => b.includes(RETIRE)), "retirement date");
});

test("the reporting currency is stated on every figure", () => {
  const [s] = retirementSignals(reading({ pot: 200_000 }), "USD");
  assert.match(s.title, /\$1,333 a month/);
  assert.match(s.detail, /\$1,111 a month/);
  assert.ok(!/€/.test(text(s)));
});

test("the finding carries no annual value, and the total on the table does not move", () => {
  const [s] = signals(reading({ pot: 200_000 }));
  assert.equal(s.annualValue, undefined);
  assert.ok(s.severity);
  const money: Signal = { id: "idle-cash", domain: "cash", title: "t", detail: "d", annualValue: 120, basedOn: ["x"] };
  const report = rankSignals([money, s], "EUR");
  assert.equal(report.totalOnTheTable, 120);
  assert.deepEqual(report.worthAttention.map((x) => x.id), ["retirement-shortfall"]);
});

test("no NaN, undefined or Infinity reaches a title or detail, even when the contribution cannot be stated", () => {
  const r = reading({ pot: 200_000 });
  assert.equal(r.projection.kind, "projected");
  if (r.projection.kind !== "projected") return;
  /* No months to contribute over makes the funding factor zero, so the contribution
     that closes the gap is Infinity: the finding keeps the gap and drops that sentence. */
  const noMonths = { ...r, projection: { ...r.projection, months: 0 } };
  const [s] = signals(noMonths);
  assert.match(s.title, /€1,333 a month/);
  assert.ok(!s.basedOn.some((b) => b.startsWith("extra contribution")));
  for (const rd of [r, noMonths, reading({ pot: 200_000, realReturn: -99 }), reading({ pot: 200_000, realReturn: 0.0001 })]) {
    for (const f of signals(rd)) assert.doesNotMatch(text(f), /NaN|undefined|Infinity/);
  }
  /* Withheld findings are empty, so there is no text to be wrong. */
  assert.deepEqual(signals(reading({ assumptions: A({ targetMonthlyIncome: Number.NaN }) })), []);
});
