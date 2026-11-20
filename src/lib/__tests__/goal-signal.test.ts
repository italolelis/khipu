import assert from "node:assert/strict";
import { test } from "node:test";
import { planGoals, type GoalInput } from "@/lib/goals/plan";
import type { CashContext } from "@/lib/goals/reach";
import { goalSignals } from "@/lib/goals/signal";
import { rankSignals, type Signal } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   A Goal falling behind, on the overview.

   WHAT THIS GUARDS IS THE RANKING, NOT THE FACT OF A FINDING. A Goal behind
   schedule has no honest euro value; if one ever leaked in as `annualValue` it
   would move "total on the table" and rank beside a yield. So the cases are
   which Goals speak, which side of the report they land on, and that the total
   does not notice them.
--------------------------------------------------------------------------- */

const TODAY = "2026-01-01";
const acct = (id: string, balance = 0) => ({
  id, name: id, currency: "EUR", balance, baseBalance: balance,
});
const goal = (id: string, perMonth: number, over: Partial<GoalInput> = {}): GoalInput => ({
  id, name: id.toUpperCase(), target: perMonth * 12, targetDate: "2027-01-01",
  funding: [acct(`a-${id}`)], credits: [], ...over,
});
const cash = (surplus: number): CashContext => ({ surplus, emergency: { target: 0, liquid: 0 } });
const signals = (goals: GoalInput[], surplus = 1000) =>
  goalSignals(planGoals(goals, TODAY, cash(surplus)), "EUR");

test("a reachable Goal produces nothing", () => {
  assert.deepEqual(signals([goal("a", 500)]), []);
});

test("a met Goal produces nothing", () => {
  const met = goal("a", 500, { funding: [acct("a-a", 6000)] });
  assert.deepEqual(signals([met]), []);
});

test("a Goal with no verdict produces nothing: a gap in the data is not a finding", () => {
  assert.deepEqual(goalSignals(planGoals([goal("a", 500)], TODAY, undefined), "EUR"), []);
  assert.deepEqual(signals([goal("a", 500, { targetDate: undefined })]), []);
});

test("an at-risk Goal is medium, an unreachable one high, each with the figures it rests on", () => {
  // 1000 a month of surplus: A takes 600, leaving 400 for B (needs 600: at risk) and C (needs 5000: unreachable).
  const out = signals([goal("a", 600), goal("b", 600, { targetDate: "2027-02-01" }),
    goal("c", 5000, { targetDate: "2027-03-01" })]);
  const byId = Object.fromEntries(out.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(byId).sort(), ["goal-b", "goal-c"]);
  assert.equal(byId["goal-b"].severity, "medium");
  assert.equal(byId["goal-c"].severity, "high");
  assert.ok(byId["goal-b"].basedOn.some((x) => x.startsWith("needs ")));
  assert.ok(byId["goal-b"].basedOn.some((x) => x.startsWith("short ")));
  assert.equal(byId["goal-b"].href, "/goals#goal-b");
});

test("a Goal finding carries no annual value, and the total on the table does not move", () => {
  const money: Signal = {
    id: "idle-cash", domain: "cash", title: "t", detail: "d", annualValue: 120, basedOn: ["x"],
  };
  const goals = signals([goal("a", 600), goal("b", 600, { targetDate: "2027-02-01" })]);
  assert.ok(goals.length > 0);
  for (const g of goals) assert.equal(g.annualValue, undefined);

  const without = rankSignals([money], "EUR");
  const withGoals = rankSignals([money, ...goals], "EUR");
  assert.equal(withGoals.totalOnTheTable, without.totalOnTheTable);
  assert.deepEqual(withGoals.worthMoney, without.worthMoney);
  assert.equal(withGoals.worthAttention.length, goals.length);
});

test("the same data ranks the same way twice", () => {
  const set = [goal("a", 600), goal("b", 600, { targetDate: "2027-02-01" }),
    goal("c", 5000, { targetDate: "2027-03-01" })];
  assert.deepEqual(signals(set), signals(set));
  assert.deepEqual(signals(set).map((s) => s.id), signals([...set].reverse()).map((s) => s.id));
});
