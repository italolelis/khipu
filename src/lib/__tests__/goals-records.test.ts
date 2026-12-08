import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { deleteGoal, saveGoal } from "@/lib/goals/records";
import { goalsFrom } from "@/lib/goals";
import { getFinanceData } from "@/db/queries";

/* ---------------------------------------------------------------------------
   Recording a Goal, and the refusals that keep its progress honest.

   THE DEFECT THIS FILE WAS WRITTEN FOR: a refused edit used to strip the Goal's
   Funding source before it decided to refuse. The reader saw "cannot fund a
   goal", cancelled, and found a Goal reporting no progress — arriving at the
   exact state this feature exists to make legible, by way of an error message.
   Nothing could catch it, because the logic lived inside a `"use server"`
   action that resolves identity from a cookie. Moving it under `lib/` is what
   made it testable, so the test comes with the move.

   EVERY FIXTURE AND EVERY READ-BACK GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS — wip/147-ai-goals moved it off `@/db`'s
   raw SQLite builder, which is what `scripts/pg-pending.txt` listed it for.
   `src/lib/__tests__/categories.test.ts` is the pattern this copies: not one
   assertion below changed, only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "99999999-9999-4999-8999-999999999998";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "goals@example.invalid" });

let seq = 0;
async function account(name: string, kind: string, balance: number, currency = "EUR") {
  const { id } = await scope.store.accounts.create({
    sourceKey: `goals-acct-${seq++}`, name, institution: null, kind, currency,
  });
  await scope.store.balances.record({ accountId: id, date: "2026-08-01", balance });
  return id;
}

const progressOf = async (id: string) =>
  goalsFrom(await getFinanceData(scope)).goals.find((g) => g.id === id)?.progress ?? null;

test("a Goal is saved with its funding, and reads its progress back from it", async () => {
  const savings = await account("Roof savings", "savings", 2_500);
  const r = await saveGoal(scope, null, { name: "New roof", target: 10_000, fundedBy: [savings] });

  assert.ok(r.ok);
  assert.equal(await progressOf(r.id), 2_500);
});

test("AN ACCOUNT NOBODY HAS A BALANCE FOR WITHHOLDS PROGRESS, not 0 of the target", async () => {
  /* The read model reads a missing balance as 0, so only the whole path from the
     store can show that the Goal does not take that 0 for a measurement. */
  const { id: depot } = await scope.store.accounts.create({
    sourceKey: `goals-acct-${seq++}`, name: "Depot cash", institution: null,
    kind: "savings", currency: "EUR",
  });
  const made = await saveGoal(scope, null, { name: "Deposit", target: 5_000, fundedBy: [depot] });
  assert.ok(made.ok);

  const g = goalsFrom(await getFinanceData(scope)).goals.find((x) => x.id === made.id)!;
  assert.equal(g.progress, null);
  assert.match(g.withheld!, /Depot cash left out — no balance is known/);
});

test("A REFUSED EDIT LEAVES THE FUNDING SOURCE ALONE", async () => {
  /* The whole point of this file. The refusal has to be decided before anything
     is deleted, or the error message is itself the damage. */
  const pot = await account("Sabbatical pot", "savings", 6_000);
  const card = await account("Amex", "credit", -400);
  const made = await saveGoal(scope, null, { name: "Sabbatical", target: 20_000, fundedBy: [pot] });
  assert.ok(made.ok);
  assert.equal(await progressOf(made.id), 6_000);

  const refused = await saveGoal(scope, made.id, {
    name: "Sabbatical", target: 20_000, fundedBy: [pot, card],
  });

  assert.equal(refused.ok, false);
  assert.equal(await progressOf(made.id), 6_000, "a refused edit stripped the goal's funding");
});

test("a credit account is refused, and the refusal says why rather than just no", async () => {
  const card = await account("Card", "credit", -100);
  const r = await saveGoal(scope, null, { name: "Card goal", target: 500, fundedBy: [card] });

  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /money owed, not money saved/);
});

test("AN ACCOUNT CANNOT FUND TWO GOALS, which is what makes the page's total summable", async () => {
  const shared = await account("Shared", "savings", 1_000);
  const first = await saveGoal(scope, null, { name: "First", target: 2_000, fundedBy: [shared] });
  assert.ok(first.ok);

  const second = await saveGoal(scope, null, { name: "Second", target: 3_000, fundedBy: [shared] });

  assert.equal(second.ok, false);
  assert.match((second as { message: string }).message, /already funds another goal/);
});

test("a Goal keeps its own accounts when edited — it does not collide with itself", async () => {
  const pot = await account("Keeps", "savings", 400);
  const made = await saveGoal(scope, null, { name: "Keeps", target: 900, fundedBy: [pot] });
  assert.ok(made.ok);

  const again = await saveGoal(scope, made.id, { name: "Renamed", target: 900, fundedBy: [pot] });

  assert.ok(again.ok);
  assert.equal(await progressOf(made.id), 400);
});

test("a note the form cannot set survives an edit", async () => {
  /* `note` used to be on the draft and was never sent, so every edit wrote null
     over whatever was there. Seeded goals carry notes. */
  const made = await saveGoal(scope, null, { name: "Noted", target: 100, fundedBy: [] });
  assert.ok(made.ok);
  // `scope.store.goals.update` is the store's own CRUD surface, which — unlike
  // `saveGoal`'s draft — has no opinion about which columns a form can send.
  await scope.store.goals.update(made.id, { note: "why this matters" });

  await saveGoal(scope, made.id, { name: "Noted again", target: 200, fundedBy: [] });

  const row = await scope.store.goals.find(made.id);
  assert.equal(row?.note, "why this matters", "editing a goal erased its note");
  assert.equal(row?.name, "Noted again");
});

test("a Goal can be removed, and its accounts are untouched", async () => {
  const pot = await account("Doomed", "savings", 50);
  const made = await saveGoal(scope, null, { name: "Doomed", target: 100, fundedBy: [pot] });
  assert.ok(made.ok);

  await deleteGoal(scope, made.id);

  assert.equal(await scope.store.goals.find(made.id), undefined);
  assert.ok(
    (await getFinanceData(scope)).accounts.some((a) => a.id === pot),
    "removing a goal took its funding account with it",
  );
});

test("an unowned Goal is refused rather than silently doing nothing", async () => {
  const other = "99999999-9999-4999-8999-999999999997";
  await scopeFor(other).store.users.ensure({ email: "other-goals@example.invalid" });
  const made = await saveGoal(scope, null, { name: "Mine", target: 100, fundedBy: [] });
  assert.ok(made.ok);

  await assert.rejects(() => deleteGoal(scopeFor(other), made.id), /not yours/i);
});
