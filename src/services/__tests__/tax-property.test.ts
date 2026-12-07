import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { sessionContext } from "@/services/operation";
import { acceptCostProposal, addCost, createLoan, createProperty, getPropertyPage, updateProperty } from "@/services/property";
import { getTaxPack, getTaxYears, setTaxResidence, updateTaxDocument, updateTaxFiling, updateTaxLine } from "@/services/tax";
import type { Scope } from "@/lib/scope";
import { createAccount } from "@/services/accounts";
import { createManualTransaction } from "@/services/transactions";

/* ---------------------------------------------------------------------------
   ANLAGE V THROUGH THE TAX SERVICE (#48, ADR-0036): the German pack's letting
   lines read from properties, costs and loans written through their own
   Operations. What is asserted is what a reader sees on the pack: a line's
   figure and workings, a withheld reason, a line that is absent, the document
   checklist. Invented figures only.
--------------------------------------------------------------------------- */

const YEAR = new Date().getUTCFullYear() - 1;

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tp-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE" });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: YEAR, country: "DE", changedResidence: false });
  return ctx;
}

const flat = (over: Record<string, unknown> = {}) => ({
  input: {
    name: "Flat", countryCode: "DE", currency: "EUR", purchasePrice: 400_000,
    contractDate: `${YEAR}-01-10`, use: "investment", ...over,
  },
});

async function vForms(ctx: Awaited<ReturnType<typeof reader>>) {
  const p = await getTaxPack(ctx, { year: YEAR });
  assert.equal(p.kind, "PACK");
  if (p.kind !== "PACK") throw new Error("no pack");
  return { pack: p, forms: p.forms.filter((f) => f.key === "V") };
}

/** The one Anlage V of a reader with at most one letting, its lines by their declared key. */
async function vForm(ctx: Awaited<ReturnType<typeof reader>>) {
  const { pack, forms } = await vForms(ctx);
  assert.equal(forms.length, 1, "one Anlage V");
  return { pack, form: forms[0]!, lines: new Map(forms[0]!.lines.map((l) => [l.lineKey, l])) };
}

const interest = (ctx: Awaited<ReturnType<typeof reader>>, propertyId: number, amount: number, paidOn: string) =>
  addCost(ctx, { input: { propertyId, kind: "loan-interest", amount, paidOn } });

test("a reader with no property has no Anlage V lines", async () => {
  const ctx = await reader();
  const { lines } = await vForm(ctx);
  assert.equal(lines.size, 0);
});

test("INTEREST IS WHAT WAS PAID: the claimed debits in the year, not the schedule", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await interest(ctx, id, 300, `${YEAR}-02-01`);
  await interest(ctx, id, 250, `${YEAR}-03-01`);
  await interest(ctx, id, 999, `${YEAR - 1}-12-30`);
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line);
  assert.equal(line.figure, 550);
  assert.equal(line.provenance, "DERIVED");
  assert.equal(line.line, YEAR === 2025 ? 46 : null);
  assert.match(line.derived.kind === "known" ? line.derived.workings.join(" ") : "", /2 interest debits claimed as paid/);
});

test("A SCHEDULE THAT DISAGREES WITH THE CLAIMED DEBITS IS SHOWN, AND THE DEBITS STAY", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await createLoan(ctx, { input: {
    propertyId: id, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity",
    termMonths: 300, firstPaymentOn: `${YEAR - 1}-02-01`,
  } });
  await interest(ctx, id, 300, `${YEAR}-02-01`);
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "known");
  assert.equal(line.figure, 300);
  assert.match(line.derived.workings.join(" "), /Disagreement: the schedule of Mortgage says/);
});

test("AN UNCLAIMED LOAN FALLS BACK TO THE SCHEDULE, MARKED DERIVED FROM THE LOAN TERMS", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await createLoan(ctx, { input: {
    propertyId: id, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity",
    termMonths: 300, firstPaymentOn: `${YEAR - 1}-02-01`,
  } });
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "known");
  assert.ok(line.figure !== null && line.figure > 5000 && line.figure < 6200, String(line.figure));
  assert.match(line.derived.workings.join(" "), /DERIVED FROM THE LOAN TERMS/);
});

test("A LOAN WITH NO SCHEDULE AND NO DEBTS CLAIMED WITHHOLDS THE LINE AND SAYS WHAT FILLS IT", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await createLoan(ctx, { input: { propertyId: id, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity" } });
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "withheld");
  assert.equal(line.figure, null);
  assert.match(line.derived.causes.map((c) => c.text).join(" "), /No interest debit is recorded/);
  assert.ok(line.derived.causes.some((c) => c.fix));
});

test("INTEREST DEBITS FOUND IN THE TRANSACTIONS ARE A PROPOSAL ON THE LINE, confirmed in one press as the property's costs", async () => {
  /* A loan with nothing drawn has no schedule, and its interest debits sat in the
     current account unrecorded, so the line said "record the debits" about debits
     Khipu had in hand. Invented account numbers. */
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await createLoan(ctx, { input: {
    propertyId: id, name: "Mortgage", lender: "Testbank", reference: "4711-0815-22", principal: 200_000, annualRate: 3, method: "annuity",
  } });
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  for (const month of ["02", "03"]) {
    await createManualTransaction(ctx, { accountId: acct.id, date: `${YEAR}-${month}-01`, amount: -450, description: "Rechnung Darl.-Leistung 4711081522 Zinsen 450,00" });
  }
  await createManualTransaction(ctx, { accountId: acct.id, date: `${YEAR}-04-01`, amount: -950, description: "Darl.-Leistung 4711081522 Zinsen 450,00 Tilgung 500,00" });

  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "withheld");
  assert.match(line.derived.causes.map((c) => c.text).join(" "), /Found 2 interest debits/);
  const need = line.derived.needs?.find((n) => n.kind === "cost-proposals");
  assert.ok(need && need.kind === "cost-proposals");
  assert.equal(need.proposals.length, 2, "the debit that also repays principal is not proposed");
  assert.equal(need.total, 900);

  for (const p of need.proposals) await acceptCostProposal(ctx, { propertyId: need.propertyId, key: p.key, kind: need.costKind });
  const after = (await vForm(ctx)).lines.get("v-interest");
  assert.equal(after?.figure, 900);
});

test("financing costs by Cost kind become their own line, apart from the interest", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await addCost(ctx, { input: { propertyId: id, kind: "loan-security", amount: 800, paidOn: `${YEAR}-01-20` } });
  await addCost(ctx, { input: { propertyId: id, kind: "loan-fee", amount: 200, paidOn: `${YEAR}-01-21` } });
  await addCost(ctx, { input: { propertyId: id, kind: "notary", amount: 5000, paidOn: `${YEAR}-01-22` } });
  const { lines } = await vForm(ctx);
  assert.equal(lines.get("v-financing-costs")?.figure, 1000, "the purchase notary is capitalised, not a financing cost");
  assert.equal(lines.get("v-interest"), undefined);
});

test("PRE-LETTING COSTS APPEAR WITH NO RENT, WITH THE EVIDENCE OF INTENT ON THE CHECKLIST", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  await addCost(ctx, { input: { propertyId: id, kind: "repair", amount: 1200, paidOn: `${YEAR}-04-10` } });
  const { pack, lines } = await vForm(ctx);
  assert.equal(lines.get("v-prelet-costs")?.figure, 1200);
  assert.equal(lines.get("v-maintenance"), undefined, "a cost before the first letting is not also an ordinary repair");
  const doc = pack.documents.find((d) => d.documentKey === "intent-to-let");
  assert.ok(doc, "the checklist names the evidence of intent to let");
  assert.deepEqual(doc.lines, [`v-prelet-costs@property:${id}`]);
});

test("after possession passed, a repair is an ordinary line", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ handoverDate: `${YEAR}-02-01` }));
  await addCost(ctx, { input: { propertyId: id, kind: "repair", amount: 700, paidOn: `${YEAR}-06-10` } });
  const { lines } = await vForm(ctx);
  assert.equal(lines.get("v-maintenance")?.figure, 700);
  assert.equal(lines.get("v-prelet-costs"), undefined);
});

test("DEPRECIATION shows straight line, and the options are lines of their own with none chosen", async () => {
  const ctx = await reader();
  await createProperty(ctx, flat({
    completionDate: `${YEAR}-01-05`, handoverDate: `${YEAR}-03-15`, landSharePct: 25, landShareSource: "contract",
  }));
  const { lines } = await vForm(ctx);
  // 300,000 building x 3% (completed after 2022) x 10/12.
  assert.equal(lines.get("v-afa-linear")?.figure, 7500);
  assert.equal(lines.get("v-afa-declining")?.figure, 12500, "300,000 x 5% x 10/12");
  const special = lines.get("v-afa-special");
  assert.ok(special && special.derived.kind === "withheld", "available in the EU, but it rests on facts Khipu does not hold");
  assert.equal(lines.get("v-afa-linear")?.provenance, "DERIVED");
  assert.equal(lines.get("v-afa-declining")?.provenance, "DERIVED");
});

test("with no land share the depreciation lines are withheld, and entering it on the property fills them", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ completionDate: "2020-06-01", handoverDate: `${YEAR}-01-01` }));
  const before = (await vForm(ctx)).lines.get("v-afa-linear");
  assert.ok(before && before.derived.kind === "withheld" && /land share/.test(before.derived.causes.map((c) => c.text).join(" ")));
  await updateProperty(ctx, { id, patch: { landSharePct: 20, landShareSource: "estimate" } });
  const after = (await vForm(ctx)).lines.get("v-afa-linear");
  assert.equal(after?.figure, 6400, "320,000 x 2%");
});

test("A PROPERTY ABROAD IN THE EU GETS THE RESIDENCE'S RULES AND CARRIES THE TREATY NOTICE", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ countryCode: "PT", handoverDate: `${YEAR}-02-01` }));
  await interest(ctx, id, 400, `${YEAR}-05-01`);
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "known");
  const text = line.derived.workings.join(" ");
  assert.match(text, /Portugal/);
  assert.match(text, /Germany/);
  assert.match(text, /does not model tax treaties/);
  assert.match(text, /Anlage AUS/);
  assert.doesNotMatch(text, /§2a/, "the loss restriction is for a third state");
});

test("A PROPERTY IN A THIRD STATE LOSES THE EU AND EEA ONLY LINES AND CARRIES THE LOSS RESTRICTION", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({
    countryCode: "BR", completionDate: `${YEAR}-01-05`, handoverDate: `${YEAR}-03-15`, landSharePct: 25, landShareSource: "contract",
  }));
  await interest(ctx, id, 400, `${YEAR}-05-01`);
  const { lines } = await vForm(ctx);
  assert.equal(lines.get("v-afa-declining"), undefined);
  assert.equal(lines.get("v-afa-special"), undefined);
  assert.equal(lines.get("v-afa-linear")?.figure, 7500, "straight line holds anywhere");
  const interestLine = lines.get("v-interest");
  assert.ok(interestLine && interestLine.derived.kind === "known");
  const text = interestLine.derived.workings.join(" ");
  assert.match(text, /Brazil/);
  assert.match(text, /does not model tax treaties/);
  assert.match(text, /only against rental income from Brazil/);
  assert.match(interestLine.authority, /§2a Abs\. 1 Satz 1 Nr\. 6 Buchst\. a EStG/, "the statute is under Authority");
});

test("AN AMOUNT IN A CURRENCY WITH NO RATE IS WITHHELD AND NAMES THE GAP, NEVER ADDED AT PAR", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ countryCode: "BR", currency: "BRL" }));
  await interest(ctx, id, 4000, `${YEAR}-05-01`);
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "withheld");
  assert.match(line.derived.causes.map((c) => c.text).join(" "), /no exchange rate is stored for BRL/i);
});

test("A CO-OWNED PROPERTY APPLIES ITS SHARE, AND SAYS SO", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ ownershipShare: 0.5, handoverDate: `${YEAR}-02-01` }));
  await interest(ctx, id, 600, `${YEAR}-05-01`);
  const line = (await vForm(ctx)).lines.get("v-interest");
  assert.ok(line && line.derived.kind === "known");
  assert.equal(line.figure, 300);
  assert.match(line.derived.workings.join(" "), /Ownership share applied: 50%/);
  assert.deepEqual(line.derived.sources, [{ label: "Flat (50% share)", amount: 300 }]);
});

test("the ownership share is set on the property's form and refused when it is not a fraction", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat());
  assert.equal((await getPropertyPage(ctx, { id })).property.ownershipShare, 1, "defaults to all of it");
  await updateProperty(ctx, { id, patch: { ownershipShare: 0.25 } });
  assert.equal((await getPropertyPage(ctx, { id })).property.ownershipShare, 0.25);
  for (const bad of [0, -0.5, 1.5, Number.NaN]) {
    await assert.rejects(updateProperty(ctx, { id, patch: { ownershipShare: bad } }), /ownership share/);
  }
});

test("ANLAGE V IS ONE FORM PER PROPERTY: each letting has its own form, its own lines and its own figures", async () => {
  const ctx = await reader();
  const a = await createProperty(ctx, flat({ name: "Flat A", handoverDate: `${YEAR}-02-01` }));
  const b = await createProperty(ctx, flat({ name: "Flat B", handoverDate: `${YEAR}-02-01` }));
  await interest(ctx, a.id, 100, `${YEAR}-05-01`);
  await interest(ctx, b.id, 40, `${YEAR}-05-01`);
  const { forms } = await vForms(ctx);
  assert.deepEqual(forms.map((f) => f.subject?.name), ["Flat A", "Flat B"]);
  assert.notEqual(forms[0]!.ref, forms[1]!.ref, "each form is addressed on its own");
  const lineOf = (i: number) => forms[i]!.lines.find((l) => l.lineKey === "v-interest");
  assert.equal(lineOf(0)?.figure, 100);
  assert.equal(lineOf(1)?.figure, 40);
  assert.notEqual(lineOf(0)?.key, lineOf(1)?.key);
  const first = lineOf(0)!.derived;
  const text = first.kind === "known" ? first.workings.join(" ") : "";
  assert.doesNotMatch(text, /Flat B/, "one property's form says nothing of another's");
});

test("ONE PROPERTY WITHHELD DOES NOT WITHHOLD ANOTHER'S LINES", async () => {
  const ctx = await reader();
  const a = await createProperty(ctx, flat({ name: "Flat A", handoverDate: `${YEAR}-02-01` }));
  const b = await createProperty(ctx, flat({ name: "Casa B", countryCode: "BR", currency: "BRL" }));
  await interest(ctx, a.id, 100, `${YEAR}-05-01`);
  await interest(ctx, b.id, 4000, `${YEAR}-05-01`);
  const { forms } = await vForms(ctx);
  const of = (name: string) => forms.find((f) => f.subject?.name === name)!.lines.find((l) => l.lineKey === "v-interest")!;
  assert.equal(of("Flat A").figure, 100);
  const casa = of("Casa B").derived;
  assert.equal(casa.kind, "withheld");
  assert.match(casa.kind === "withheld" ? casa.causes.map((c) => c.text).join(" ") : "", /no exchange rate is stored for BRL/i);
});

test("TICKS, OVERRIDES, DOCUMENTS AND THE FILED SNAPSHOT ARE EACH PROPERTY'S OWN", async () => {
  const ctx = await reader();
  const a = await createProperty(ctx, flat({ name: "Flat A", handoverDate: `${YEAR}-02-01` }));
  const b = await createProperty(ctx, flat({ name: "Flat B", handoverDate: `${YEAR}-02-01` }));
  await interest(ctx, a.id, 100, `${YEAR}-05-01`);
  await interest(ctx, b.id, 40, `${YEAR}-05-01`);
  const before = await vForms(ctx);
  const keyOf = (i: number) => before.forms[i]!.lines.find((l) => l.lineKey === "v-interest")!.key;
  await updateTaxLine(ctx, { year: YEAR, line: keyOf(0), change: { entered: true, override: 90 } });
  await assert.rejects(updateTaxLine(ctx, { year: YEAR, line: "v-interest@property:999999", change: { entered: true } }), /no line/);
  await assert.rejects(updateTaxLine(ctx, { year: YEAR, line: "v-interest", change: { entered: true } }), /no line/);

  const statements = before.pack.documents.filter((d) => d.documentKey === "loan-interest-statement");
  assert.equal(statements.length, 2, "each property's lender statement is its own document");
  assert.deepEqual(statements.map((d) => d.lines), [[keyOf(0)], [keyOf(1)]]);
  await updateTaxDocument(ctx, { year: YEAR, document: statements[1]!.key, change: { gathered: true } });

  await updateTaxFiling(ctx, { year: YEAR, filed: true });
  await interest(ctx, b.id, 5, `${YEAR}-06-01`);
  const after = await vForms(ctx);
  const [la, lb] = after.forms.map((f) => f.lines.find((l) => l.lineKey === "v-interest")!);
  assert.equal(la!.entered, true);
  assert.equal(la!.figure, 90, "the override is on Flat A's line only");
  assert.equal(lb!.entered, false);
  assert.equal(lb!.override, null);
  assert.equal(la!.sinceFiling, null, "Flat A did not move");
  assert.deepEqual(lb!.sinceFiling, { was: 40, added: false });
  assert.deepEqual(after.pack.documents.filter((d) => d.documentKey === "loan-interest-statement").map((d) => d.gathered), [false, true]);
});

test("a home the reader lives in has no letting lines", async () => {
  const ctx = await reader();
  const { id } = await createProperty(ctx, flat({ use: "home" }));
  await interest(ctx, id, 500, `${YEAR}-05-01`);
  assert.equal((await vForm(ctx)).lines.size, 0);
});

test("the property page carries one row to the lines, and a home carries none", async () => {
  const ctx = await reader();
  const let_ = await createProperty(ctx, flat());
  const home = await createProperty(ctx, flat({ name: "Home", use: "home" }));
  await interest(ctx, let_.id, 100, `${YEAR}-05-01`);
  const row = (await getPropertyPage(ctx, { id: let_.id })).taxRow;
  const ref = (await vForm(ctx)).form.ref;
  assert.deepEqual(row, { href: `/tax/${YEAR}/property?form=${encodeURIComponent(ref)}`, form: "Anlage V", year: YEAR },
    "the row opens this property's own Anlage V");
  assert.equal((await getPropertyPage(ctx, { id: home.id })).taxRow, null);
});

test("another reader's properties are not on this reader's form", async () => {
  const other = await reader();
  const { id } = await createProperty(other, flat());
  await interest(other, id, 500, `${YEAR}-05-01`);
  const mine = await reader();
  assert.equal((await vForm(mine)).lines.size, 0);
});

test("THE YEARS LIST READS EACH TABLE ONCE, HOWEVER MANY YEARS IT LISTS", async () => {
  /* getTaxYears builds every year's pack. Read per year, residences, marks,
     snapshots, properties, costs, loans and each loan's events were a query per
     table per year: a loop of queries inside a loop of years. Counted on the
     store the Operation is handed, over three years with a letting and a loan. */
  const ctx = await reader();
  for (const y of [YEAR - 1, YEAR + 1]) await setTaxResidence(ctx, { year: y, country: "DE", changedResidence: false });
  const { id } = await createProperty(ctx, flat({ contractDate: `${YEAR - 1}-01-10` }));
  await createLoan(ctx, { input: {
    propertyId: id, name: "Mortgage", principal: 200_000, annualRate: 3, method: "annuity",
    termMonths: 300, firstPaymentOn: `${YEAR - 1}-02-01`,
  } });
  await interest(ctx, id, 300, `${YEAR}-02-01`);
  /* A transaction two years back, so three years are listed. */
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  await createManualTransaction(ctx, { accountId: acct.id, date: `${YEAR - 1}-03-01`, amount: -10, description: "Bread" });

  const calls = new Map<string, number>();
  const counted = <T extends object>(name: string, target: T): T => new Proxy(target, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        calls.set(`${name}.${String(k)}`, (calls.get(`${name}.${String(k)}`) ?? 0) + 1);
        return (v as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
  const store = ctx.scope.store;
  const wrapped = new Proxy(store, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      return k === "tax" || k === "properties" || k === "loans" ? counted(String(k), v as object) : v;
    },
  });
  const scope: Scope = { ...ctx.scope, store: wrapped };
  const years = await getTaxYears({ ...ctx, scope }, undefined);
  assert.ok(years.years.length >= 3, `${years.years.length} years listed`);
  for (const read of [
    "tax.residences", "tax.lineMarks", "tax.documentMarks", "tax.filedSnapshots",
    "properties.list", "properties.costs", "loans.list", "loans.events",
  ]) {
    assert.ok((calls.get(read) ?? 0) <= 1, `${read} read ${calls.get(read)} times`);
  }
  assert.equal(calls.get("tax.filedSnapshot") ?? 0, 0, "no per-year snapshot read");
});
