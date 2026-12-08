import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { refile } from "@/lib/refile";
import {
  checkPattern, deleteRule, listRules, reapplyRules, ruleImpact, saveRule,
} from "@/lib/rules";

/* ---------------------------------------------------------------------------
   Editing a categorisation rule.

   THERE WAS NO WAY TO DO IT. A rule could be created from a transaction row and
   that was all: no edit, no delete, and the settings screen said "Edit with
   `npm run rules`" — which offers `add` and `apply` and nothing else. So a
   pattern typed slightly wrong was permanent short of opening the database.

   THE PATTERN IS THE DANGEROUS FIELD, and the reason is in `matches()`: a
   malformed regex is CAUGHT AND TREATED AS NO MATCH, deliberately, so one bad
   rule cannot break a whole import. That is right at import time and wrong at
   edit time — it means a typo saves cleanly, matches nothing for ever, and
   looks exactly like a rule that is simply waiting for its merchant. So the
   editor refuses what the matcher would forgive.

   AND A RULE IS RETROACTIVE. It applies to every past transaction, not just the
   next import, so saving one is a bulk edit of history. That is why every write
   here re-runs the ruleset and reports what moved.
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

const USER = "99999999-9999-4999-8999-999999999141";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "rules@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "rule-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
const tx = async (description: string, amount = 20) =>
  (await scope.store.transactions.create({
    accountId, date: "2024-03-05", amount: -amount, currency: "EUR",
    description, externalId: `rule-${seq++}`,
  })).id;

/** This scope's transactions, for a read-back. Scoped by the repository. */
const filed = () => scope.store.transactions.list();

const groceries = (await createCategory(scope, "Groceries", "variable"));
const travel = (await createCategory(scope, "Travel", "variable"));

/* ----------------------------- the pattern ------------------------------- */

test("A MALFORMED REGEX IS REFUSED HERE, because the matcher will not complain", () => {
  /* `matches()` catches the SyntaxError and returns false so one bad rule
     cannot break an import. Saved through an editor that did the same, a typo
     would match nothing for ever and be indistinguishable from a rule whose
     merchant has not shown up yet. */
  const bad = checkPattern("/rewe(/i");

  assert.equal(bad.ok, false);
  assert.match(bad.ok === false ? bad.reason : "", /Unterminated|group|regular expression/i);
});

test("a plain substring is always valid — the slashes are what make it a regex", () => {
  assert.deepEqual(checkPattern("rewe"), { ok: true });
  assert.deepEqual(checkPattern("a (b) c"), { ok: true }, "brackets are literal without slashes");
  assert.deepEqual(checkPattern("/rewe|lidl/i"), { ok: true });
});

test("an empty pattern is refused — it would match every transaction", () => {
  const r = checkPattern("   ");
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.reason : "", /empty|blank/i);
});

/* ------------------------------ saving ----------------------------------- */

test("A RULE CAN BE CREATED, AND CREATING IT FILES THE HISTORY IT MATCHES", async () => {
  /* A rule is retroactive by definition. Saving one and leaving history alone
     would be the CLI's two-step, where the second step is the one people
     forget and the screen shows a rule that appears to do nothing. */
  await tx("REWE SAGT DANKE");
  await tx("REWE Markt");
  await tx("Ryanair flight");

  const r = (await saveRule(scope, null, {
    pattern: "rewe", categoryId: groceries.id, priority: 30, marksInternal: false,
  }));

  assert.ok(r.id);
  assert.equal(await refile(scope), 2, "both REWE rows were filed by saving");
  assert.equal((await listRules(scope)).find((x) => x.id === r.id)?.pattern, "rewe");
});

test("editing a rule re-files what it now matches, and unfiles what it no longer does", async () => {
  const before = (await listRules(scope)).find((x) => x.pattern === "rewe")!;

  (await saveRule(scope, before.id, { ...before, pattern: "ryanair", categoryId: travel.id }));

  assert.equal(await refile(scope), 3, "two REWE rows released, one Ryanair row filed");
  const rows = await filed();
  assert.equal(rows.find((t) => t.description === "Ryanair flight")?.categoryId, travel.id);
  assert.equal(rows.find((t) => t.description === "REWE Markt")?.categoryId, null);
});

test("a malformed pattern is refused on save, and nothing is written", async () => {
  const before = (await listRules(scope));

  await assert.rejects(async () => (await saveRule(scope, null, {
    pattern: "/oops(/", categoryId: travel.id, priority: 40, marksInternal: false,
  })), /regular expression|Unterminated|group/i);

  assert.deepEqual((await listRules(scope)).map((r) => r.id), before.map((r) => r.id));
});

test("A CATEGORY SET BY HAND OUTRANKS A RULE, still", async () => {
  /* The oldest promise on this screen. A rule sweeping over history must not
     overwrite a decision a human made one row at a time. */
  const id = await tx("REWE manual one");
  /* THE HAND-SET CATEGORY IS WRITTEN THROUGH THE PORT — `create` takes both
     fields, so the row arrives in the state the test is about rather than being
     updated into it. The update this replaces was a `scope.db` statement with no
     `user_id` predicate at all. */
  const manual = await scope.store.transactions.create({
    accountId, date: "2024-03-05", amount: -20, currency: "EUR",
    description: "REWE manual two", externalId: `rule-${seq++}`,
    categoryId: travel.id, manualCategory: true,
  });

  (await saveRule(scope, null, {
    pattern: "REWE manual", categoryId: groceries.id, priority: 10, marksInternal: false,
  }));
  await refile(scope);

  const row = (await scope.store.transactions.find(manual.id))!;
  assert.equal(row.categoryId, travel.id, "the hand-set category survived");
  /* AND THE ROW THAT IS *NOT* MANUAL DID MOVE, which is what makes the
     assertion above about `manualCategory` rather than about the rule missing.
     Without it, a rule that matched nothing would pass this test. */
  assert.equal((await scope.store.transactions.find(id))!.categoryId, groceries.id,
    "the rule did not fire at all, so the test above proved nothing");
});

/* ------------------------------ deleting --------------------------------- */

test("DELETING SAYS WHAT IT WILL RELEASE BEFORE IT RELEASES IT", async () => {
  const rule = (await listRules(scope)).find((r) => r.pattern === "ryanair")!;

  const impact = (await ruleImpact(scope, rule.id));
  assert.equal(impact.transactions, 1, "one transaction is filed by this rule");
  assert.equal(impact.category, "Travel");

  /* Still there — the preview is a read. */
  assert.ok((await listRules(scope)).some((r) => r.id === rule.id));
});

test("deleting a rule releases the transactions it filed, rather than leaving them wrong", async () => {
  const rule = (await listRules(scope)).find((r) => r.pattern === "ryanair")!;

  await deleteRule(scope, rule.id);

  assert.equal((await listRules(scope)).some((r) => r.id === rule.id), false);
  assert.equal(await refile(scope), 1);
  const row = (await filed()).find((t) => t.description === "Ryanair flight")!;
  assert.equal(row.categoryId, null, "no longer filed by a rule that no longer exists");
});

/* ------------------------------ re-applying ------------------------------- */

test("re-applying is idempotent — running it twice changes nothing the second time", async () => {
  /* It is the same sweep `applyMerge` runs after a merge, and it has to be safe
     to run at any moment, because every write on this screen triggers it. */
  (await reapplyRules(scope));
  assert.equal((await reapplyRules(scope)), 0);
});
