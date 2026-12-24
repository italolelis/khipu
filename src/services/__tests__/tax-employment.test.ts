import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import {
  getTaxPack, setTaxResidence, updateTaxDocument, updateTaxFiling, updateTaxLine, type TaxPack,
} from "@/services/tax";
import { listWorkExpenses, markWorkExpense, setWorkExpenseUsefulLife, undoWorkExpense } from "@/services/work-expenses";

/* ---------------------------------------------------------------------------
   THE EMPLOYMENT READING THROUGH THE TAX SERVICE (#60, spec #55, ADR-0037): a
   Work expense marked by hand becomes a Form input on Anlage N with its
   workings, a later Tax year shows its slice, each receipt joins the document
   list, and ticks, overrides and change-since-filing work as on the other
   readings. What is asserted is what a reader sees on the pack. Purchase years
   are fixed (the German limit table is declared per year), invented figures only.
--------------------------------------------------------------------------- */

const YEARS = [2024, 2025];

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `te-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE" });
  const ctx = sessionContext(scope);
  for (const year of YEARS) await setTaxResidence(ctx, { year, country: "DE", changedResidence: false });
  const accountId = (await scope.store.accounts.create({
    sourceKey: `te-${scope.userId}`, name: "Current", institution: null, kind: "checking", currency: "EUR",
  })).id;
  let n = 0;
  const spend = async (date: string, amount: number, description: string, currency = "EUR") =>
    (await scope.store.transactions.create({
      accountId, date, amount: -amount, currency, description, externalId: `te-${n++}`, categoryId: null,
    })).id;
  return { ctx, scope, spend };
}

type Reader = Awaited<ReturnType<typeof reader>>;

async function packOf(ctx: Reader["ctx"], year: number): Promise<Extract<TaxPack, { kind: "PACK" }>> {
  const p = await getTaxPack(ctx, { year });
  assert.equal(p.kind, "PACK");
  if (p.kind !== "PACK") throw new Error("no pack");
  return p;
}

async function nForm(ctx: Reader["ctx"], year: number) {
  const pack = await packOf(ctx, year);
  const form = pack.forms.find((f) => f.key === "N");
  assert.ok(form, "the German pack has an Anlage N");
  return { pack, form, lines: new Map(form.lines.map((l) => [l.lineKey, l])) };
}

const words = (l: { derived: { kind: string; workings?: string[] } }) => (l.derived.workings ?? []).join(" ");

test("A READER WITH NO WORK EXPENSE HAS AN ANLAGE N WITH NO LINE, AND ASKS FOR NO WAGE CERTIFICATE", async () => {
  const { ctx } = await reader();
  const { form, pack } = await nForm(ctx, 2025);
  assert.equal(form.reading, "employment");
  assert.equal(form.lines.length, 0);
  assert.ok(!pack.documents.some((d) => d.documentKey === "lohnsteuerbescheinigung"));
});

test("A WORK EXPENSE MARKED BY HAND IS A FORM INPUT WITH ITS WORKINGS, AT THE WORK SHARE", async () => {
  const { ctx, spend } = await reader();
  const laptop = await spend("2024-11-20", 1500, "Notebook");
  await markWorkExpense(ctx, { transactionId: laptop, itemKind: "computer-hardware", workShare: 0.8 });
  const { lines } = await nForm(ctx, 2024);
  const line = lines.get("n-work-items-depreciation");
  assert.ok(line);
  assert.equal(line.figure, 1200);
  assert.equal(line.provenance, "DERIVED");
  assert.match(words(line), /one-year useful life/);
  assert.match(words(line), /80%/);
  assert.match(line.authority, /22\.02\.2022/);
  assert.equal(line.line, null, "no line number is lent to a form that was not read");
  assert.equal(lines.get("n-work-items-full"), undefined, "a line with nothing on it is absent");
  /* THE WAGE LINES ARE THE CERTIFICATE'S, NEVER DERIVED. */
  const wages = lines.get("n-wages-gross");
  assert.ok(wages && wages.figure === null && wages.figureFrom?.key === "lohnsteuerbescheinigung");
});

test("A LOW-VALUE ITEM IS TAKEN IN FULL THE YEAR BOUGHT AND HAS NO LATER SLICE", async () => {
  const { ctx, spend } = await reader();
  const shoes = await spend("2024-03-02", 120, "Safety shoes");
  await markWorkExpense(ctx, { transactionId: shoes, itemKind: "work-clothing", workShare: 1 });
  assert.equal((await nForm(ctx, 2024)).lines.get("n-work-items-full")?.figure, 120);
  assert.equal((await nForm(ctx, 2025)).lines.size, 0);
});

test("EACH LATER TAX YEAR SHOWS ITS SLICE, ONCE THE READER GIVES THE USEFUL LIFE THE PACK DOES NOT HAVE", async () => {
  const { ctx, spend } = await reader();
  const desk = await spend("2024-07-15", 1200, "Standing desk");
  await markWorkExpense(ctx, { transactionId: desk, itemKind: "furniture", workShare: 1 });

  const before = (await nForm(ctx, 2024)).lines.get("n-work-items-depreciation");
  assert.ok(before);
  assert.equal(before.figure, null);
  assert.equal(before.provenance, "WITHHELD");
  assert.match(before.causes.map((c) => c.text).join(" "), /Standing desk/);
  assert.match(before.causes.map((c) => c.text).join(" "), /no useful life/i);

  await setWorkExpenseUsefulLife(ctx, { transactionId: desk, usefulLifeYears: 5 });
  assert.equal((await nForm(ctx, 2024)).lines.get("n-work-items-depreciation")?.figure, 120, "six of sixty months");
  const later = (await nForm(ctx, 2025)).lines.get("n-work-items-depreciation");
  assert.equal(later?.figure, 240);
  assert.match(words(later!), /2024/);

  /* The open year has its slice too, marked provisional by the pack. */
  const open = await packOf(ctx, new Date().getUTCFullYear());
  assert.equal(open.provisional, true);
});

test("THE USEFUL LIFE IS THE READER'S, REFUSED FOR WHAT IS NOT A WORK EXPENSE OR NOT A WHOLE NUMBER OF YEARS", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2024-07-15", 1200, "Desk");
  await assert.rejects(setWorkExpenseUsefulLife(ctx, { transactionId: id, usefulLifeYears: 5 }), OperationNotFound);
  await markWorkExpense(ctx, { transactionId: id, itemKind: "furniture", workShare: 1 });
  for (const usefulLifeYears of [0, -1, 2.5, 51, Number.NaN, "5"]) {
    await assert.rejects(
      setWorkExpenseUsefulLife(ctx, { transactionId: id, usefulLifeYears: usefulLifeYears as never }),
      OperationRefused, `${String(usefulLifeYears)}`,
    );
  }
  const set = await setWorkExpenseUsefulLife(ctx, { transactionId: id, usefulLifeYears: 8 });
  assert.equal(set.usefulLifeYears, 8);
  assert.equal((await listWorkExpenses(ctx, { year: 2024 })).rows[0]?.usefulLifeYears, 8);
  assert.equal((await setWorkExpenseUsefulLife(ctx, { transactionId: id, usefulLifeYears: null })).usefulLifeYears, null);
});

test("A PRICE THAT NEEDS A RATE WE CANNOT CONVERT IS WITHHELD, NAMING THE MISSING RATE", async () => {
  const { ctx, spend } = await reader();
  const id = await spend("2024-05-05", 90, "Headset from abroad", "ZZZ");
  await markWorkExpense(ctx, { transactionId: id, itemKind: "peripheral", workShare: 1 });
  const line = (await nForm(ctx, 2024)).lines.get("n-work-items-full");
  assert.ok(line);
  assert.equal(line.figure, null);
  assert.match(line.causes.map((c) => c.text).join(" "), /no exchange rate is stored for ZZZ/);
});

test("EACH WORK EXPENSE ADDS ITS RECEIPT, AND THE CERTIFICATE IS NAMED AS THE SOURCE OF THE WAGE LINES", async () => {
  const { ctx, spend } = await reader();
  const a = await spend("2024-03-02", 120, "Safety shoes");
  const b = await spend("2024-11-20", 1500, "Notebook");
  await markWorkExpense(ctx, { transactionId: a, itemKind: "work-clothing", workShare: 1 });
  await markWorkExpense(ctx, { transactionId: b, itemKind: "computer-hardware", workShare: 1 });
  const { pack } = await nForm(ctx, 2024);
  const receipts = pack.documents.filter((d) => d.documentKey === "work-expense-receipt");
  assert.deepEqual(receipts.map((d) => d.subject?.name).sort(), ["Notebook", "Safety shoes"]);
  assert.deepEqual(receipts.map((d) => d.key).sort(), [`work-expense-receipt@work-expense:${a}`, `work-expense-receipt@work-expense:${b}`].sort());
  assert.ok(pack.documents.some((d) => d.documentKey === "lohnsteuerbescheinigung"));

  /* A receipt is ticked and noted as any document, per purchase. */
  const key = `work-expense-receipt@work-expense:${a}`;
  await updateTaxDocument(ctx, { year: 2024, document: key, change: { gathered: true, note: "in the blue folder" } });
  const after = (await packOf(ctx, 2024)).documents.find((d) => d.key === key);
  assert.equal(after?.gathered, true);
  assert.equal(after?.note, "in the blue folder");
  assert.equal((await packOf(ctx, 2024)).documents.find((d) => d.key === `work-expense-receipt@work-expense:${b}`)?.gathered, false);
});

test("A RECEIPT MARK IS REFUSED FOR A PURCHASE THAT IS NOT THE READER'S WORK EXPENSE, AND FOR THE BARE KEY", async () => {
  const { ctx, spend } = await reader();
  const mine = await spend("2024-03-02", 120, "Safety shoes");
  await markWorkExpense(ctx, { transactionId: mine, itemKind: "work-clothing", workShare: 1 });
  const other = await reader();
  const theirs = await other.spend("2024-03-02", 120, "Their shoes");
  await markWorkExpense(other.ctx, { transactionId: theirs, itemKind: "work-clothing", workShare: 1 });
  for (const document of [`work-expense-receipt@work-expense:${theirs}`, "work-expense-receipt", "work-expense-receipt@work-expense:999999999"]) {
    await assert.rejects(updateTaxDocument(ctx, { year: 2024, document, change: { gathered: true } }), OperationNotFound, document);
  }
});

test("LINE OVERRIDES AND TICKS WORK ON THE EMPLOYMENT LINES, WITH KHIPU'S FIGURE KEPT BESIDE THE READER'S", async () => {
  const { ctx, spend } = await reader();
  const shoes = await spend("2024-03-02", 120, "Safety shoes");
  await markWorkExpense(ctx, { transactionId: shoes, itemKind: "work-clothing", workShare: 1 });
  await updateTaxLine(ctx, { year: 2024, line: "n-work-items-full", change: { entered: true, override: 100 } });
  const line = (await nForm(ctx, 2024)).lines.get("n-work-items-full");
  assert.ok(line);
  assert.equal(line.figure, 100);
  assert.equal(line.provenance, "OVERRIDE");
  assert.equal(line.entered, true);
  assert.equal(line.derived.kind === "known" ? line.derived.value : null, 120, "Khipu's figure is kept");
});

test("A FILED PACK THAT LATER GAINS OR LOSES A WORK EXPENSE SHOWS THE CHANGE SINCE FILING", async () => {
  const { ctx, spend } = await reader();
  const a = await spend("2024-03-02", 120, "Safety shoes");
  await markWorkExpense(ctx, { transactionId: a, itemKind: "work-clothing", workShare: 1 });
  await updateTaxFiling(ctx, { year: 2024, filed: true });
  assert.equal((await packOf(ctx, 2024)).filing?.changed, 0);

  const b = await spend("2024-06-01", 60, "Gloves");
  await markWorkExpense(ctx, { transactionId: b, itemKind: "work-clothing", workShare: 1 });
  let pack = await packOf(ctx, 2024);
  const line = pack.forms.find((f) => f.key === "N")!.lines.find((l) => l.lineKey === "n-work-items-full");
  assert.equal(line?.figure, 180);
  assert.deepEqual(line?.sinceFiling, { was: 120, added: false });
  assert.ok((pack.filing?.changed ?? 0) >= 1);

  await undoWorkExpense(ctx, { transactionId: a });
  await undoWorkExpense(ctx, { transactionId: b });
  pack = await packOf(ctx, 2024);
  assert.equal(pack.forms.find((f) => f.key === "N")!.lines.length, 0);
  assert.ok(pack.filing?.removed.some((r) => /Work items taken in full/.test(r.plain)), "a line that has gone is a change too");
});
