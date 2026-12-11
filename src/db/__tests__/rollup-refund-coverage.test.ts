import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   A REFUND IS EVIDENCE THE BANK WAS THERE, AND IT NETS THE SAME WAY EVERYWHERE.

   FOUND IN REVIEW, two ways one credit went missing.

   ONE, COVERAGE. A bank month holding only a filed refund has no spending (the
   credit nets below zero and the spend read drops the Category) and no income (a
   credit under a spending Category is a refund), so the month disappeared from both
   inputs that "which months does a bank reach" was derived from. A broker's
   dividend kept the month visible, and it was then labelled "no bank data" —
   a gap in the data claimed for a month the bank had rows in. Coverage is now read
   from each source's own row dates, and does not depend on what the rows sum to.

   TWO, NETTING. €100 charged at one bank and €60 refunded at another, both under
   one Category: Budget read €40 and Cashflow €100, because Cashflow dropped the
   second bank's negative subtotal BEFORE combining the institutions. Both now
   combine first, and a Category whose refunds exceed its charges is dropped from
   both.
--------------------------------------------------------------------------- */

async function world() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rrc-${randomUUID()}@example.invalid` });
  const account = async (label: string, institution: string, kind = "checking") =>
    (await scope.store.accounts.create({
      sourceKey: `rrc-${label}-${randomUUID()}`, name: label, institution, kind, currency: "EUR",
    })).id;
  const category = (name: string, bucket: "fixed" | "variable" | "income") =>
    scope.store.categories.create({ name, slug: `rrc-${name.toLowerCase()}-${randomUUID()}`, bucket }).then((c) => c.id);
  let seq = 0;
  const row = (accountId: string, date: string, amount: number, description: string, categoryId?: string) =>
    scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description, counterparty: description,
      externalId: `rrc-${seq++}`, categoryId: categoryId ?? null,
    });
  return { scope, account, category, row };
}

const near = (actual: number | null | undefined, expected: number, why: string) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${why}: expected ${expected}, got ${actual}`);

test("a bank month holding only a refund is still a month the bank reached", async () => {
  const w = await world();
  const bank = await w.account("Current", "ing");
  const broker = await w.account("Depot", "degiro");
  const insurance = await w.category("Insurance", "fixed");
  const salary = await w.category("Salary", "income");
  for (const m of ["2025-03", "2025-04"]) {
    await w.row(bank, `${m}-05`, -60, "Groceries");
    await w.row(bank, `${m}-25`, 2000, "Employer pay", salary);
  }
  await w.row(bank, "2025-04-10", -800, "Insurer premium", insurance);
  /* The bank's LAST month holds only a refund of that premium; a broker's dividend keeps it visible. */
  await w.row(bank, "2025-05-12", 700, "Insurer refund", insurance);
  await w.row(broker, "2025-05-14", 8, "Dividend — Example Realty");

  const may = (await mergedPeriods(w.scope)).find((p) => p.id === "2025-05");
  assert.ok(may, "the month a dividend landed in is missing");
  assert.ok(!may!.noSpendingData, "a month the bank has a row in was called a gap in the data");
  assert.doesNotMatch(may!.coverageNote ?? "", /No bank or card has data/);
});

test("a refund at one bank nets a charge at another, in Cashflow as in Budget", async () => {
  const w = await world();
  const a = await w.account("Current", "ing");
  const b = await w.account("Savings", "bunq");
  const insurance = await w.category("Insurance", "fixed");
  const gift = await w.category("Gifts", "variable");
  const MONTH = "2025-04";
  await w.row(a, `${MONTH}-03`, -100, "Insurer premium", insurance);
  await w.row(b, `${MONTH}-10`, 60, "Insurer refund", insurance);
  /* Refunds that exceed the charges: the Category is dropped from BOTH, as a card's always was. */
  await w.row(a, `${MONTH}-04`, -30, "Present", gift);
  await w.row(b, `${MONTH}-11`, 50, "Present returned", gift);

  const april = (await mergedPeriods(w.scope)).find((p) => p.id === MONTH)!;
  const line = (name: string) => april.lines?.find((l) => l.category === name)?.amount;
  near(line("Insurance"), 40, "Cashflow's Insurance, charge at one bank less refund at the other");
  assert.equal(line("Gifts"), undefined, "Cashflow kept a Category whose refunds exceed its charges");

  const stats = await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  near(stats.find((s) => s.categoryId === insurance && s.month === MONTH)?.spent, 40, "Budget's Insurance");
  assert.equal(stats.find((s) => s.categoryId === gift && s.month === MONTH), undefined,
    "Budget kept a Category whose refunds exceed its charges");
});
