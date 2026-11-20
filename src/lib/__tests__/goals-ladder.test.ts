import assert from "node:assert/strict";
import { test } from "node:test";
import { DEPENDANT_BUFFER_STEP, goalLadder, type LadderInput } from "@/lib/goals/ladder";
import type { CashContext } from "@/lib/goals/reach";
import { GENERIC, JURISDICTIONS } from "@/lib/tax/jurisdictions";

/* Pure: every figure a literal, today a parameter. Living 1,000, six months. */

const TODAY = "2026-01-01";
const GB = JURISDICTIONS.find((j) => j.code === "GB")!;
const DE = JURISDICTIONS.find((j) => j.code === "DE")!;

const cash = (surplus: number, liquid = 0): CashContext =>
  ({ surplus, emergency: { target: 6000, liquid } });

const base = (over: Partial<LadderInput> = {}): LadderInput => ({
  cash: cash(2000), living: 1000, emergencyMonths: 6, dependants: 0, currency: "GBP",
  jurisdiction: GENERIC, existing: [], today: TODAY, ...over,
});

const list = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("candidates" in l);
  return l.candidates;
};

test("the emergency fund is first, sized living x months, with its basis", () => {
  const [first] = list(base());
  assert.equal(first!.kind, "emergency");
  assert.equal(first!.target, 6000);
  assert.equal(first!.by, "2027-01-01");
  assert.ok(first!.basis.length >= 2);
});

test("dependants scale the buffer and say so", () => {
  const [first] = list(base({ dependants: 2 }));
  assert.equal(first!.target, 6000 * (1 + 2 * DEPENDANT_BUFFER_STEP));
  assert.ok(first!.basis.some((b) => /2 people/.test(b) && /not an official rule/.test(b)));
});

test("a negative or fractional dependants count cannot shrink or bend the buffer", () => {
  assert.equal(list(base({ dependants: -3 }))[0]!.target, 6000);
  assert.equal(list(base({ dependants: 1.9 }))[0]!.target, 6000 * 1.25);
});

test("a met emergency fund is omitted", () => {
  const c = list(base({ cash: cash(2000, 6000) }));
  assert.ok(!c.some((x) => x.kind === "emergency"));
});

test("a small Goal named Emergency fund does NOT hide the emergency candidate; only a met buffer does", () => {
  const withIt = list(base({ existing: [{ name: "emergency FUND" }] }));
  assert.equal(withIt[0]!.kind, "emergency");
  assert.equal(withIt[0]!.target, 6000);
});

test("a Goal with purpose emergency takes the candidate up; the buffer gap still spends the surplus", () => {
  const taken = list(base({ existing: [{ name: "Anything", purpose: "emergency" }] }));
  assert.ok(!taken.some((x) => x.kind === "emergency"));
  assert.ok(taken.some((x) => x.kind === "long-horizon"));
});

test("an existing Goal suppresses its same-named non-emergency candidate (name match is a known limitation)", () => {
  const withIt = list(base({ existing: [{ name: "long-term SAVINGS" }] }));
  assert.ok(!withIt.some((x) => x.kind === "long-horizon"));
  const without = list(base());
  const emergency = (c: typeof without) => c.find((x) => x.kind === "emergency")!.target;
  assert.equal(emergency(withIt), emergency(without));
});

test("the XX pack yields no tax-advantaged candidate", () => {
  assert.ok(!list(base()).some((x) => x.kind === "tax-advantaged"));
});

test("an exemption is not savings space: Germany yields none", () => {
  assert.ok(!list(base({ jurisdiction: DE, currency: "EUR" })).some((x) => x.kind === "tax-advantaged"));
});

test("a dated wrapper becomes a candidate, capped by the surplus, in order", () => {
  const c = list(base({ jurisdiction: GB, cash: cash(1500, 6000) }));
  assert.deepEqual(c.map((x) => x.kind), ["tax-advantaged"]);
  assert.equal(c[0]!.target, 18000);
  assert.ok(c[0]!.basis.some((b) => /last checked in 2026/.test(b)));
  /* nothing of the surplus is left once the wrapper has taken it */
  const roomy = list(base({ jurisdiction: GB, cash: cash(5000, 6000) }));
  assert.equal(roomy[0]!.target, 20000);
});

test("an allowance in another currency is left out, not converted", () => {
  assert.ok(!list(base({ jurisdiction: GB, currency: "EUR" })).some((x) => x.kind === "tax-advantaged"));
});

test("the long-horizon candidate is sized from what the rungs above leave", () => {
  /* surplus 2000, gap 6000/12 = 500 -> 1500 a month, 15 years */
  const c = list(base());
  const long = c.find((x) => x.kind === "long-horizon")!;
  assert.equal(long.target, 1500 * 12 * 15);
  assert.equal(long.by, "2041-01-01");
});

test("no long-horizon candidate when the surplus is not positive", () => {
  assert.ok(!list(base({ cash: cash(-200, 6000) })).some((x) => x.kind === "long-horizon"));
  assert.ok(!list(base({ cash: cash(0, 6000) })).some((x) => x.kind === "long-horizon"));
  /* the buffer asks 500 a month of a 300 surplus: nothing is left */
  assert.ok(!list(base({ cash: cash(300) })).some((x) => x.kind === "long-horizon"));
});

test("withheld cash withholds the ladder", () => {
  assert.deepEqual(goalLadder(base({ cash: { withheld: "no closed month" } })), { withheld: "no closed month" });
});

test("an unknown buffer makes no claim about a gap", () => {
  const c = list(base({ cash: { surplus: 1000, emergency: { withheld: "none" } } }));
  assert.deepEqual(c.map((x) => x.kind), ["long-horizon"]);
});

/* NOT-APPLICABLE IS DATA (khipu-private#292): every kind considered and not offered says why. */
const why = (i: LadderInput) => {
  const l = goalLadder(i);
  assert.ok("notApplicable" in l);
  return l.notApplicable;
};

test("a met buffer is not applicable, and says so", () => {
  const n = why(base({ cash: cash(2000, 6000) }));
  assert.deepEqual(n.filter((x) => x.kind === "emergency").map((x) => x.reason), ["You already have one: your savings cover the months of spending you chose as your safety net."]);
});

test("an emergency Goal already taken up is not applicable either, and an unmet unfunded buffer is not listed", () => {
  const taken = why(base({ existing: [{ name: "Anything", purpose: "emergency" }] }));
  assert.match(taken.find((x) => x.kind === "emergency")!.reason, /already have a Goal/);
  assert.ok(!why(base()).some((x) => x.kind === "emergency"));
});

test("a pack with no dated wrapper says so under tax-advantaged", () => {
  const n = why(base());
  assert.match(n.find((x) => x.kind === "tax-advantaged")!.reason, /where you pay tax/);
  assert.ok(why(base({ jurisdiction: DE, currency: "EUR" })).some((x) => x.kind === "tax-advantaged"));
});

test("a wrapper that no surplus is left to fill is not applicable, with that reason", () => {
  const n = why(base({ jurisdiction: GB, cash: cash(300) }));
  assert.match(n.find((x) => x.kind === "tax-advantaged")!.reason, /Nothing is left each month/);
});

test("no surplus left, or an existing Goal of that name, rules long-horizon out with its reason", () => {
  assert.match(why(base({ cash: cash(300) })).find((x) => x.kind === "long-horizon")!.reason, /Nothing is left each month/);
  assert.match(why(base({ existing: [{ name: "Long-term savings" }] })).find((x) => x.kind === "long-horizon")!.reason, /already one of your Goals/);
});

test("a kind that is offered is never also listed as not applicable", () => {
  const l = goalLadder(base({ jurisdiction: GB, cash: cash(5000, 6000) }));
  assert.ok("candidates" in l);
  const offered = new Set(l.candidates.map((c) => c.kind));
  for (const n of l.notApplicable) assert.ok(!offered.has(n.kind), n.kind);
});
