import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { cashflowMetrics } from "@/lib/selectors";
import { netTransfers } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   THE OWN-NAME LEGS REACH THE MONTH THAT HAS THEM, AND ONLY THAT MONTH.

   `own_name` rows are internal, so neither the income nor the spending read counts
   them; `Reporting.ownTransfers` is the third read that names them, per month and
   institution, gross, converted. This drives the whole chain on a fixture — the
   netting pass that flags, the SQL that sums, the rollup that attaches, the
   metrics that withhold — because each half is correct alone in a way that says
   nothing about the join. Invented names and figures.

   2026-03  salary 4000; sends 1000 to an unseen account, 300 comes back
            gap 1300 gross, under half of 4000: the rate is stated
   2026-04  salary 1000; 900 arrives from an unseen account, 700 goes back out
            gap 1600 gross, over half of 1000: the rate is withheld
--------------------------------------------------------------------------- */

const USER = "d17d0000-0005-4005-8005-0000000000d5";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "rollup-own-transfers@example.invalid", name: "Ada Lovelace" });

const bank = (await scope.store.accounts.create({
  sourceKey: "rot-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;
const card = (await scope.store.accounts.create({
  sourceKey: "rot-card", name: "Card", institution: "amex", kind: "credit", currency: "EUR",
})).id;
const other = (await scope.store.accounts.create({
  sourceKey: "rot-other", name: "Other", institution: "example-bank", kind: "checking", currency: "EUR",
})).id;

let seq = 0;
const row = (accountId: string, date: string, amount: number, counterparty: string, currency = "EUR") =>
  scope.store.transactions.create({
    accountId, date, amount, currency, description: counterparty, counterparty, externalId: `rot-${seq++}`,
  });

await row(bank, "2026-03-25", 4000, "Example Employer");
await row(bank, "2026-03-26", -1000, "Ada Lovelace");
await row(bank, "2026-03-28", 300, "Ada Lovelace");
await row(bank, "2026-04-25", 1000, "Example Employer");
await row(bank, "2026-04-26", 900, "Ada Lovelace");
await row(bank, "2026-04-27", -700, "Ada Lovelace");
// A card cannot pay the owner: its inflow was never income, so it is no gap either.
await row(card, "2026-04-28", 55, "Ada Lovelace");
// A leg in a currency with no rate is counted, not added unconverted or dropped silently.
await row(bank, "2026-04-29", -10, "Ada Lovelace", "XXX");
await row(bank, "2026-05-25", 1000, "Example Employer");
await row(other, "2026-05-26", -800, "Ada Lovelace");
await row(bank, "2026-06-25", 1000, "Example Employer");
await row(other, "2026-06-26", -10, "Ada Lovelace", "XXX");

await netTransfers(scope);

test("THE READ SUMS THE OWN-NAME LEGS PER MONTH, GROSS, AND COUNTS WHAT HAS NO RATE", async () => {
  const rows = await scope.store.reports.ownTransfers("EUR");
  const get = (month: string) => rows.find((r) => r.month === month && r.institution === "ing")!;
  assert.deepEqual(
    [get("2026-03").inflow, get("2026-03").outflow, get("2026-03").unconverted], [300, 1000, 0],
  );
  assert.deepEqual(
    [get("2026-04").inflow, get("2026-04").outflow, get("2026-04").unconverted], [900, 700, 1],
  );
  assert.equal(rows.some((r) => r.institution === "amex"), false, "a credit card's inflow is not a gap");
});

test("A TRANSFER-ONLY INSTITUTION AND AN UNCONVERTED LEG REACH THE MONTH", async () => {
  const periods = await mergedPeriods(scope);
  const may = periods.find((p) => p.id === "2026-05")!;
  const june = periods.find((p) => p.id === "2026-06")!;
  assert.equal(may.ownTransfers?.out, 800);
  assert.match(cashflowMetrics(may).savingsWithheld ?? "", /moved to or from accounts/);
  assert.equal(june.ownTransfers?.unconverted, 1);
  assert.match(cashflowMetrics(june).savingsWithheld ?? "", /gap could not be assessed/i);
});

test("THE ROLLUP PUTS THE GAP ON ITS MONTH, IN THE BASE CURRENCY, AND THE RATE FOLLOWS", async () => {
  const periods = await mergedPeriods(scope);
  const march = periods.find((p) => p.id === "2026-03")!;
  const april = periods.find((p) => p.id === "2026-04")!;

  assert.deepEqual(march.ownTransfers, { in: 300, out: 1000, currency: "EUR" });
  assert.equal(march.netIncome, 4000, "own-name legs are in no income");
  assert.equal(cashflowMetrics(march).savingsWithheld, undefined);

  assert.deepEqual(april.ownTransfers, { in: 900, out: 700, currency: "EUR", unconverted: 1 });
  assert.equal(april.netIncome, 1000);
  assert.match(cashflowMetrics(april).savingsWithheld ?? "", /gap could not be assessed/i);
});
