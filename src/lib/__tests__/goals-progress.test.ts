import assert from "node:assert/strict";
import { test } from "node:test";
import { goalInputs } from "@/lib/goals";
import { NO_FUNDING_SOURCE, planGoals, type GoalInput } from "@/lib/goals/plan";
import type { FinanceData } from "@/lib/schema";

/* A FIXED CLOCK, and this file barely uses it: what is BEHIND a Goal does not
   depend on the date. The date-dependent half — distance, months left, the
   monthly figure — is `goals-funding.test.ts`. */
const TODAY = "2026-08-24";

/* ---------------------------------------------------------------------------
   What a Goal has behind it.

   THE FAILURE THIS FILE GUARDS IS A CONFIDENT ZERO. Every case below has a
   version where the honest answer is "cannot say" and the tempting one is "0",
   and the two are indistinguishable on screen: one says the app looked and
   found nothing saved, the other says it could not look. A reader who has
   money in an unlinked account and is shown €0 has been told something false
   about their own finances.

   The second failure is the total. Progress is only summable because an account
   funds at most one Goal — the database refuses the second link — so a test
   here pins the sum against the arrangement that would double count if it did
   not.
--------------------------------------------------------------------------- */

const eur = (id: string, name: string, balance: number) => ({
  id, name, currency: "EUR", balance, baseBalance: balance,
});

const goal = (over: Partial<GoalInput> = {}): GoalInput => ({
  id: "g1", name: "New roof", target: 10_000, targetDate: "2027-06-01", funding: [], ...over,
});

test("A GOAL WITH NO FUNDING SOURCE HAS NO PROGRESS, not a progress of zero", () => {
  /* The whole reason `current` stopped being a column. A reader who has not yet
     linked an account has not told the app they have saved nothing — they have
     told it nothing at all, and those are different claims about their money. */
  const [g] = planGoals([goal()], TODAY).goals;

  assert.equal(g!.progress, null, "an unlinked Goal reported a figure");
  assert.equal(g!.withheld, NO_FUNDING_SOURCE);
});

test("progress is the funding accounts' balances, and moves when they move", () => {
  const before = planGoals([goal({ funding: [eur("a1", "Savings", 2_500)] })], TODAY).goals[0];
  const after = planGoals([goal({ funding: [eur("a1", "Savings", 4_000)] })], TODAY).goals[0];

  assert.equal(before!.progress, 2_500);
  assert.equal(after!.progress, 4_000);
});

test("several accounts fund one Goal, and progress is their sum", () => {
  const [g] = planGoals([goal({
    funding: [eur("a1", "Savings", 2_500), eur("a2", "Instant access", 1_500)],
  })], TODAY).goals;

  assert.equal(g!.progress, 4_000);
  assert.deepEqual(g!.fundedBy.map((a) => a.name), ["Savings", "Instant access"]);
});

test("AN UNCONVERTIBLE ACCOUNT IS LEFT OUT AND NAMED, never added at par", () => {
  /* The glossary's own rule for Unconvertible: never added to a total at par,
     reported separately, and named both on the total it is missing from and on
     the thing that holds it. Converting at 1:1 is the bug that overstated net
     worth and looked entirely fine on screen. */
  const [g] = planGoals([goal({
    funding: [
      eur("a1", "Savings", 2_500),
      { id: "a2", name: "Offshore", currency: "XYZ", balance: 900, baseBalance: null },
    ],
  })], TODAY).goals;

  assert.equal(g!.progress, 2_500, "an unconvertible balance reached the figure");
  assert.deepEqual(g!.unconvertible, [{ name: "Offshore", currency: "XYZ", balance: 900 }]);
});

test("a Goal whose every funding account is unconvertible withholds, and says which currency", () => {
  /* Distinct from the case above and from the unlinked case, because falling
     through to zero here would report a Goal that HAS money as having none. */
  const [g] = planGoals([goal({
    funding: [{ id: "a2", name: "Offshore", currency: "XYZ", balance: 900, baseBalance: null }],
  })], TODAY).goals;

  assert.equal(g!.progress, null);
  assert.match(g!.withheld!, /XYZ/);
});

test("a Goal already met keeps reporting what is behind it", () => {
  const [g] = planGoals([goal({ target: 1_000, funding: [eur("a1", "Savings", 1_400)] })], TODAY).goals;

  assert.equal(g!.progress, 1_400, "progress was clamped to the target");
});

test("THE TOTAL COUNTS EACH ACCOUNT ONCE, which is only true because one funds one Goal", () => {
  /* Two Goals, two accounts. If a future change ever allowed one account to
     fund two Goals, each would report its whole balance and this total would
     count that money twice — both figures individually plausible, the sum
     silently wrong. The database refuses the second link; this asserts the
     arithmetic that assumption buys. */
  const plan = planGoals([
    goal({ id: "g1", name: "New roof", target: 10_000, funding: [eur("a1", "Savings", 2_500)] }),
    goal({ id: "g2", name: "Sabbatical", target: 20_000, funding: [eur("a2", "Reserve", 6_000)] }),
  ], TODAY);

  assert.equal(plan.totalProgress, 8_500);
  assert.equal(plan.totalTarget, 30_000);
});

test("a withheld Goal is excluded from the total and named, rather than counted as zero", () => {
  const plan = planGoals([
    goal({ id: "g1", name: "New roof", funding: [eur("a1", "Savings", 2_500)] }),
    goal({ id: "g2", name: "Sabbatical", target: 20_000 }),
  ], TODAY);

  assert.equal(plan.totalProgress, 2_500);
  assert.equal(plan.totalTarget, 30_000, "an unmeasurable Goal dropped its target from the total");
  assert.deepEqual(plan.excluded.map((e) => e.name), ["Sabbatical"]);
  assert.equal(plan.excluded[0]!.partial, false);
});

test("A PARTLY UNCONVERTIBLE GOAL IS NAMED ON THE TOTAL TOO, not only on its own card", () => {
  /* The glossary's rule for Unconvertible has two halves — named "both on the
     total it is missing from and on the thing that holds it" — and only the
     second was being done. A Goal reporting the half it could convert appeared
     nowhere near the total, so the total was short by the other half with
     nothing on screen saying so. Silent understatement, which is the failure
     the rule exists to prevent. */
  const plan = planGoals([goal({
    funding: [
      eur("a1", "Savings", 2_500),
      { id: "a2", name: "Offshore", currency: "XYZ", balance: 900, baseBalance: null },
    ],
  })], TODAY);

  assert.equal(plan.totalProgress, 2_500);
  assert.equal(plan.excluded.length, 1, "a partly converted Goal was missing from the caveat");
  assert.equal(plan.excluded[0]!.partial, true, "it is short of a figure, not without one");
  assert.match(plan.excluded[0]!.reason, /Offshore/);
});

test("AN ACCOUNT WITH NO KNOWN BALANCE IS LEFT OUT AND NAMED, beside the figure that is known", () => {
  const plan = planGoals([goal({
    funding: [
      eur("a1", "Savings", 2_500),
      { id: "a2", name: "Depot cash", currency: "EUR", balance: null, baseBalance: null },
    ],
  })], TODAY);

  assert.equal(plan.goals[0]!.progress, 2_500);
  assert.deepEqual(plan.goals[0]!.unknownBalance, ["Depot cash"]);
  assert.deepEqual(plan.goals[0]!.unconvertible, [], "a missing balance was blamed on a missing rate");
  assert.equal(plan.excluded[0]!.partial, true);
  assert.match(plan.excluded[0]!.reason, /Depot cash left out — no balance is known/);
});

test("A DERIVED BALANCE FUNDS A GOAL LIKE A REPORTED ONE; only an absent one is unknown", () => {
  const account = (id: string, balanceSource?: "reported" | "derived") => ({
    id, name: id, kind: "savings" as const, currency: "EUR", balance: 100, baseBalance: 100, balanceSource,
    ...(balanceSource ? {} : { balanceWithheld: "Nothing is recorded for this account." }),
  });
  const data: Pick<FinanceData, "goals" | "accounts"> = {
    goals: [{ id: "g1", name: "New roof", target: 10_000, fundedBy: ["said", "summed", "neither"] }],
    accounts: [account("said", "reported"), account("summed", "derived"), account("neither")],
  };

  assert.deepEqual(goalInputs(data)[0]!.funding.map((a) => [a.balance, a.baseBalance]), [
    [100, 100], [100, 100], [null, null],
  ]);
});

test("a fully measured set names nothing as excluded", () => {
  const plan = planGoals([goal({ funding: [eur("a1", "Savings", 2_500)] })], TODAY);

  assert.deepEqual(plan.excluded, []);
});

test("an open-ended Goal is read like any other — a missing date is not a missing figure", () => {
  const [g] = planGoals([goal({ targetDate: undefined, funding: [eur("a1", "Savings", 300)] })], TODAY).goals;

  assert.equal(g!.progress, 300);
  assert.equal(g!.targetDate, undefined);
  assert.equal(g!.withheld, null);
});

test("no goals is an empty plan, not a crash or a zero-length lie", () => {
  const plan = planGoals([], TODAY);

  assert.deepEqual(plan.goals, []);
  assert.equal(plan.totalProgress, 0);
  assert.equal(plan.excluded.length, 0);
});
