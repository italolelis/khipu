import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   A REFUND NETS THE SAME WAY EVERYWHERE.

   FOUND IN REVIEW. €100 charged at one bank and €60 refunded at another, both under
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
