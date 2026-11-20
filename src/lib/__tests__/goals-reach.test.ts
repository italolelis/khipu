import assert from "node:assert/strict";
import { test } from "node:test";
import { planGoals, type GoalInput } from "@/lib/goals/plan";
import type { CashContext, Reach, SetReach } from "@/lib/goals/reach";

/* ---------------------------------------------------------------------------
   Reachable: one surplus across competing Goals.

   THE FAILURE THIS FILE GUARDS IS A SET THAT LOOKS FINE ONE CARD AT A TIME.
   Three Goals each affordable beside the monthly surplus are jointly impossible
   when they all draw on it, and no per-card test can see that. So the cases are
   about the pool: who is served first, what is left, and who is named when it
   runs out — by id, because a message cannot be matched against a card.

   THE OTHER FAILURE IS COUNTING SAVING TWICE. A standing transfer into a Funding
   source is already out of the surplus (it is `invest`, inside Committed), so a
   Goal must be measured against the surplus PLUS what already funds it.

   TODAY IS A PARAMETER and every amount a literal: a goal due in exactly twelve
   months is `target / 12` a month, which keeps the arithmetic checkable by eye.
--------------------------------------------------------------------------- */

const TODAY = "2026-01-01";
const eur = (id: string, balance = 0) => ({
  id, name: id, currency: "EUR", balance, baseBalance: balance,
});

/** A Goal needing `perMonth` over twelve months, due on `date`-ish. */
const goal = (id: string, perMonth: number, over: Partial<GoalInput> = {}): GoalInput => ({
  id, name: id.toUpperCase(), target: perMonth * 12, targetDate: "2027-01-01",
  funding: [eur(`acct-${id}`)], credits: [], ...over,
});

const cash = (surplus: number, emergency: CashContext extends infer C
  ? C extends { emergency: infer E } ? E : never : never = { target: 0, liquid: 0 }): CashContext =>
  ({ surplus, emergency });

const plan = (goals: GoalInput[], c: CashContext | undefined) => planGoals(goals, TODAY, c);
const reachOf = (p: ReturnType<typeof plan>, id: string) => {
  const r: Reach = p.goals.find((g) => g.id === id)!.reach;
  assert.ok(!("withheld" in r), `expected a verdict for ${id}, got: ${JSON.stringify(r)}`);
  return r;
};
const setOf = (p: ReturnType<typeof plan>) => {
  const r: SetReach = p.reach;
  assert.ok(!("withheld" in r), `expected a set reading, got: ${JSON.stringify(r)}`);
  return r;
};

test("a Goal that fits the surplus is reachable, with nothing to name", () => {
  const p = plan([goal("a", 400)], cash(1_000));
  const r = reachOf(p, "a");
  assert.equal(r.status, "reachable");
  assert.equal(r.shortfall, 0);
  assert.equal(setOf(p).breaksFirst, null);
  assert.equal(setOf(p).left, 600);
});

test("THREE GOALS EACH REACHABLE ALONE ARE JOINTLY IMPOSSIBLE", () => {
  // 500 a month of surplus; each Goal wants 300. Alone: fine. Together: 900.
  const p = plan([
    goal("a", 300, { targetDate: "2027-01-01" }),
    goal("b", 300, { targetDate: "2027-02-01", target: 300 * 13 }),
    goal("c", 300, { targetDate: "2027-03-01", target: 300 * 14 }),
  ], cash(500));
  for (const id of ["a", "b", "c"]) assert.equal(reachOf(p, id).individually, true, id);
  const s = setOf(p);
  assert.equal(s.jointlyImpossible, true);
  assert.equal(s.breaksFirst, "b");
  assert.equal(reachOf(p, "a").status, "reachable");
  const b = reachOf(p, "b");
  assert.equal(b.status, "at-risk");
  assert.equal(Math.round(b.shortfall), 100, "300 wanted, 200 left");
  assert.deepEqual(s.order, ["a", "b", "c"]);
});

test("a Goal that does not fit does not drain the pool for the ones behind it", () => {
  const p = plan([
    goal("a", 1_200, { targetDate: "2027-01-01" }),
    goal("b", 100, { targetDate: "2027-02-01", target: 100 * 13 }),
  ], cash(500));
  assert.equal(reachOf(p, "a").status, "unreachable");
  assert.equal(reachOf(p, "b").status, "reachable");
  assert.equal(setOf(p).breaksFirst, "a");
  assert.equal(setOf(p).jointlyImpossible, false, "a alone was already out of reach");
});

test("PACE IS NEVER ADDED TO CAPACITY: it is already inside the surplus", () => {
  const credits = ["2025-08-05", "2025-09-05", "2025-10-05", "2025-11-05", "2025-12-05"].map((date) => ({
    accountId: "acct-a", date, amount: 500, currency: "EUR", baseAmount: 500,
    counterparty: "Own current account", description: "Transfer", peerAccountId: null,
  }));
  // Standing Pace equals the 500 required; the surplus is only 200.
  const p = plan([goal("a", 500, { credits })], cash(200));
  const pace = p.goals[0]!.pace;
  assert.ok(!("withheld" in pace) && pace.standing.perMonth >= 400, "the pace is real");
  const r = reachOf(p, "a");
  assert.notEqual(r.status, "reachable");
  assert.equal(r.available, 200);
});

test("THE EMERGENCY FUND IS SERVED BEFORE A GOAL WITH AN EARLIER DATE", () => {
  // Gap 12,000 over twelve months asks 1,000: the whole surplus.
  const withBuffer = plan(
    [goal("early", 500, { targetDate: "2026-07-01", target: 500 * 6 })],
    cash(1_000, { target: 12_000, liquid: 0 }),
  );
  const e = withBuffer.reach;
  assert.ok(!("withheld" in e) && "taken" in e.emergency);
  assert.equal(e.emergency.taken, 1_000);
  const r = reachOf(withBuffer, "early");
  assert.notEqual(r.status, "reachable");
  assert.equal(r.behindEmergency, true, "the reason is the buffer, not the Goal");
  assert.equal(setOf(withBuffer).breaksFirst, "early");

  // With the buffer built, the same Goal fits.
  const built = plan(
    [goal("early", 500, { targetDate: "2026-07-01", target: 500 * 6 })],
    cash(1_000, { target: 12_000, liquid: 12_000 }),
  );
  assert.equal(reachOf(built, "early").status, "reachable");
  assert.equal(reachOf(built, "early").behindEmergency, false);
});

test("a Goal reachable only by taking the whole surplus says what that costs the others", () => {
  const p = plan([
    goal("a", 500, { targetDate: "2027-01-01" }),
    goal("b", 100, { targetDate: "2027-02-01", target: 100 * 13 }),
  ], cash(500));
  const a = reachOf(p, "a");
  assert.equal(a.status, "reachable");
  assert.deepEqual(a.consumesAll?.map((o) => o.id), ["b"]);
  assert.equal(a.consumesAll?.[0]?.needed, 100);
  assert.equal(reachOf(p, "b").status, "unreachable");

  // Leaving room for the rest says nothing.
  assert.equal(reachOf(plan([goal("a", 300), goal("b", 100, { targetDate: "2027-02-01", target: 1300 })], cash(500)), "a").consumesAll, null);
});

test("the surplus unknown is a stated reason, never a zero", () => {
  const p = plan([goal("a", 100)], { withheld: "no closed month of cashflow yet" });
  const r = p.goals[0]!.reach;
  assert.ok("withheld" in r && /closed month/.test(r.withheld));
  assert.ok("withheld" in p.reach);
  const unread = plan([goal("a", 100)], undefined);
  assert.ok("withheld" in unread.goals[0]!.reach);
});

test("a negative surplus leaves nothing to draw on", () => {
  const r = reachOf(plan([goal("a", 100)], cash(-300)), "a");
  assert.equal(r.status, "unreachable");
  assert.equal(r.available, 0);
});

test("a Goal with no Required funding has no verdict, and the reason is its own", () => {
  const p = plan([goal("a", 100, { targetDate: undefined })], cash(1_000));
  const r = p.goals[0]!.reach;
  assert.ok("withheld" in r && /no target date/.test(r.withheld));
});

test("an unknown buffer is stated and does not stop the Goals being allocated", () => {
  const p = plan([goal("a", 100)], cash(500, { withheld: "no living costs to size a buffer from" }));
  assert.equal(reachOf(p, "a").status, "reachable");
  const s = setOf(p);
  assert.ok("withheld" in s.emergency);
});
