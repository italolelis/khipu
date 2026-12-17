import assert from "node:assert/strict";
import { test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { getFinanceData } from "@/db/queries";
import { netWorth } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   Currency, and the assumption lib/money says in capitals it exists to kill.

   THESE THREE CAME OUT OF `./property-valuation.test.ts` IN khipu-private#144 so that the
   other fourteen assertions in it could run against Postgres. They drive
   `getFinanceData`, which is the whole read model. At the time khipu-private#144 wrote this
   file, `getFinanceData` still read accounts, holdings, securities, pensions and
   the `meta` row off `scope.db`, the SQLite query builder, and only the
   property and loan halves of it were on the port — so the file went on
   `scripts/pg-pending.txt` beside its subject.

   THAT SUBJECT HAS SINCE MOVED. khipu-private#147 and khipu-private#174 took `meta`, the account list, the
   reported balance per account, one-offs, holdings, pensions and the profile
   and FX reads off `scope.db` in turn — `src/db/queries.ts`'s own header names
   each batch — so `getFinanceData` is entirely on `scope.store` now, and so is
   `createProperty`'s aggregate underneath it. The fixtures below moved with it;
   the assertions did not change at all.

   WHAT THEY ARE ABOUT IS THE TOTAL, NOT THE CONVERSION, and that distinction is
   why they were never rewritten against a narrower read. Mutation-testing the
   original file with `netWorth` summing `p.value` at par passed every
   assertion, because asserting `baseValue` alone never touches what the total
   chose to add up. The subject is `netWorth` over `FinanceData`, so the fixture
   has to be `FinanceData`.
--------------------------------------------------------------------------- */

const u = "caf3caf3-3333-4333-8333-333333333333";
const scope = scopeFor(u);
await scope.store.users.ensure({ email: "property-currency@example.invalid" });

test("a property in another currency is converted, not counted at par", async () => {
  /* THE 1:1 ASSUMPTION. It was fixed for account balances, documented in
     capitals in lib/money/currency.ts, and then reintroduced for properties and
     loans four commits later by summing `p.value` straight into a euro total.
     On a Brazilian flat that is a ~5.8x overstatement of net worth. */
  /* The rate is seeded here rather than assumed: the test database is a
     throwaway and carries no market data, so a test that relied on the real one
     would pass or fail depending on whose machine it ran on. */
  await globalScope().shared.fx.record([
    { quote: "BRL", date: new Date().toISOString().slice(0, 10), rate: 5.783 },
  ]);

  const brl = (await scope.store.properties.create({
    name: "Somewhere abroad", currency: "BRL", purchasePrice: 500_000,
    handoverDate: "2099-01-01",
  })).id;

  const d = await getFinanceData(scope);
  const p = d.properties.find((x) => x.id === brl)!;
  assert.equal(p.value, 500_000, "the property keeps its own currency");
  assert.equal(p.paymentScheduleUnknown, true, "the read model must carry the qualification beside that value");
  assert.ok(p.baseValue != null, "a BRL rate exists, so it should convert");
  assert.ok(p.baseValue! < 200_000, `converted to ${p.baseValue} — that looks like par, not a rate`);

  /* AND THE TOTAL MUST USE THE CONVERTED FIGURE. Asserting only on `baseValue`
     left the actual bug uncovered: mutation-testing this file with `netWorth`
     summing `p.value` at par passed every test. The defect was never in the
     conversion, it was in what the total chose to add up. */
  const before = netWorth({ ...d, properties: d.properties.filter((x) => x.id !== brl) }).property;
  const after = netWorth(d).property;
  const added = after - before;
  assert.ok(
    Math.abs(added - p.baseValue!) < 1,
    `net worth grew by ${added} for a property worth ${p.baseValue} in base currency`,
  );
  assert.ok(added < 200_000, "the total counted a BRL property at par");

  await scope.store.properties.remove(brl);
});

test("a loan in another currency is converted too, on the debt side", async () => {
  /* The same par bug, mirrored. It understates rather than overstates net
     worth, which is the quieter and therefore worse direction. */
  await globalScope().shared.fx.record([
    { quote: "BRL", date: new Date().toISOString().slice(0, 10), rate: 5.783 },
  ]);

  const id = (await scope.store.loans.create({
    name: "Financiamento", currency: "BRL", principal: 300_000,
    annualRate: 10, method: "constant-principal", termMonths: 240,
    firstPaymentOn: "2026-01-31",
  })).id;

  const d = await getFinanceData(scope);
  const l = d.loans.find((x) => x.id === id)!;
  assert.ok(l.outstanding > 250_000, "the loan keeps its own currency");
  assert.ok(l.baseOutstanding != null && l.baseOutstanding < 100_000,
    `converted to ${l.baseOutstanding} — that looks like par`);

  const withLoan = netWorth(d).liabilities;
  const without = netWorth({ ...d, loans: d.loans.filter((x) => x.id !== id) }).liabilities;
  assert.ok(Math.abs((withLoan - without) - l.baseOutstanding!) < 1,
    "the debt total must use the converted balance");

  await scope.store.loans.remove(id);
});

test("a currency with no rate is excluded from net worth AND named", async () => {
  /* Excluding silently would be the same lie in the other direction: a property
     is large enough that its disappearance needs saying, on the total and on
     the property itself. */
  const odd = (await scope.store.properties.create({
    name: "Priced in something exotic", currency: "ZWL", purchasePrice: 1_000_000,
  })).id;

  const d = await getFinanceData(scope);
  const p = d.properties.find((x) => x.id === odd)!;
  assert.equal(p.baseValue, null, "no rate must produce null, never a guess");

  const nw = netWorth(d);
  assert.ok(
    nw.unconvertible.some((x) => x.name === "Priced in something exotic"),
    "a property left out of the total must be named in `unconvertible`",
  );
  assert.ok(Number.isFinite(nw.net), "and the total must still be a number");

  await scope.store.properties.remove(odd);
});
