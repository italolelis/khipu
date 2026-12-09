import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { sessionContext, OperationNotFound, OperationRefused } from "@/services/operation";
import {
  addCost, addInstalment, addLoanEvent, createLoan, createProperty, linkInstalmentPayment, setInstalmentPaid,
} from "@/services/property";
import { getTransactionsContext, listTransactions } from "@/services/transactions";
import { setTaxResidence } from "@/services/tax";
import { listWorkExpenses, markWorkExpense, undoWorkExpense } from "@/services/work-expenses";

/* ---------------------------------------------------------------------------
   WORK EXPENSE STORAGE, MARKED BY HAND (#58, spec #55, ADR-0037). A Work expense
   is a Transaction the reader confirmed they spent for their job, with the share
   that was for work and an item kind. What is asserted is what a reader or an
   API caller can observe through the Operations: what is listed for a Tax year,
   what the Transaction shows, what is refused. Never SQL. Invented figures only.

   THE TWO REFUSALS ARE THE POINT. A Property's Claimed transaction leaves
   spending because something else already accounts for that euro; a Work expense
   STAYS in spending because it was consumed. One Transaction cannot be both, in
   either order, or the same purchase would be declared on two forms.
--------------------------------------------------------------------------- */

/** Tax years the tests mark purchases in, each recorded as a German year unless the reader opts out. */
const YEARS = [2022, 2023, 2024, 2025, 2026];

async function reader(opts: { residence?: string | null } = {}) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `we-${scope.userId}@example.invalid` });
  const ctx = sessionContext(scope);
  if (opts.residence !== null) {
    for (const year of YEARS) await setTaxResidence(ctx, { year, country: opts.residence ?? "DE", changedResidence: false });
  }
  const accountId = (await scope.store.accounts.create({
    sourceKey: `we-${scope.userId}`, name: "Current", institution: null, kind: "checking", currency: "EUR",
  })).id;
  let n = 0;
  const spend = async (date: string, amount = -450, description = "Monitor") =>
    (await scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description, externalId: `we-${n++}`, categoryId: null,
    })).id;
  return { ctx, scope, spend };
}

const mark = (transactionId: number, over: Record<string, unknown> = {}) =>
  ({ transactionId, itemKind: "computer-hardware", workShare: 0.8, ...over });

test("MARKING BY HAND MAKES A WORK EXPENSE IN THE TAX YEAR OF ITS DATE, AND IT IS LISTED THERE", async () => {
  const { ctx, spend } = await reader();
  const monitor = await spend("2024-11-20");
  const chair = await spend("2025-02-03", -300, "Chair");
  const out = await markWorkExpense(ctx, mark(monitor));
  await markWorkExpense(ctx, mark(chair, { itemKind: "furniture", workShare: 1 }));
  assert.equal(out.year, 2024);
  assert.equal(out.state, "confirmed");

  const y2024 = await listWorkExpenses(ctx, { year: 2024 });
  assert.equal(y2024.total, 1);
  assert.deepEqual(
    y2024.rows.map((r) => [r.transactionId, r.itemKind, r.workShare, r.amount, r.description]),
    [[monitor, "computer-hardware", 0.8, -450, "Monitor"]],
  );
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 1);
  assert.equal((await listWorkExpenses(ctx, { year: 2023 })).total, 0);
});

test("A WORK SHARE IS REQUIRED, WITH NO DEFAULT, AND IS A SHARE", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2025-03-01");
  for (const workShare of [undefined, null, 0, -0.5, 1.2, Number.NaN, "0.8"]) {
    await assert.rejects(
      markWorkExpense(ctx, { transactionId: id, itemKind: "furniture", workShare } as never),
      OperationRefused, `work share ${String(workShare)} must be refused`,
    );
  }
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 0, "a refused mark leaves nothing behind");
});

test("AN ITEM KIND IS REQUIRED", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2025-03-01");
  for (const itemKind of [undefined, "", "   "]) {
    await assert.rejects(markWorkExpense(ctx, { transactionId: id, workShare: 1, itemKind } as never), OperationRefused);
  }
});

test("A TRANSACTION IS AT MOST ONE WORK EXPENSE", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2025-03-01");
  await markWorkExpense(ctx, mark(id));
  await assert.rejects(markWorkExpense(ctx, mark(id, { workShare: 0.5 })), OperationRefused);
  const { rows } = await listWorkExpenses(ctx, { year: 2025 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.workShare, 0.8, "the first mark stands; the reader undoes it to change it");
});

test("MONEY IN IS NOT A PURCHASE, AND A TRANSACTION THAT IS NOT THE READER'S DOES NOT EXIST", async () => {
  const { ctx, spend } = await reader();
  await assert.rejects(markWorkExpense(ctx, mark(await spend("2025-03-01", 450, "Refund"))), OperationRefused);
  const other = await reader();
  await assert.rejects(markWorkExpense(ctx, mark(await other.spend("2025-03-01"))), OperationNotFound);
  await assert.rejects(markWorkExpense(ctx, mark(987_654_321)), OperationNotFound);
});

test("A WORK EXPENSE STAYS IN SPENDING", async () => {
  const { ctx, scope, spend } = await reader();
  const id = await spend("2025-03-01", -450);
  const total = async () => (await scope.store.reports.monthlySpend("EUR", []))
    .filter((m) => m.month === "2025-03").reduce((s, m) => s + (m.amount ?? 0), 0);
  const before = await total();
  assert.ok(Math.abs(before) >= 450, `the purchase is spending to begin with (${before})`);
  await markWorkExpense(ctx, mark(id));
  assert.equal(await total(), before, "marking it moves nothing out of the run rate");
});

test("A CONFIRMED WORK EXPENSE SHOWS ITS MARKER ON THE TRANSACTION, AND ONLY THAT ONE DOES", async () => {
  const { ctx, spend } = await reader();
  const marked = await spend("2025-03-01");
  const plain = await spend("2025-03-02");
  await markWorkExpense(ctx, mark(marked));
  const { rows } = await listTransactions(ctx, { filter: {} });
  assert.equal(rows.find((r) => r.id === marked)?.workExpenseYear, 2025);
  assert.equal(rows.find((r) => r.id === plain)?.workExpenseYear, null);
});

test("UNDO REMOVES THE WORK EXPENSE, ITS MARKER AND ITS LISTING, AND THE TRANSACTION CAN BE MARKED AGAIN", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2025-03-01");
  await markWorkExpense(ctx, mark(id));
  await undoWorkExpense(ctx, { transactionId: id });
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 0);
  const { rows } = await listTransactions(ctx, { filter: {} });
  assert.equal(rows.find((r) => r.id === id)?.workExpenseYear, null);
  await markWorkExpense(ctx, mark(id, { workShare: 0.5 }));
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).rows[0]!.workShare, 0.5);
  await assert.rejects(undoWorkExpense(ctx, { transactionId: await spend("2025-03-09") }), OperationNotFound);
});

test("THE LISTING IS PAGED BY THE DATABASE: its total is the year's, not the page's", async () => {
  const { ctx, spend } = await reader();
  for (let d = 1; d <= 5; d++) await markWorkExpense(ctx, mark(await spend(`2025-04-0${d}`, -(10 * d))));
  const first = await listWorkExpenses(ctx, { year: 2025, limit: 2 });
  assert.equal(first.rows.length, 2);
  assert.equal(first.total, 5);
  assert.equal(first.pageCount, 3);
  const last = await listWorkExpenses(ctx, { year: 2025, limit: 2, page: 2 });
  assert.equal(last.rows.length, 1);
  const seen = new Set([...first.rows, ...(await listWorkExpenses(ctx, { year: 2025, limit: 2, page: 1 })).rows, ...last.rows]
    .map((r) => r.transactionId));
  assert.equal(seen.size, 5, "no row twice, none dropped");
});

test("A CURSOR WALK RETURNS EVERY WORK EXPENSE ONCE, IN ORDER, ACROSS DATE TIES, AND IS TIED TO ITS YEAR", async () => {
  const { ctx, spend } = await reader();
  const expected: number[] = [];
  for (const date of ["2025-04-02", "2025-04-02", "2025-04-02", "2025-04-01", "2025-03-30"]) {
    const id = await spend(date);
    await markWorkExpense(ctx, mark(id));
    expected.push(id);
  }
  const newestFirst = [...expected].sort((a, b) => b - a);
  /* same-day rows come id-descending; the one on 2025-04-01 and 2025-03-30 follow */
  const order = [...newestFirst.filter((id) => expected.indexOf(id) < 3), expected[3]!, expected[4]!];
  const seen: number[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const out = await listWorkExpenses(ctx, { year: 2025, limit: 2, cursor });
    seen.push(...out.rows.map((r) => r.transactionId));
    assert.equal(out.total, 5, "the count is the year's on every page");
    cursor = out.next ?? undefined;
    assert.ok(++pages < 10, "the walk must terminate");
  } while (cursor);
  assert.deepEqual(seen, order);

  const first = await listWorkExpenses(ctx, { year: 2025, limit: 2 });
  await assert.rejects(listWorkExpenses(ctx, { year: 2024, limit: 2, cursor: first.next! }), /cursor/i);
});

/* ------------------------- proposals are stored, and count for nothing ------------------------- */

test("A REJECTED OR UNCONFIRMED PROPOSAL IS KEPT BUT IS NO WORK EXPENSE", async () => {
  const { ctx, scope, spend } = await reader();
  const rejected = await spend("2025-05-01");
  const waiting = await spend("2025-05-02");
  const base = { year: 2025, workShare: null, usefulLifeYears: null, author: "MODEL" as const, basis: "A desk lamp.", runId: "run-1", setAt: "2025-06-01T00:00:00.000Z" };
  await scope.store.workExpenses.save({ ...base, transactionId: rejected, state: "rejected", itemKind: "furniture", formLine: null });
  await scope.store.workExpenses.save({ ...base, transactionId: waiting, state: "proposed", itemKind: "furniture", formLine: "work-items" });

  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 0);
  const rows = (await listTransactions(ctx, { filter: {} })).rows;
  assert.equal(rows.find((r) => r.id === waiting)?.workExpenseYear, null, "a proposal carries no marker");

  /* The reader's own mark takes the one row over; the model's reasoning stays with it. */
  const out = await markWorkExpense(ctx, mark(rejected, { itemKind: "furniture", workShare: 1 }));
  assert.equal(out.state, "confirmed");
  assert.equal(out.author, "MODEL");
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 1);

  /* Undoing a confirmation a model proposed goes back to rejected, so it is not offered again. */
  await undoWorkExpense(ctx, { transactionId: rejected });
  assert.equal((await scope.store.workExpenses.find(rejected))?.state, "rejected");
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 0);
});

/* ------------------------- never both a Work expense and a Claimed transaction ------------------------- */

const flat = (name = "Flat") => ({
  input: { name, countryCode: "DE", currency: "EUR", purchasePrice: 400_000, contractDate: "2025-01-10", use: "investment" },
});

test("A PROPERTY'S CLAIMED TRANSACTION IS NEVER A WORK EXPENSE", async () => {
  const { ctx, spend } = await reader();
  const { id: propertyId } = await createProperty(ctx, flat());
  for (const claim of ["cost", "instalment", "loan-event"] as const) {
    const tx = await spend("2025-03-01", -1000, `claimed by ${claim}`);
    if (claim === "cost") await addCost(ctx, { input: { propertyId, kind: "repair", amount: 1000, paidOn: "2025-03-01", transactionId: tx } });
    if (claim === "instalment") {
      const { id } = await addInstalment(ctx, { input: { propertyId, kind: "instalment", baseAmount: 1000, dueOn: "2025-03-01" } });
      await setInstalmentPaid(ctx, { id, paidOn: "2025-03-01", paidAmount: 1000 });
      await linkInstalmentPayment(ctx, { id, transactionId: tx });
    }
    if (claim === "loan-event") {
      const { id: loanId } = await createLoan(ctx, { input: { propertyId, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity", termMonths: 300, firstPaymentOn: "2025-02-01" } });
      await addLoanEvent(ctx, { input: { loanId, kind: "overpayment", date: "2025-03-01", amount: 1000, transactionId: tx } });
    }
    await assert.rejects(markWorkExpense(ctx, mark(tx)), (e: unknown) =>
      e instanceof OperationRefused && /propert/i.test(e.message), `${claim}: a Claimed transaction cannot be a Work expense`);
  }
});

test("A PROPERTY CANNOT CLAIM A WORK EXPENSE, BY ANY OF THE THREE WAYS IT CLAIMS", async () => {
  const { ctx, spend } = await reader();
  const { id: propertyId } = await createProperty(ctx, flat());
  const tx = await spend("2025-03-01", -1000);
  await markWorkExpense(ctx, mark(tx));
  const refused = (e: unknown) => e instanceof OperationRefused && /work expense/i.test(e.message);

  await assert.rejects(addCost(ctx, { input: { propertyId, kind: "repair", amount: 1000, paidOn: "2025-03-01", transactionId: tx } }), refused);
  const { id } = await addInstalment(ctx, { input: { propertyId, kind: "instalment", baseAmount: 1000, dueOn: "2025-03-01" } });
  await setInstalmentPaid(ctx, { id, paidOn: "2025-03-01", paidAmount: 1000 });
  await assert.rejects(linkInstalmentPayment(ctx, { id, transactionId: tx }), refused);
  const { id: loanId } = await createLoan(ctx, { input: { propertyId, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity", termMonths: 300, firstPaymentOn: "2025-02-01" } });
  await assert.rejects(addLoanEvent(ctx, { input: { loanId, kind: "overpayment", date: "2025-03-01", amount: 1000, transactionId: tx } }), refused);

  /* Undone, it is free to be claimed: the refusal follows the Work expense, not the Transaction. */
  await undoWorkExpense(ctx, { transactionId: tx });
  await addCost(ctx, { input: { propertyId, kind: "repair", amount: 1000, paidOn: "2025-03-01", transactionId: tx } });
});

test("A PROPOSAL OR A REJECTION DOES NOT STOP A PROPERTY CLAIMING: only a confirmed Work expense does", async () => {
  const { ctx, scope, spend } = await reader();
  const { id: propertyId } = await createProperty(ctx, flat());
  const tx = await spend("2025-03-01", -1000);
  await scope.store.workExpenses.save({
    transactionId: tx, year: 2025, state: "rejected", itemKind: null, formLine: null, workShare: null,
    usefulLifeYears: null, author: "MODEL", basis: "x", runId: "r", setAt: "2025-06-01T00:00:00.000Z",
  });
  await addCost(ctx, { input: { propertyId, kind: "repair", amount: 1000, paidOn: "2025-03-01", transactionId: tx } });
});

test("A RE-IMPORT THAT MOVES A PURCHASE ACROSS NEW YEAR MOVES ITS WORK EXPENSE WITH IT, in the list and the marker", async () => {
  /* The year is read off the Transaction's own date on every read, never from a copy taken when it was marked: the
     importer refreshes `date` on conflict and the Tax pack places by it, so a copy would put the purchase in one year
     on the Transactions screen and another on the Tax pack. */
  const { ctx, scope, spend } = await reader();
  const accountId = (await scope.store.accounts.list())[0]!.id;
  const id = await spend("2024-12-31");
  await markWorkExpense(ctx, mark(id));
  assert.equal((await listWorkExpenses(ctx, { year: 2024 })).total, 1);

  const external = (await scope.store.transactions.find(id))!.externalId;
  await scope.store.transactions.upsert({
    accountId, date: "2025-01-02", amount: -450, currency: "EUR", description: "Monitor", externalId: external, categoryId: null,
  });

  assert.equal((await listWorkExpenses(ctx, { year: 2024 })).total, 0, "no longer a 2024 purchase");
  const y2025 = await listWorkExpenses(ctx, { year: 2025 });
  assert.deepEqual(y2025.rows.map((r) => [r.transactionId, r.year]), [[id, 2025]]);
  const { rows } = await listTransactions(ctx, { filter: {} });
  assert.equal(rows.find((r) => r.id === id)?.workExpenseYear, 2025, "the marker follows the date");
});

test("THE DRAWER'S ITEM KINDS ARE THE PACK OF THE PURCHASE'S OWN YEAR, not of the open Tax year", async () => {
  /* A reader who moved country: 2024 was a German year, the open year is not. Reading the open year's pack offered no
     kind for any purchase, so none of the German year's could be marked even though that year's pack declares them. */
  const { ctx } = await reader();
  await setTaxResidence(ctx, { year: 2024, country: "DE", changedResidence: false });
  await setTaxResidence(ctx, { year: 2026, country: "FR", changedResidence: false });
  const out = await getTransactionsContext(ctx, { years: [2024, 2026] });
  assert.ok((out.workItemKinds[2024] ?? []).some((k) => k.key === "computer-hardware"), "a German year offers the German kinds");
  assert.deepEqual(out.workItemKinds[2026] ?? [], [], "a year whose country has no work items offers none");
  assert.equal(out.workItemKinds[2023], undefined, "only the years asked for are looked up");
});

test("A PURCHASE IN A YEAR WITH NO PACK CANNOT BE MARKED, because nothing then holds the item kind to a list", async () => {
  /* With no residence recorded the year declares no kinds, and `markWorkExpense` used to accept any free text: the same
     typo the picker exists to prevent, reaching a useful life behind the reader's back. It now says what to fix. */
  const { ctx, spend } = await reader({ residence: null });
  const id = await spend("2025-03-01");
  await assert.rejects(
    markWorkExpense(ctx, mark(id, { itemKind: "anything-typed" })),
    (e: Error) => e instanceof OperationRefused && /residence/i.test(e.message) && /2025/.test(e.message),
  );
  await assert.rejects(markWorkExpense(ctx, mark(id)), OperationRefused, "even a valid-looking key, since there is no list to hold it to");
  assert.equal((await listWorkExpenses(ctx, { year: 2025 })).total, 0);

  await setTaxResidence(ctx, { year: 2025, country: "DE", changedResidence: false });
  await assert.rejects(markWorkExpense(ctx, mark(id, { itemKind: "anything-typed" })), /not an item kind/);
  assert.equal((await markWorkExpense(ctx, mark(id))).state, "confirmed", "once the year has a pack, its kinds work");
});
