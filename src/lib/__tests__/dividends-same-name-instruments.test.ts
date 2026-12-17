import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { analyseDividends } from "@/lib/dividends";

/* ---------------------------------------------------------------------------
   TWO INSTRUMENTS UNDER ONE NAME ARE TWO PAYERS, AND A TAX LINE GOES WITH ITS OWN.

   WHAT WAS WRONG. `dividend-payments.sql` grouped by payer name, day and currency
   and returned `min(security_id)`. Two different instruments with the same name
   that paid on the same day in the same currency collapsed onto the LOWER id. When
   that id was the position already sold, the held instrument's payments read as the
   sold one's, and its forecast was withheld.

   THE FIX GROUPS IDENTIFIED ROWS BY THEIR INSTRUMENT. A withholding-tax line with no
   security id still nets against its dividend: it joins the one identified payer of
   its name on that day and currency. When two instruments share the name that day,
   it is not guessed onto either; it stays under the name.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

async function freshScope(): Promise<{ scope: Scope; account: string }> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `same-name-${randomUUID()}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: "same-name-broker", name: "Broker", kind: "brokerage", currency: "EUR",
  })).id;
  return { scope, account };
}

let seq = 0;
const row = (
  scope: Scope, account: string, date: string, amount: number, description: string,
  counterparty: string, securityId?: string,
) => scope.store.transactions.create({
  accountId: account, date, amount, currency: "EUR", description, counterparty,
  externalId: `same-name-${seq++}`, ...(securityId ? { securityId } : {}),
});

test("A SOLD INSTRUMENT'S ID DOES NOT TAKE THE HELD ONE'S PAYER: same name, same day, both kept", async () => {
  const { scope, account } = await freshScope();
  // The sold instrument has the LOWER id: `min()` picked it, which is the defect.
  const SOLD = "US0000000AAA1", HELD = "US0000000BBB1";
  const NAME = "Twin Holdings Corp";
  for (let i = 3; i >= 0; i--) {
    const date = ago(10 + i * 30);
    await row(scope, account, date, 10, `Dividend ${NAME}`, NAME, SOLD);
    await row(scope, account, date, 10, `Dividend ${NAME}`, NAME, HELD);
  }
  await scope.store.holdings.replace([account], [{
    accountId: account, name: "Twin Holdings Corp (held)", isin: HELD,
    value: 100, costBasis: 100, shares: 4,
  }]);

  const summary = await analyseDividends(scope);
  const twins = summary.payers.filter((p) => p.name.startsWith(NAME));

  assert.equal(twins.length, 2, "one payer per instrument, not one payer for the two");
  /* The payers table keys its rows by name, so two payers cannot share one. */
  assert.equal(new Set(twins.map((p) => p.name)).size, 2, "the two payers are told apart by name");
  for (const p of twins) {
    assert.ok(Math.abs(p.total - 40) < 1e-9, `each instrument's own four payments: got ${p.total}`);
  }
  const held = twins.filter((p) => p.open);
  assert.equal(held.length, 1, "the held instrument is open");
  assert.ok(held[0]!.nextExpected, "the held instrument keeps its forecast");
  assert.equal(twins.filter((p) => !p.open).length, 1, "the sold instrument is closed");
});

test("A TAX LINE WITH NO INSTRUMENT NETS AGAINST THE ONE IDENTIFIED DIVIDEND OF ITS NAME AND DAY", async () => {
  const { scope, account } = await freshScope();
  const NAME = "Single Payer Ltd";
  await row(scope, account, "2026-01-10", 10, `Dividend ${NAME}`, NAME, "US0000000TAX1");
  await row(scope, account, "2026-01-10", -2, `Dividend tax withheld — ${NAME}`, NAME);

  const rows = (await scope.store.reports.dividendPayments()).filter((r) => r.payer === NAME);
  assert.equal(rows.length, 1, "the tax line is netted into its dividend's row, not left beside it");
  assert.ok(Math.abs(rows[0]!.amount - 8) < 1e-9, `net of the tax: got ${rows[0]!.amount}`);
  assert.equal(rows[0]!.securityId, "US0000000TAX1");
});

test("A TAX LINE WITH NO INSTRUMENT STAYS UNDER ITS NAME WHEN TWO INSTRUMENTS SHARE IT THAT DAY", async () => {
  const { scope, account } = await freshScope();
  const NAME = "Twin Name Plc";
  await row(scope, account, "2026-01-10", 10, `Dividend ${NAME}`, NAME, "US0000000AMB1");
  await row(scope, account, "2026-01-10", 10, `Dividend ${NAME}`, NAME, "US0000000AMB2");
  await row(scope, account, "2026-01-10", -2, `Dividend tax withheld — ${NAME}`, NAME);

  const rows = (await scope.store.reports.dividendPayments()).filter((r) => r.payer === NAME);
  assert.equal(rows.length, 3, "two instrument rows and the unattributed tax row");
  const unnamed = rows.filter((r) => r.securityId == null);
  assert.equal(unnamed.length, 1, "the tax line is not guessed onto either instrument");
  assert.ok(Math.abs(unnamed[0]!.amount + 2) < 1e-9, `the tax line keeps its sign: got ${unnamed[0]!.amount}`);
});
