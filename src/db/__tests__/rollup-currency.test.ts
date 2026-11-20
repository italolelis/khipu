import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   A month where a Brazilian brokerage transfer read as ten thousand euros.

   WHAT HAPPENED (illustrative figures). Two transfers to a Brazilian brokerage
   RDB, R$5,000 and R$5,000 in July, arrived on the Cashflow Sankey as "Brazil
   Investment €10,000", and the Investment bar with them above 100% of net income. The reais were summed as
   though they were euros. Five times too big, on the largest chart in the app,
   and NOTHING ON SCREEN SAID A CURRENCY HAD BEEN ASSUMED — which is the property
   that let it survive: every figure looked like an ordinary figure.

   IT WAS NEVER ONLY THE CHART. The same rollup is the run rate, the budget's
   actuals and the overview's verdict, and `categories.ts` proposes budgets from
   the same raw sums. A target set from six times the real spend is a target
   nobody can hold and no error to explain why.

   SO THE ASSERTION HERE IS ARITHMETIC AND NOT A SHAPE. The euro figure is checked
   against the rate on the transaction's own date — not today's, which would smear
   currency movement into what reads as a change in spending, and not the month's,
   because a month is not a day.

   XCG AND XSU: ISO codes no other suite has claimed. `fx_rates` is global to the
   shared test database and a code two files both plant is a rate whichever ran
   first silently wins. See `equity-aggregate.test.ts` for the total that broke
   that way.

   ---------------------------------------------------------------------------
   EVERY FIGURE BELOW IS NOW ASSERTED ON WHICHEVER ADAPTER IS CONFIGURED, which
   is what khipu-private#143 bought and is the reason this file was rewritten at all. Not one
   expected number changed — 2,000 is still 2,000 — and the conversion they test
   now happens in `monthly-spend.sql`, under both
   `src/storage/sqlite/sql/` and `src/storage/postgres/sql/`, once per dialect,
   neither copy a transliteration of the other.

       npm run test:unit          SQLite, and this is what CI runs
       npm run test:pg            Postgres, by hand, against the compose server

   THE FIXTURES DRIVE THE PORT AND NOTHING ELSE, because that is the only way
   the same file can build them on both. They used to be `db.insert(s.accounts)`
   — the SQLite query builder, which has no Postgres counterpart, and which is
   exactly why this file sat in `scripts/pg-pending.txt` until now.
   `store-parity.test.ts` is explicit that the alternative — a fixture helper
   that branches on the adapter — is an escape hatch every test inherits.

   THE FX RATES GO THROUGH `scope.shared`, WHICH IS THE ONE PORT khipu-private#143 HAD TO
   INVENT. `fx_rates` carries no `user_id` and must stay shared, so it cannot
   hang off a store built for a user id; `src/domain/global.ts` records why this
   test is what forced that decision earlier than planned.

   THE BASE CURRENCY IS NOT SET, AND THAT IS DELIBERATE. It was
   `saveProfile(scope, { currency: "EUR" })`, which wrote the `meta` table
   through the SQLite builder. EUR is the default both `getProfile` and
   `Reporting.baseCurrency()` return for a user with no `meta` row, and the two
   are required to agree — so the figures below still pin the base currency,
   just through its default rather than through a write. A non-default base is
   covered by `fx-sql.test.ts` and `converted-figures.test.ts`, which move with
   the batch that migrates the profile.
--------------------------------------------------------------------------- */

const USER = "e9017600-6666-4666-8666-666666666666";
const scope = scopeFor(USER);

await scope.store.users.ensure({ email: "rollupfx@example.invalid" });

/* Six of the foreign currency to a euro in January, five by July — a real move,
   and big enough that converting at the wrong date is visible in the assertion. */
await scope.shared.fx.record([
  { quote: "XCG", date: "2026-01-01", rate: 6 },
  { quote: "XCG", date: "2026-07-01", rate: 5 },
  { quote: "XSU", date: "2030-01-01", rate: 2 },
]);

const account = (await scope.store.accounts.create({
  sourceKey: "fx-nu", name: "Nubank", institution: "nubank",
  kind: "checking", currency: "XCG",
})).id;

const invest = (await scope.store.categories.create({
  name: "Brazil Investment", slug: "fx-invest", bucket: "invest", sortOrder: 1,
})).id;

const salary = (await scope.store.categories.create({
  name: "Salary", slug: "fx-salary", bucket: "income", sortOrder: 2,
})).id;

let seq = 0;
function tx(amount: number, date: string, currency: string, categoryId: string | null) {
  return scope.store.transactions.create({
    accountId: account, date, amount, currency,
    description: "Aplicação RDB", counterparty: "Nubank",
    externalId: `fx-${seq++}`, categoryId,
  });
}

/* July, when the rate is five: 5,000 + 5,000 out. */
await tx(-5_000, "2026-07-11", "XCG", invest);
await tx(-5_000, "2026-07-31", "XCG", invest);
/* January, when the rate is six — the same 6,000 out, worth less in euros. */
await tx(-6_000, "2026-01-15", "XCG", invest);

const months = new Map((await mergedPeriods(scope)).map((p) => [p.id, p]));
const line = (month: string, category: string) =>
  months.get(month)?.lines?.find((l) => l.category === category);

test(`the figures below are the ${adapter} adapter's`, () => {
  /* THE ADAPTER IS NAMED IN THE OUTPUT BECAUSE A PARITY SUITE THAT RAN TWICE ON
     THE SAME DATABASE WOULD PASS TWICE AND PROVE HALF AS MUCH. If
     `DATABASE_ADAPTER=postgres` were ever dropped from `npm run test:pg`, every
     assertion in this file would go green against SQLite while the command
     reported it had checked Postgres. `store-parity.test.ts` makes the same
     assertion for the same reason. */
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("REAIS ARE NOT EUROS, AND THE MONTH SAYS THE CONVERTED FIGURE", () => {
  /* 10,000 at five to the euro is 2,000 — not 10,000, which is what the chart
     printed, and not 1,666.67, which is what today's rate would give. */
  assert.equal(line("2026-07", "Brazil Investment")?.amount, 2_000);
});

test("AT THE RATE ON ITS OWN DATE, NOT ONE RATE FOR THE SET", () => {
  /* The same 6,000 units in January, when the currency was weaker, is a smaller
     euro figure. A single rate applied across the year would report the two
     months as spending that changed when only the exchange rate did — the exact
     smear `money/currency.ts` is built to prevent. */
  assert.equal(line("2026-01", "Brazil Investment")?.amount, 1_000);
});

test("the bucket total moves with it, because that is the bar that was wrong", () => {
  /* The Sankey's "Investment" band read over 100% of net income off the raw sum. */
  const july = months.get("2026-07")!;
  const invested = (july.lines ?? [])
    .filter((l) => l.bucket === "invest")
    .reduce((n, l) => n + l.amount, 0);
  assert.equal(invested, 2_000);
});

test("THE INCOME FLOOR IS A SIZE OF MONEY, so it is applied after conversion", async () => {
  /* The floor asks whether a credit is big enough to be earnings rather than a
     refund. Against the raw amount it was a different threshold in every
     currency: 600 units at six to the euro is €100, which is not a salary, and it
     cleared a floor of 500 because nobody converted it first. */
  await tx(600, "2026-02-10", "XCG", null);
  const after = new Map((await mergedPeriods(scopeFor(USER))).map((p) => [p.id, p]));
  assert.equal(after.get("2026-02")?.netIncome ?? 0, 0,
    "€100 is a refund, whatever it looks like in another currency");
});

test("…and a stated income category still outranks the floor, converted or not", async () => {
  /* The floor is a guess; a category is the reader saying so outright. That rule
     predates this fix and the conversion must not have quietly replaced it. */
  await tx(600, "2026-03-10", "XCG", salary);
  const after = new Map((await mergedPeriods(scopeFor(USER))).map((p) => [p.id, p]));
  assert.equal(after.get("2026-03")?.netIncome, 100);
});

test("A CURRENCY WITH NO RATE LEAVES A NOTE, NOT A SILENT HOLE", async () => {
  /* SUM ignores NULL, so an unconvertible row drops out of the total as quietly
     as an unconverted one used to join it wrong. The month has to be able to say
     it is short — this is the same rule the rest of the app follows when it names
     an unconvertible account rather than dropping it. */
  await tx(-900, "2026-04-05", "XSU", invest); // its only rate is dated 2030
  const after = new Map((await mergedPeriods(scopeFor(USER))).map((p) => [p.id, p]));
  const april = after.get("2026-04")!;

  assert.equal(april.lines?.find((l) => l.category === "Brazil Investment"), undefined,
    "nothing is invented for it");
  assert.match(april.coverageNote ?? "", /no published rate/,
    "and the month says so rather than looking complete");
});
