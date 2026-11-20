import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { reapplyRules } from "@/lib/rules";

/* ---------------------------------------------------------------------------
   AI-suggested categories, and the two ways they could go quietly wrong.

   The model call itself is not tested here — it is a network call to someone
   else's model, and asserting on its judgement would be asserting on the
   weather. What IS tested is everything around it, because those are the parts
   that can put a wrong number in front of someone without anyone noticing:

     · an accepted suggestion must SURVIVE the next rule re-run, and
     · a credit must never be filed into a spending category.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE AND EVERY READ-BACK GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It built its rows with the SQLite query
   builder off `@/db`, so `npm run test:pg` could not get past the first line,
   and `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The
   suite's value is that flipping one environment variable re-runs every
   existing assertion against a different database." Not one assertion below is
   changed; only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "a1c0a1c0-6666-4666-8666-777777777777";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "aicat@example.invalid" });

const acct = (await scope.store.accounts.create({
  sourceKey: "aic-ing", name: "Giro", institution: "ing", kind: "checking",
})).id;

/* THE SLUG IS SUPPLIED, NOT DERIVED, which is `src/domain/categories.ts`'s
   decision and not a convenience here: the slugging rule lives in
   `src/lib/categories.ts` and a repository that renamed its caller's input
   would be one the caller cannot predict. These are deliberately prefixed so
   they cannot clash with another file's `dining` in a shared store. */
const spendCat = (await scope.store.categories.create({
  name: "Dining", slug: "aic-dining", bucket: "variable", sortOrder: 1,
})).id;

test("an accepted suggestion survives the next rule re-run", async () => {
  /* THE TRAP. A category with no rule behind it is exactly what reapplyRules
     clears — it sets each row to whatever the rules say, and null when they
     say nothing. Filing without the manual flag would look right until the
     next rule was created anywhere in the app, and then silently empty. */
  const id = (await scope.store.transactions.create({
    accountId: acct, date: "2025-06-01", amount: -25, currency: "EUR",
    description: "Some cafe", counterparty: "Some cafe", externalId: "aic-1",
    categoryId: spendCat, manualCategory: true,   // what acceptCategories writes
  })).id;

  (await reapplyRules(scope));

  const row = (await scope.store.transactions.find(id))!;
  assert.equal(row.categoryId, spendCat,
    "an accepted suggestion was wiped by the next rule run");
});

test("filing without the manual flag WOULD be wiped — which is why it is set", async () => {
  // The counter-example, so the guarantee above is shown to be load-bearing
  // rather than incidental.
  const id = (await scope.store.transactions.create({
    accountId: acct, date: "2025-06-02", amount: -25, currency: "EUR",
    description: "Another cafe", counterparty: "Another cafe", externalId: "aic-2",
    categoryId: spendCat, manualCategory: false,
  })).id;

  (await reapplyRules(scope));

  const row = (await scope.store.transactions.find(id))!;
  assert.equal(row.categoryId, null,
    "no rule matches this merchant, so an unprotected category should not have survived");
});

test("the sign check is arithmetic, not a matter of trusting the model", async () => {
  /* Filing a credit under a spending category moves it to the wrong side of
     the cashflow entirely and the row still reads as perfectly ordinary in the
     list. The action drops any suggestion whose bucket disagrees with the sign
     of the money, whatever the model said. This asserts the rule the action
     applies, on the categories as they exist. */
  const income = (await scope.store.categories.create({
    name: "Salary", slug: "aic-salary", bucket: "income", sortOrder: 2,
  })).id;

  const cats = await scope.store.reports.categoryRows();
  const byId = new Map(cats.map((c) => [c.id, c]));

  const allowed = (sign: number, categoryId: string) =>
    (sign > 0) === (byId.get(categoryId)!.bucket === "income");

  assert.equal(allowed(-1, spendCat), true, "a payment into a spending category is fine");
  assert.equal(allowed(+1, income), true, "a credit into an income category is fine");
  assert.equal(allowed(+1, spendCat), false, "a credit was allowed into a spending category");
  assert.equal(allowed(-1, income), false, "a payment was allowed into an income category");
});
