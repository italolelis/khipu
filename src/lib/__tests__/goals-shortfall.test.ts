import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPot } from "@/lib/goals/projection";
import { shortfallAgainstTarget, type ShortfallAssumptions } from "@/lib/goals/shortfall";
import type { StateIncomeItem } from "@/lib/goals/state-income";
import type { ProvisionItem } from "@/lib/goals/provision";

/* ---------------------------------------------------------------------------
   The shortfall (khipu-private#66), from plain inputs. Figures are worked by hand: a pot of
   300,000 at a 4% withdrawal rate is 12,000 a year, i.e. 1,000 a month.
--------------------------------------------------------------------------- */

const TODAY = "2026-01-01";
const RETIRE = "2056-01-01";
const item = (value: number | null): ProvisionItem => ({
  id: "p", name: "Fund", basis: "funded", provider: null, value, valueDate: null, marketValue: value, unpriced: [],
  withheld: value === null ? "no rate" : null,
});
const pot = (value: number | null, retirementDate: string | null = RETIRE) =>
  projectPot({ provision: [item(value)], today: TODAY,
    assumptions: { realReturn: 0, monthlyFunding: 0, retirementDate } });
/* `base` is the figure in the reporting currency: the same by default, converted
   (or null for "no rate") when a test says so. */
const state = (
  name: string, perYear: number, startsOn: string, currency = "EUR",
  base: number | null = perYear,
): StateIncomeItem =>
  ({ id: name, name, amount: perYear, period: "year", currency, startsOn, perYear, perYearBase: base });
const A = (over: Partial<ShortfallAssumptions> = {}): ShortfallAssumptions =>
  ({ targetMonthlyIncome: 2_000, withdrawalRate: 4, ...over });
const run = (p = pot(300_000), s: StateIncomeItem[] = [], a = A()) =>
  shortfallAgainstTarget({ projection: p, stateItems: s, currency: "EUR", assumptions: a });

test("a shortfall is the target less what the pot yields, in today's money", () => {
  const r = run();
  assert.equal(r.kind, "shortfall");
  if (r.kind !== "shortfall") return;
  assert.equal(r.targetPerYear, 24_000);
  assert.equal(r.fromPot, 12_000);
  assert.equal(r.fromState, 0);
  assert.equal(r.perYear, 12_000);
  assert.equal(r.perMonth, 1_000);
  assert.equal(r.basis, "todays-money");
  assert.deepEqual(r.assumptions, A());
});

test("state provision that has started by retirement closes part of the gap", () => {
  const r = run(pot(300_000), [state("State", 6_000, "2055-06-01")]);
  assert.equal(r.kind, "shortfall");
  if (r.kind !== "shortfall") return;
  assert.equal(r.fromState, 6_000);
  assert.equal(r.perYear, 6_000);
});

test("state provision starting after retirement is named, not counted", () => {
  const r = run(pot(300_000), [state("Late", 6_000, "2060-01-01")]);
  assert.equal(r.kind, "shortfall");
  if (r.kind !== "shortfall") return;
  assert.equal(r.fromState, 0);
  assert.equal(r.perYear, 12_000);
  assert.deepEqual(r.notStarted.map((i) => i.name), ["Late"]);
});

test("state provision in another currency counts at its converted figure, and is named as converted", () => {
  // 6 000 USD a year, worth 5 400 EUR at the latest rate.
  const r = run(pot(300_000), [state("Abroad", 6_000, "2050-01-01", "USD", 5_400)]);
  assert.equal(r.kind, "shortfall");
  if (r.kind !== "shortfall") return;
  assert.equal(r.fromState, 5_400);
  assert.equal(r.perYear, 12_000 - 5_400);
  assert.deepEqual(r.converted.map((i) => i.name), ["Abroad"]);
});

test("a started entitlement with NO RATE withholds the shortfall, naming it, never a partial gap", () => {
  const r = run(pot(300_000), [state("Abroad", 6_000, "2050-01-01", "USD", null), state("Home", 1_000, "2050-01-01")]);
  assert.equal(r.kind, "withheld");
  if (r.kind !== "withheld") return;
  assert.equal(r.reason, "state-unconvertible");
  assert.match(r.why, /Abroad/);
  assert.match(r.why, /USD/);
});

test("an unconvertible entitlement that starts after retirement does not block the figure", () => {
  const r = run(pot(300_000), [state("Late abroad", 6_000, "2070-01-01", "USD", null)]);
  assert.equal(r.kind, "shortfall");
});

test("a surplus is stated as one, never as a negative gap", () => {
  const r = run(pot(600_000), [state("State", 6_000, "2050-01-01")]);
  assert.equal(r.kind, "surplus");
  if (r.kind !== "surplus") return;
  assert.equal(r.perYear, 6_000);
  assert.equal(r.perMonth, 500);
});

test("income exactly meeting the target is a surplus of nothing", () => {
  const r = run(pot(600_000));
  assert.equal(r.kind, "surplus");
  if (r.kind === "surplus") assert.equal(r.perYear, 0);
});

test("with no target it says what is missing and assumes none", () => {
  for (const t of [0, Number.NaN]) {
    const r = run(pot(300_000), [], A({ targetMonthlyIncome: t }));
    assert.equal(r.kind, "withheld");
    if (r.kind === "withheld") {
      assert.equal(r.reason, "no-target");
      assert.match(r.why, /target/);
    }
  }
});

test("a withdrawal rate that is not a positive rate is refused", () => {
  for (const w of [0, -1, Number.NaN]) {
    const r = run(pot(300_000), [], A({ withdrawalRate: w }));
    assert.equal(r.kind, "withheld");
    if (r.kind === "withheld") assert.equal(r.reason, "bad-assumption");
  }
});

test("a pot that cannot be projected withholds the shortfall with its reason", () => {
  const unvalued = run(pot(null));
  assert.equal(unvalued.kind, "withheld");
  if (unvalued.kind === "withheld") {
    assert.equal(unvalued.reason, "provision-unvalued");
    assert.match(unvalued.why, /cannot be valued/);
  }
  /* State income must not rescue a refused pot into a figure from a partial picture. */
  const noDate = run(pot(300_000, null), [state("State", 50_000, "2050-01-01")]);
  assert.equal(noDate.kind, "withheld");
  if (noDate.kind === "withheld") assert.equal(noDate.reason, "no-retirement-date");
});
