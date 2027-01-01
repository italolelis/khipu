import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor, type Scope } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   Two Categories that share a name, and the line each one is owed.

   THE ROLLUP KEYED ITS PER-MONTH MAP ON THE CATEGORY NAME. So `Food & drinks ›
   Coffee` and `Office › Coffee` collapsed into one line carrying whichever id
   arrived first, and every reader downstream — the Sankey, the ranked list, the
   Figures table, budget variance — got one line where there were two. No amount
   of labelling in the view could separate them again: `pathLabel` keeps two
   Coffees apart only if two Coffees arrive.

   FOUND THREE TIMES INDEPENDENTLY while building the Subcategories epic, each
   time as "not mine, and it will mislabel confidently when it fires".

   THE OBVIOUS KEY WAS WRONG UNTIL khipu-private#79 LANDED, which is why this is its own
   change. Keying on the id would once have broken the merge that matters most:
   a month typed off a paper statement carried a name and NO id, so it would
   have stopped combining with the imported transactions for the same Category
   and every reconstructed month would have doubled into two lines. khipu-private#79 gives a
   reconstructed line the matched id, so `categoryId ?? name` now separates two
   Categories and still merges one Category arriving by two routes.

   AND AN AMBIGUOUS NAME STILL RESOLVES TO NOTHING. `findByName` returns null
   when two Categories answer to a name, so a hand-typed "Coffee" keeps its own
   top-level line rather than being guessed into one of them — which is khipu-private#79's
   fifth criterion, and is now reachable rather than theoretical.

   ---------------------------------------------------------------------------
   khipu-private#143 MOVED THE FIXTURES ONTO THE PORT SO THESE FIGURES ARE ASSERTED ON BOTH
   ADAPTERS. Not one expected number changed. `rollup-currency.test.ts` carries
   the argument for why a fixture that branches on the adapter was rejected, and
   for why the base currency is left at its default rather than written.

   THE GROUPING THIS FILE TESTS IS ALSO WHERE THE DIALECTS DISAGREED, which is
   worth stating because it is not obvious from the assertions. Two categories
   sharing a name produce two groups that differ ONLY in `category_id`, and the
   query's `GROUP BY` used to name SELECT aliases — which Postgres resolves to
   input columns in preference to output ones, and which SQLite does too, one
   clause further on than AGENTS.md records. `monthly-spend.sql` groups by real
   subquery columns in both dialects for that reason, and this file is the test
   that would notice if either copy went back to aliases.
--------------------------------------------------------------------------- */

const TWINS = "c0ffee00-8501-4501-8501-000000000085";
const PLAIN = "c0ffee00-8502-4502-8502-000000000085";

async function user(id: string, email: string) {
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email });
  return scope;
}

const category = (
  scope: Scope, name: string, slug: string, bucket: string, parentId: string | null = null,
) => scope.store.categories
  .create({ name, slug, bucket, parentId, sortOrder: 1 })
  .then((c) => c.id);

const account = (scope: Scope, key: string) => scope.store.accounts
  .create({ sourceKey: key, name: "Current", institution: "bank", kind: "checking" })
  .then((a) => a.id);

let seq = 0;
const spend = (scope: Scope, accountId: string, categoryId: string, amount: number) =>
  scope.store.transactions.create({
    accountId, date: "2024-04-05", amount: -amount, currency: "EUR",
    description: `s85-${seq}`, externalId: `s85-${seq++}`, categoryId,
  });

const monthOf = async (scope: Scope, key: string) => {
  const p = (await mergedPeriods(scope)).find((x) => x.id === key);
  assert.ok(p, `${key} is missing from the rollup`);
  return p;
};

/* --------------------------- two Coffees, one month ----------------------- */

const twins = await user(TWINS, "same-name@example.invalid");
const acct = await account(twins, "s85-acct");

/* WRITTEN STRAIGHT THROUGH THE REPOSITORY, because `createCategory` refuses a
   clashing slug user-wide and khipu-private#87 is the ticket that changes that. The rollup is
   not entitled to assume the constraint above it never moves — and a restore, an
   import or that ticket each make this shape real. The slugs differ here for the
   same reason they did before: the database's own partial unique index on
   `(user_id, parent_id, slug)` is not the rule being bypassed. */
const drinks = await category(twins, "Food & drinks", "s85-drinks", "variable");
const office = await category(twins, "Office", "s85-office", "variable");
const drinksCoffee = await category(twins, "Coffee", "s85-coffee-a", "variable", drinks);
const officeCoffee = await category(twins, "Coffee", "s85-coffee-b", "variable", office);

await spend(twins, acct, drinksCoffee, 60);
await spend(twins, acct, officeCoffee, 25);
await spend(twins, acct, drinks, 100);

test(`the figures below are the ${adapter} adapter's`, () => {
  // See `rollup-currency.test.ts` for why every parity file states this.
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("TWO CATEGORIES THAT SHARE A NAME GET A LINE EACH", async () => {
  /* They collapsed into one carrying whichever id arrived first — €85 under a
     single "Coffee", which is not a figure either Category could account for. */
  const month = await monthOf(twins, "2024-04");
  const coffees = month.lines.filter((l) => l.category === "Coffee");

  assert.equal(coffees.length, 2, "one line each, not one line for both");
  assert.deepEqual(
    coffees.map((l) => l.categoryId).sort(),
    [drinksCoffee, officeCoffee].sort(),
    "and each carries its own id, so a view can tell them apart",
  );
  assert.deepEqual(coffees.map((l) => l.amount).sort((a, b) => a - b), [25, 60]);
});

test("and the month still sums to what it always summed to", async () => {
  /* Splitting a line moves where money sits, never how much there is. */
  const month = await monthOf(twins, "2024-04");
  const total = month.lines.reduce((n, l) => n + l.amount, 0);

  assert.equal(Math.round(total * 100) / 100, 185, "60 + 25 + 100");
});

/* ------------------- one Category arriving by two routes ------------------ */

test("A RECONSTRUCTED LINE STILL MERGES WITH THE DERIVED LINE FOR ITS CATEGORY", async () => {
  /* The merge this change had to keep, and the reason it could not have been
     made before khipu-private#79. A month typed off a paper statement carries a name; khipu-private#79
     matches it to an id; both routes then key on that id and become one line.
     Key on the name and two Coffees merge; key on the id without khipu-private#79 and every
     reconstructed month splits in two. */
  await twins.store.periods.create(
    { key: "2024-05", label: "2024-05", netIncome: 3_000, source: "manual" },
    [{ category: "Office", bucket: "variable", amount: 40 }],
  );
  await twins.store.transactions.create({
    accountId: acct, date: "2024-05-06", amount: -15, currency: "EUR",
    description: "s85-may", externalId: "s85-may", categoryId: office,
  });

  const lines = (await monthOf(twins, "2024-05")).lines.filter((l) => l.category === "Office");

  assert.equal(lines.length, 1, "one Category, one line, however it arrived");
  assert.equal(lines[0]!.amount, 55, "40 typed plus 15 imported");
});

test("an ambiguous hand-typed name keeps a line of its own rather than being guessed", async () => {
  /* `findByName` returns null when two Categories answer to a name, so this
     line gets no id and keys on the name — top level, unmatched, and visibly
     so. khipu-private#79's fifth criterion, reachable at last. */
  await twins.store.periods.create(
    { key: "2024-06", label: "2024-06", netIncome: 3_000, source: "manual" },
    [{ category: "Coffee", bucket: "variable", amount: 12 }],
  );

  const lines = (await monthOf(twins, "2024-06")).lines.filter((l) => l.category === "Coffee");

  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.categoryId, undefined, "no guess was made");
  assert.equal(lines[0]!.amount, 12);
});

/* ------------------------------- the no-op -------------------------------- */

test("A DATABASE WITH NO SHARED NAMES ROLLS UP EXACTLY AS IT DID", async () => {
  const plain = await user(PLAIN, "plain-names@example.invalid");
  const a = await account(plain, "s85-plain");
  const rent = await category(plain, "Rent", "s85-rent", "fixed");
  const food = await category(plain, "Groceries", "s85-food", "variable");
  await spend(plain, a, rent, 900);
  await spend(plain, a, food, 210);

  const month = await monthOf(plain, "2024-04");

  assert.deepEqual(
    month.lines.map((l) => [l.category, l.amount, l.bucket]),
    [["Rent", 900, "fixed"], ["Groceries", 210, "variable"]],
    "same lines, same order, same figures",
  );
});

test("and a line the rollup synthesises is still found by its name", async () => {
  /* `Uncategorised` and `Into <broker>` have no Category behind them, so they
     key on the name — and `mergedPeriods` looks one of them up by that name to
     build its note. Changing the key had to leave that lookup standing. */
  const plain = scopeFor(PLAIN);
  const a = (await plain.store.accounts.list()).find((x) => x.sourceKey === "s85-plain")!;
  await plain.store.transactions.create({
    accountId: a.id, date: "2024-04-09", amount: -33, currency: "EUR",
    description: "s85-none", externalId: "s85-none", categoryId: null,
  });

  const month = await monthOf(plain, "2024-04");
  const none = month.lines.find((l) => l.category === "Uncategorised");

  assert.ok(none, "the synthesised line survived the re-key");
  assert.equal(none.amount, 33);
  assert.match(month.note ?? "", /€33 is not sorted yet/, "and the note that reads it still fires");
});
