import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { findOwnNameLegs } from "@/lib/transfers";
import { ownNameSpending } from "@/lib/own-name-spending";
import { isOwnName } from "@/lib/text-match";
import { ownNameSpendingNote } from "@/lib/own-transfers";

/* ---------------------------------------------------------------------------
   A CATEGORY THAT HOLDS PAYMENTS TO THE OWNER'S OWN NAME IS COUNTED AS SPENDING.

   FOUND IN TESTING. A Rule files a payment to the owner's own name under a
   "Transfer" Category in the Variable Bucket, and ADR-0029 lets a Rule outrank the
   own-name guess — so the leg is neither flagged internal nor kept out of
   discretionary spending, and a month's "all choice" included the owner moving
   their own money. The precedence stands; what was missing was any word on
   /cashflow that this Category is being counted as spending. This is the read
   that finds the Categories to say it about.
--------------------------------------------------------------------------- */

const USER = randomUUID();
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "own-name@example.invalid", name: "Ada Lovelace" });

const bank = (await scope.store.accounts.create({
  sourceKey: "on-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;
const category = (name: string, bucket: "fixed" | "variable" | "invest" | "income") =>
  scope.store.categories.create({ name, slug: `on-${name.toLowerCase()}`, bucket }).then((c) => c.id);
const transfer = await category("Transfer", "variable");
const groceries = await category("Groceries", "variable");
const pay = await category("Salary", "income");

let seq = 0;
const row = (date: string, amount: number, counterparty: string, categoryId: string, isInternal = false) =>
  scope.store.transactions.create({
    accountId: bank, date, amount, currency: "EUR", description: counterparty, counterparty,
    externalId: `on-${seq++}`, categoryId, isInternal,
  });

await row("2026-06-02", -400, "Ada Lovelace", transfer);
await row("2026-06-09", -250, "ada lovelace", transfer);
await row("2026-06-20", 100, "Ada Lovelace", transfer);
/* Not counted: an internal leg, another month, a one-word name, another Bucket, someone else. */
await row("2026-06-11", -300, "Ada Lovelace", transfer, true);
await row("2026-07-02", -400, "Ada Lovelace", transfer);
await row("2026-06-12", -35, "Ada", groceries);
await row("2026-06-13", 3000, "Ada Lovelace", pay);
await row("2026-06-14", -45, "Example Market", groceries);

const names = new Map([[transfer, "Transfer"], [groceries, "Groceries"], [pay, "Salary"]]);

test("a Variable Category holding the owner's name is named, with how many payments", async () => {
  assert.deepEqual(await ownNameSpending(scope, "2026-06", names), [
    { categoryId: transfer, category: "Transfer", count: 3 },
  ]);
});

test("a month with none says nothing, and so does an owner with no name on file", async () => {
  assert.deepEqual(await ownNameSpending(scope, "2026-08", names), []);
  const anon = scopeFor(randomUUID());
  await anon.store.users.ensure({ email: "anon@example.invalid" });
  assert.deepEqual(await ownNameSpending(anon, "2026-06", new Map()), []);
});

test("it reads a name the way netting does: two or more words, every one the owner's", async () => {
  assert.equal(isOwnName("Ada Lovelace", "Ada Lovelace"), true);
  assert.equal(isOwnName("LOVELACE  ada", "Ada Lovelace"), true);
  assert.equal(isOwnName("Ada", "Ada Lovelace"), false);
  assert.equal(isOwnName("Ada Byron", "Ada Lovelace"), false);
  assert.equal(isOwnName(null, "Ada Lovelace"), false);

  /* THE SAME ANSWER AS THE PASS THAT FLAGS THE LEG, asked of a row no Rule files: it
     is found as an own-name leg exactly when this says it names the owner. */
  const lone = await scope.store.transactions.create({
    accountId: bank, date: "2026-09-01", amount: -10, currency: "EUR", description: "Ada Lovelace",
    counterparty: "Ada Lovelace", externalId: `on-${seq++}`,
  });
  const legs = await findOwnNameLegs(scope);
  assert.ok(legs.some((l) => l.id === lone.id), "netting no longer reads this name as the owner's");
});

test("THE NOTICE NAMES WHAT THE READ ESTABLISHES, not who filed the payment", () => {
  /* FOUND IN REVIEW. The notice said "A Rule files them there", and a payment filed by hand
     under the same Variable Category reads identically here: the read counts rows by Category
     and by name, and does not say what filed them. So the sentence claims only that the rows
     are in a Variable Category, to or from the owner's name, and counted as spending. */
  const note = ownNameSpendingNote([{ categoryId: transfer, category: "Transfer", count: 3 }]);
  assert.match(note, /Transfer \(3 payments\)/);
  assert.match(note, /Variable Bucket/);
  assert.doesNotMatch(note, /\bRule\b/);
});
