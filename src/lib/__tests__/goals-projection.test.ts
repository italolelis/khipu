import assert from "node:assert/strict";
import { test } from "node:test";
import { projectPot, type ProjectionAssumptions } from "@/lib/goals/projection";
import type { ProvisionItem } from "@/lib/goals/provision";

/* ---------------------------------------------------------------------------
   The projected pot (khipu-private#65), from plain inputs: no scope, no database, no clock.
   Expected figures are worked by hand in the comments so the formula is checked
   against arithmetic and not against itself.
--------------------------------------------------------------------------- */

const TODAY = "2026-01-01";
const funded = (value: number | null, name = "Fund"): ProvisionItem => ({
  id: name, name, basis: "funded", provider: null, value, valueDate: null,
  /* PRICED BY DEFAULT: a Funded pension is projected from market value, so the
     helper's figure is its market value; the cost-basis case is built by hand. */
  marketValue: value, unpriced: [], withheld: value === null ? "no rate" : null,
});
const reported = (value: number, valueDate: string | null, name = "Policy"): ProvisionItem => ({
  id: name, name, basis: "reported", provider: null, value, valueDate, marketValue: null, unpriced: [], withheld: null,
});
const A = (over: Partial<ProjectionAssumptions> = {}): ProjectionAssumptions =>
  ({ realReturn: 0, monthlyFunding: 0, retirementDate: "2056-01-01", ...over });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("at a zero real return with no funding, the pot is what is held", () => {
  const p = projectPot({ provision: [funded(10_000), reported(5_000, TODAY)], assumptions: A(), today: TODAY });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") near(p.pot, 15_000);
});

test("a funded part compounds once a year at the real return", () => {
  // 2026-01-01 to 2036-01-01 is 3652 days; 10 000 * 1.05^(3652 / 365.2425) = 16 288.9...
  const p = projectPot({
    provision: [funded(10_000)], today: TODAY,
    assumptions: A({ realReturn: 5, retirementDate: "2036-01-01" }),
  });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") near(p.pot, 16_288.9, 1);
});

test("funding at a zero return is the monthly amount times the months", () => {
  const p = projectPot({ provision: [funded(0)], today: TODAY, assumptions: A({ monthlyFunding: 500 }) });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") {
    near(p.fromFunding, 500 * p.months);
    near(p.fromHoldings, 0);
    near(p.months, 30 * 12, 0.1);
  }
});

test("funding grows: an annuity at a monthly rate worked by hand", () => {
  // 1 year at 12% effective: m = 1.12^(1/12) - 1 = 0.00948879; 12 payments of 100.
  // 100 * (1.12 - 1) / 0.00948879 = 1264.65...
  const p = projectPot({
    provision: [funded(0)], today: "2026-01-01",
    assumptions: A({ realReturn: 12, monthlyFunding: 100, retirementDate: "2027-01-01" }),
  });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") near(p.fromFunding, 1264.65, 0.5);
});

test("a reported value compounds from the day the provider gave it, not from today", () => {
  const p = projectPot({
    provision: [reported(10_000, "2025-01-01")], today: TODAY,
    assumptions: A({ realReturn: 10, retirementDate: "2027-01-01" }),
  });
  assert.equal(p.kind, "projected");
  // two years from the statement date: 10 000 * 1.1^2 = 12 100, not one year's 11 000
  if (p.kind === "projected") near(p.pot, 12_100, 5);
});

test("a negative real return shrinks the pot", () => {
  const p = projectPot({
    provision: [funded(10_000)], today: TODAY, assumptions: A({ realReturn: -2 }),
  });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") assert.ok(p.pot < 10_000);
});

test("the assumptions and the basis come back beside the figure, and on a refusal too", () => {
  const ok = projectPot({ provision: [funded(1)], today: TODAY, assumptions: A({ realReturn: 3, monthlyFunding: 50 }) });
  assert.equal(ok.kind, "projected");
  if (ok.kind === "projected") {
    assert.deepEqual(ok.assumptions, { realReturn: 3, monthlyFunding: 50, retirementDate: "2056-01-01" });
    assert.equal(ok.basis, "todays-money");
  }
  const no = projectPot({ provision: [], today: TODAY, assumptions: A({ realReturn: 3 }) });
  assert.equal(no.kind, "refused");
  assert.equal(no.assumptions.realReturn, 3);
});

test("the parts add up to what grows from holdings, and the pot to parts plus funding", () => {
  const p = projectPot({
    provision: [funded(1_000, "a"), reported(2_000, "2025-06-01", "b")], today: TODAY,
    assumptions: A({ realReturn: 4, monthlyFunding: 100 }),
  });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") {
    near(p.parts.reduce((s, x) => s + x.projected, 0), p.fromHoldings);
    near(p.pot, p.fromHoldings + p.fromFunding);
  }
});

const reasons: Array<[string, Parameters<typeof projectPot>[0], string]> = [
  ["no retirement date", { provision: [funded(1)], today: TODAY, assumptions: A({ retirementDate: null }) }, "no-retirement-date"],
  ["an unreadable date", { provision: [funded(1)], today: TODAY, assumptions: A({ retirementDate: "soon" }) }, "no-retirement-date"],
  ["a date that is today", { provision: [funded(1)], today: TODAY, assumptions: A({ retirementDate: TODAY }) }, "date-not-ahead"],
  ["a date in the past", { provision: [funded(1)], today: TODAY, assumptions: A({ retirementDate: "2020-01-01" }) }, "date-not-ahead"],
  ["no provision at all", { provision: [], today: TODAY, assumptions: A() }, "no-provision"],
  ["a pension that cannot be valued", { provision: [funded(5), funded(null, "Abroad")], today: TODAY, assumptions: A() }, "provision-unvalued"],
  ["a reported pension with no value date", { provision: [reported(5, null)], today: TODAY, assumptions: A() }, "reported-undated"],
  ["a reported pension dated tomorrow", { provision: [reported(5, "2026-01-02")], today: TODAY, assumptions: A() }, "reported-future-dated"],
  ["worth nothing and unfunded", { provision: [funded(0)], today: TODAY, assumptions: A() }, "nothing-to-project"],
  ["a return of -100%", { provision: [funded(1)], today: TODAY, assumptions: A({ realReturn: -100 }) }, "bad-assumption"],
  ["a NaN return", { provision: [funded(1)], today: TODAY, assumptions: A({ realReturn: Number.NaN }) }, "bad-assumption"],
  ["negative funding", { provision: [funded(1)], today: TODAY, assumptions: A({ monthlyFunding: -1 }) }, "bad-assumption"],
];
for (const [name, input, reason] of reasons) {
  test(`it refuses, with its reason: ${name}`, () => {
    const p = projectPot(input);
    assert.equal(p.kind, "refused");
    if (p.kind === "refused") {
      assert.equal(p.reason, reason);
      assert.ok(p.why.length > 10);
    }
  });
}

test("a refusal carries no figure, and a result is never NaN or Infinity", () => {
  const p = projectPot({ provision: [reported(5, null)], today: TODAY, assumptions: A() });
  assert.ok(!("pot" in p));
  const ok = projectPot({ provision: [funded(1_000)], today: TODAY, assumptions: A({ realReturn: 7, monthlyFunding: 200 }) });
  assert.ok(ok.kind === "projected" && Number.isFinite(ok.pot));
});

test("a Funded pension is projected from its MARKET value, not its cost", () => {
  // Cost 10 000, worth 15 000 today. At a zero return the pot is what it is WORTH.
  const item: ProvisionItem = { ...funded(10_000), marketValue: 15_000 };
  const p = projectPot({ provision: [item], assumptions: A(), today: TODAY });
  assert.equal(p.kind, "projected");
  if (p.kind === "projected") {
    near(p.pot, 15_000);
    near(p.parts[0]!.today, 15_000);
  }
  // And grown at 5% over the 3652 days to 2036: 15 000 * 1.05^(3652 / 365.2425) = 24 432.0.
  const g = projectPot({ provision: [item], assumptions: A({ realReturn: 5, retirementDate: "2036-01-01" }), today: TODAY });
  if (g.kind === "projected") near(g.pot, 24_432.0, 1);
});

test("a Funded pension with an unpriced holding REFUSES, naming the fund, never falling back to cost or zero", () => {
  const item: ProvisionItem = { ...funded(10_000, "Wrapper"), marketValue: null, unpriced: ["Global Equity ETF"] };
  const p = projectPot({ provision: [item, reported(5_000, TODAY)], assumptions: A(), today: TODAY });
  assert.equal(p.kind, "refused");
  if (p.kind === "refused") {
    assert.equal(p.reason, "provision-unvalued");
    assert.match(p.why, /Global Equity ETF/);
    assert.match(p.why, /Wrapper/);
  }
});

test("the same plan Reported AND Funded REFUSES the projection, naming it, rather than summing both", () => {
  const p = projectPot({
    provision: [funded(10_000, "Employer scheme"), reported(9_000, TODAY, "employer  Scheme")],
    assumptions: A(), today: TODAY,
  });
  assert.equal(p.kind, "refused");
  if (p.kind === "refused") {
    assert.equal(p.reason, "pension-conflict");
    assert.match(p.why, /employer  Scheme/);
  }
});
