import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE RUNNING MONTH'S PACE READS THE CLOCK THE APP READS (#113 review).

   `getCashflow` took today from its own `new Date().toISOString()` while every other service takes
   it from `@/lib/clock`, so the one read that decided which month is "running" was the one a test
   could not move. The clock is mocked here to a day in a month with transactions: the pace is that
   month's if, and only if, the read asks the clock.
--------------------------------------------------------------------------- */

mock.module("@/lib/clock", { namedExports: { today: () => "2026-02-10" } });

const { scopeFor } = await import("@/lib/scope");
const { sessionContext } = await import("@/services/operation");
const { getCashflow } = await import("@/services/cashflow");

test("THE RUNNING MONTH IS THE CLOCK'S, not the machine's", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `clk-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `clk-${scope.userId}`, institution: "ing", kind: "checking", currency: "EUR",
  });
  for (const [i, date] of ["2026-01-05", "2026-02-03"].entries()) {
    await scope.store.transactions.create({
      accountId: account.id, date, amount: -40, currency: "EUR", description: `shop ${i}`, externalId: `clk-${i}`,
    });
  }

  const out = await getCashflow(sessionContext(scope), {});
  assert.equal(out.pace?.month, "2026-02", "the month the clock says is running");
  assert.equal(out.pace?.day, 10);
});
