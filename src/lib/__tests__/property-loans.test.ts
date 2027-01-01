import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  addLoan, addLoanEvent, closeLoan, createProperty, deleteLoan, deleteLoanEvent,
  listProperties, loanPayments, loanSchedule, updateLoan,
  type LoanScheduleView,
} from "@/lib/property";
import { forecastBasis, refinancingSoon } from "@/lib/property/labels";

/* ---------------------------------------------------------------------------
   Borrowed money, and the balance that is never stored.

   THE FIGURE THIS FEATURE EXISTS FOR IS `outstanding`. The table these loans
   replaced held the ORIGINAL principal and `netWorth` summed it, so five years
   into a mortgage a reader's debt had not moved since the day they signed and
   their net worth was understated by every repayment they had made. So every
   test here that touches a balance checks it against the schedule rather than
   against the principal, and one checks explicitly that the two differ.

   AND THE SECOND FIGURE IS THE ONE AT FIXED-RATE EXPIRY, which is knowable years
   ahead and decides whether the purchase survives. It is not the end of the term
   and it is not today's balance.
--------------------------------------------------------------------------- */

/* EVERY FIXTURE AND EVERY ROW READ-BACK GOES THROUGH THE PORT SINCE khipu-private#144, which
   is what lets this file run on either adapter. The five direct reads it used to
   hold — three of them `db.select().all().filter(...)`, which reads the whole
   table for one row — are repository calls now. */
const USER = "10a11000-dddd-4ddd-8ddd-dddddddddddd";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "loans@example.invalid" });

const only = async (id: number) =>
  (await listProperties(scope)).find((p) => p.id === id)!;

/**
 * The derived plan, or a failure naming the reason there was none.
 *
 * `loanSchedule` returns a plan OR why it withheld one, never both — so a test
 * that wants rows has to say that is what it expected, and gets a sentence
 * instead of a crash when the answer changes. Every assertion below that reads
 * `yearly` goes through here; the tests that expect NO plan assert the reason
 * itself, which is the stronger claim anyway.
 */
function derived(view: LoanScheduleView) {
  assert.equal(view.withheld, undefined, `expected a plan, withheld as "${view.withheld}"`);
  return {
    currency: view.currency!, dayCount: view.dayCount!, firstPeriod: view.firstPeriod!,
    yearly: view.yearly!, months: view.months!,
    totalInterest: view.totalInterest!, totalCostOfCredit: view.totalCostOfCredit!,
  };
}

function property(name: string, currency = "EUR") {
  return createProperty(scope, {
    name, countryCode: "DE", purchasePrice: 400_000, contractDate: "2020-01-15", currency,
  });
}

const ANNUITY = {
  name: "Annuitätendarlehen",
  lender: "ING",
  principal: 300_000,
  annualRate: 3.85,
  method: "annuity" as const,
  termMonths: 360,
  firstPaymentOn: "2020-03-01",
};

test("the balance owed is derived, and it is not the principal", async () => {
  /* The whole reason this table replaced the last one. Years into an annuity the
     two figures must differ, and the smaller one is the truth. */
  const id = await property("Mortgaged");
  await addLoan(scope, { propertyId: id, ...ANNUITY });

  const [loan] = (await only(id)).loans;
  assert.equal(loan!.facility, 300_000, "what was agreed");
  assert.equal(loan!.drawn, 300_000, "and with no tranche recorded, all of it was handed over");
  assert.ok(loan!.outstanding < 300_000, "what is owed today is less");
  assert.ok(loan!.outstanding > 200_000, "but a 30-year loan has not vanished either");
  assert.equal((await only(id)).debt, loan!.outstanding);

  /* THE NEXT PAYMENT IS THE NEXT INSTALMENT. It is found by skipping rows that
     cost nothing — a rule added for an undrawn facility sitting inside its
     commitment-free period, where every row really is €0 — and an ordinary loan
     must be unaffected by it, which only an ordinary loan can assert. */
  assert.ok(loan!.nextPayment, "a live annuity always has one");
  assert.ok(loan!.nextPayment!.amount > 1_000, `an instalment, not a fee: ${loan!.nextPayment!.amount}`);
  assert.ok(loan!.nextPayment!.date > new Date().toISOString().slice(0, 10),
    "and it is ahead, not behind");
});

test("a loan with no term shows what is drawn and no schedule", async () => {
  /* Guessing a first payment or a term would put an invented repayment plan in
     somebody's forecast. What is drawn is still owed, so that is reported. */
  const id = await property("Unscheduled");
  await addLoan(scope, {
    propertyId: id, name: "Bridging", principal: 50_000, annualRate: 4, method: "bullet",
  });

  const [loan] = (await only(id)).loans;
  assert.equal(loan!.outstanding, 50_000);
  assert.equal((await loanSchedule(scope, loan!.id)).withheld, "no-terms", "no invented plan");
});

test("a TERM with no first payment date is still not a schedule", async () => {
  /* The case the guard is actually for, and a mutation test found that the
     obvious test missed it. `toTerms` defaults a missing start date to TODAY, so
     without the guard a loan that has a term but no agreed first payment gets a
     complete, plausible-looking amortisation beginning this month — an invented
     repayment plan in somebody's forecast, which is precisely what the comment
     beside that default says must not happen.

     A loan with no TERM produces zero rows whatever you do, so asserting on that
     one proved nothing. */
  const id = await property("Term, no date");
  const loan = await addLoan(scope, {
    propertyId: id, name: "Agreed but undated", principal: 80_000,
    annualRate: 3, method: "annuity", termMonths: 240,
  });

  assert.equal(
    (await loanSchedule(scope, loan)).withheld, "no-terms", "no plan without a start date",
  );
  assert.equal(
    (await only(id)).loans[0]!.outstanding, 80_000, "what is drawn, not a computed balance",
  );
});

test("an undrawn facility is not debt", async () => {
  /* A staged build draws in tranches. Money the lender has agreed to but not
     handed over is not owed, and counting the facility would overstate the debt
     by everything still to come. */
  const id = await property("Building");
  const loan = await addLoan(scope, {
    propertyId: id, name: "Staged", principal: 300_000, annualRate: 3.5,
    method: "annuity", termMonths: 360, firstPaymentOn: "2020-03-01",
  });
  await addLoanEvent(scope, { loanId: loan, kind: "disbursement", date: "2020-02-01", amount: 100_000 });
  await addLoanEvent(scope, { loanId: loan, kind: "disbursement", date: "2099-01-01", amount: 200_000 });

  const [view] = (await only(id)).loans;
  assert.equal(view!.facility, 300_000);
  assert.equal(view!.drawn, 100_000, "only what has actually arrived");
  assert.ok(view!.outstanding <= 100_000, "and never more than that");
});

test("a facility signed and not yet drawn is not debt, and says so", async () => {
  /* THE UNDRAWN CASE WITH NO EVENTS AT ALL, which is where the whole principal
     used to be invented as debt: a Bauträger loan is signed months before the
     first MaBV rate is called, and until then there is nothing to record. The
     lender charging Bereitstellungszinsen is what says the money has not been
     handed over, so `commitmentRate` is what stops the drawdown being assumed. */
  const id = await property("Committed, undrawn");
  const loan = await addLoan(scope, {
    propertyId: id, name: "Hauptdarlehen", principal: 250_000, annualRate: 4,
    method: "annuity", termMonths: 360, firstPaymentOn: "2026-01-31",
    interestOnlyMonths: 18, commitmentRate: 3,
  });

  const [view] = (await only(id)).loans;
  assert.equal(view!.facility, 250_000, "what has been agreed");
  assert.equal(view!.drawn, 0, "and not a cent of it handed over");
  assert.equal(view!.outstanding, 0, "so nothing is owed");
  assert.equal((await only(id)).debt, 0, "and the property carries no debt for it");

  /* WHAT IT DOES COST IS THE COMMITMENT FEE: 250,000 at 3%/yr = 625/month, and
     it is the next payment because there is no instalment to make. */
  assert.ok(view!.nextPayment, "waiting is not free, and the fee is a payment");
  assert.ok(Math.abs(view!.nextPayment!.amount - 625) < 0.01,
    `expected the fee alone, got ${view!.nextPayment!.amount}`);

  /* AND NO REPAYMENT PLAN IS PROJECTED, with the reason named. Amortising an
     undrawn facility produced the worst table in the app — thirty years of "€0
     interest · €0 off the balance" beneath a six-figure commitment total that
     assumed the money was never called. The instalment is quoted from the
     balance on the day the money lands and cannot be quoted before it. */
  assert.equal((await loanSchedule(scope, loan)).withheld, "nothing-drawn",
    "nothing to amortise, and the screen is told which of the two reasons it is");

  // And the first tranche turns it into a debt, with no other change.
  await addLoanEvent(scope, { loanId: loan, kind: "disbursement", date: "2026-02-15", amount: 100_000 });
  const after = (await only(id)).loans[0]!;
  assert.equal(after.drawn, 100_000);
  assert.ok(after.outstanding > 99_000, `interest only, so it stands still: ${after.outstanding}`);
});

test("an overpayment moves the schedule and shortens the loan", async () => {
  const id = await property("Overpaid");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });
  const before = (await only(id)).loans[0]!.outstanding;

  await addLoanEvent(scope, { loanId: loan, kind: "overpayment", date: "2021-01-15", amount: 20_000 });

  const after = (await only(id)).loans[0]!.outstanding;
  assert.ok(after < before - 19_000, `expected the balance to drop: ${before} -> ${after}`);

  // And removing it puts the balance back, because nothing is stored.
  const events = (await scope.store.loans.events()).filter((e) => e.loanId === loan);
  await deleteLoanEvent(scope, events[0]!.id);
  assert.equal((await only(id)).loans[0]!.outstanding, before);
});

test("two loans are two schedules and one combined debt", async () => {
  /* A purchase split across a promotional lender and a commercial one is
     ordinary, and their fixed-rate periods structurally cannot coincide when one
     is fixed by programme. */
  const id = await property("Two lenders");
  const a = await addLoan(scope, { propertyId: id, ...ANNUITY, principal: 200_000, fixedUntil: "2030-03-01" });
  const b = await addLoan(scope, {
    propertyId: id, name: "KfW", lender: "KfW", principal: 100_000, annualRate: 2.1,
    method: "annuity", termMonths: 240, firstPaymentOn: "2020-03-01", fixedUntil: "2030-03-01",
  });

  const p = await only(id);
  assert.equal(p.loans.length, 2);
  /* ROUNDED ON BOTH SIDES. `debt` is rounded to the cent, as every figure that
     reaches a screen is; adding two unrounded balances gives …78000000003. The
     first version of this assertion compared the two directly and failed on
     float dust, which is the test being naive rather than the total being wrong. */
  const sum = Math.round((p.loans[0]!.outstanding + p.loans[1]!.outstanding) * 100) / 100;
  assert.equal(p.debt, sum);
  assert.ok(derived(await loanSchedule(scope, a)).yearly.length > 0);
  assert.ok(derived(await loanSchedule(scope, b)).yearly.length > 0);
  assert.notEqual(
    derived(await loanSchedule(scope, a)).yearly.length,
    derived(await loanSchedule(scope, b)).yearly.length,
    "a 30-year and a 20-year loan do not run out together",
  );
});

test("the balance at fixed-rate expiry is neither today's nor the term's end", async () => {
  const id = await property("Fixed");
  await addLoan(scope, { propertyId: id, ...ANNUITY, fixedUntil: "2030-03-01" });

  const [loan] = (await only(id)).loans;
  assert.ok(loan!.balanceAtFixedEnd != null);
  assert.ok(loan!.balanceAtFixedEnd! < loan!.outstanding, "it keeps falling until then");
  assert.ok(loan!.balanceAtFixedEnd! > 0, "and a 30-year loan is not repaid in ten");
});

test("closing a loan leaves the debt figure but keeps the record", async () => {
  const id = await property("Closing");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });
  assert.ok((await only(id)).debt > 0);

  await closeLoan(scope, loan);

  assert.equal((await only(id)).debt, 0, "a repaid loan is not debt");
  assert.equal((await only(id)).loans.length, 0, "and drops out of the list");
  /* ASKED FOR BY ID RATHER THAN SCANNED FOR, and `loans.find` is user-scoped —
     so this also asserts the row is still THIS reader's. The whole-table scan it
     replaces would have been satisfied by somebody else's loan. */
  assert.ok(
    await scope.store.loans.find(loan),
    "but the row survives — it is history, not a mistake",
  );
});

test("deleting a loan takes its events with it", async () => {
  const id = await property("Deleting");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });
  await addLoanEvent(scope, { loanId: loan, kind: "overpayment", date: "2021-01-15", amount: 1_000 });

  await deleteLoan(scope, loan);

  assert.equal((await only(id)).loans.length, 0);
  assert.equal(
    (await scope.store.loans.events()).filter((e) => e.loanId === loan).length, 0,
  );
});

test("a loan in another currency is NOT added to the property's debt at par", async () => {
  /* The 1:1 assumption lib/money/currency.ts says IN CAPITALS it exists to kill.
     It was fixed for accounts, reintroduced for property, fixed again — and it
     was still here between a property and its own loans, where summing a Swiss
     franc balance into a euro figure looks perfectly fine. */
  const id = await property("Euro flat", "EUR");
  await addLoan(scope, { propertyId: id, ...ANNUITY, principal: 200_000 });
  await addLoan(scope, {
    propertyId: id, name: "Swiss tranche", principal: 100_000, currency: "CHF",
    annualRate: 1.9, method: "annuity", termMonths: 240, firstPaymentOn: "2020-03-01",
  });

  const p = await only(id);
  const euro = p.loans.find((l) => l.currency === "EUR")!;
  assert.equal(p.debt, euro.outstanding, "only the loans in the property's own currency");
  assert.equal(p.debtExcluded.length, 1, "and the other one is NAMED");
  assert.equal(p.debtExcluded[0]!.currency, "CHF");
  assert.ok(p.debtExcluded[0]!.outstanding > 0);
  assert.equal(p.equityAtCost, p.atCost - euro.outstanding);
});

test("the schedule is summarised by year, and a year opens into its months", async () => {
  /* Several hundred rows is not a disclosure. The year rows are what a screen
     shows; the months are fetched for the one year a reader opens. */
  const id = await property("Summarised");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });

  const { yearly } = derived(await loanSchedule(scope, loan));
  assert.ok(yearly.length >= 30 && yearly.length <= 32, `30 years of rows, got ${yearly.length}`);
  assert.equal(yearly[0]!.year, 2020);
  assert.ok(yearly[0]!.interest > 0);
  assert.ok(yearly[0]!.principal > 0);
  assert.ok(yearly[0]!.closing < yearly[0]!.opening, "the balance falls across the year");

  const first = derived(await loanSchedule(scope, loan, 2021));
  assert.equal(first.months.length, 12, "a full year of instalments");
  assert.equal(first.months[0]!.date.slice(0, 4), "2021");
  assert.equal(
    derived(await loanSchedule(scope, loan)).months.length, 0, "not shipped unless asked for",
  );
});

test("interest over the whole loan is reported, because it makes offers comparable", async () => {
  const id = await property("Comparable");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });
  const { totalInterest, totalCostOfCredit } = derived(await loanSchedule(scope, loan));
  assert.ok(totalInterest > 100_000, "a 3.85% annuity over 30 years costs a lot");
  assert.ok(totalCostOfCredit >= totalInterest, "fees and commitment charges only add");
});

test("what cannot be a loan is refused, in words", async () => {
  const id = await property("Refusals");
  await assert.rejects(() => addLoan(scope, { propertyId: id, ...ANNUITY, name: "  " }), /name/i);
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, principal: 0 }), /principal/i,
  );
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, annualRate: -1 }), /rate/i,
  );
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, method: "guesswork" as never }),
    /method/i,
  );
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, firstPaymentOn: "2020-02-31" }),
    /first payment/i,
  );
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, termMonths: 0 }), /term/i,
  );
  await assert.rejects(
    () => addLoan(scope, { propertyId: id, ...ANNUITY, dayCount: "30/360" as never }), /day-count/i,
  );
});

test("editing a loan through the FORM'S OWN PAYLOAD keeps its schedule", async () => {
  /* WRITTEN FROM A REPRODUCED FAILURE. The dialog sends every field it holds, so
     a change to one of them arrives alongside the rest. It could not seed the
     term or the first payment date — `LoanView` did not carry them — so it sent
     nulls, `updateLoan` wrote them, and renaming a loan silently erased its
     schedule: `outstanding` jumped from a part-repaid figure back to the full €300,000
     facility, and the fixed-rate notice lost the balance it exists to show.

     The old test only ever patched `annualRate` on its own, which is the one
     shape that could not fail. This sends what the form sends. */
  const id = await property("Round trip");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY, dayCount: "actual-365", fixedUntil: "2030-03-01" });
  const before = (await only(id)).loans[0]!;

  const view = (await only(id)).loans[0]!;
  await updateLoan(scope, loan, {
    propertyId: id,
    name: view.name,
    lender: view.lender,
    principal: view.facility,
    currency: view.currency,
    annualRate: 4.5,
    method: view.method,
    dayCount: view.dayCount,
    termMonths: view.termMonths,
    firstPaymentOn: view.firstPaymentOn,
    fixedUntil: view.fixedUntil,
    interestOnlyMonths: view.interestOnlyMonths,
    monthlyFees: view.monthlyFees,
    commitmentRate: view.commitmentRate,
    note: view.note,
  });

  const after = (await only(id)).loans[0]!;
  assert.equal(after.annualRate, 4.5, "the change landed");
  assert.equal(after.termMonths, 360, "and the term survived");
  assert.equal(after.dayCount, "actual-365", "and so did the declared convention");
  assert.equal(after.firstPaymentOn, "2020-03-01");
  assert.ok(after.outstanding < before.facility, "so the balance is still derived, not the facility");
  assert.ok(
    derived(await loanSchedule(scope, loan)).yearly.length > 0, "and the schedule still exists",
  );
  assert.ok(after.balanceAtFixedEnd != null, "and the refinancing figure with it");
});

test("editing validates what adding validates", async () => {
  const id = await property("Edited");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });
  await assert.rejects(() => updateLoan(scope, loan, { principal: -1 }), /principal/i);
  await assert.rejects(() => updateLoan(scope, loan, { method: "nope" as never }), /method/i);

  await updateLoan(scope, loan, { annualRate: 4.5 });
  assert.equal((await only(id)).loans[0]!.annualRate, 4.5);
});

test("a loan event must be one of the two kinds, on a loan you own", async () => {
  const other = "10a11001-eeee-4eee-8eee-eeeeeeeeeeee";
  const theirs = scopeFor(other);
  await theirs.store.users.ensure({ email: "loans2@example.invalid" });
  const id = await property("Guarded");
  const loan = await addLoan(scope, { propertyId: id, ...ANNUITY });

  await assert.rejects(() => addLoanEvent(scope, {
    loanId: loan, kind: "haircut" as never, date: "2021-01-01", amount: 1,
  }), /kind/i);

  await assert.rejects(() => addLoanEvent(theirs, {
    loanId: loan, kind: "overpayment", date: "2021-01-01", amount: 1,
  }), /No such loan/);
  await assert.rejects(() => updateLoan(theirs, loan, { name: "Stolen" }), /No such loan/);
  await assert.rejects(() => deleteLoan(theirs, loan), /No such loan/);
  await assert.rejects(() => loanSchedule(theirs, loan), /No such loan/);
});

test("a loan may exist without a property, and does not appear on one", async () => {
  /* A car loan wants the same schedule and the same honest balance. It just has
     no property behind it. */
  const id = await property("Unrelated");
  const car = await addLoan(scope, {
    propertyId: null, name: "Autokredit", principal: 18_000, annualRate: 5.9,
    method: "annuity", termMonths: 60, firstPaymentOn: "2024-01-01",
  });
  assert.equal((await only(id)).loans.length, 0);
  assert.ok(
    derived(await loanSchedule(scope, car)).yearly.length > 0, "but it still has a schedule",
  );
});

test("a schedule carries what it was worked out on, and says it", async () => {
  /* FROM THE SAME READ AS THE FIGURES. The screen used to label them from its own copy
     of the loan, so an edit could put one convention's name over another's totals. */
  const plan = async (dates: string[], dayCount: "actual-360" | null) => {
    const id = await addLoan(scope, {
      propertyId: null, name: "Basis", principal: 100_000, currency: "EUR", annualRate: 3, method: "annuity",
      termMonths: 120, firstPaymentOn: "2026-03-28", dayCount,
    });
    for (const date of dates) await addLoanEvent(scope, { loanId: id, kind: "disbursement", date, amount: 50_000 });
    return derived(await loanSchedule(scope, id));
  };

  const plain = await plan([], null);
  assert.deepEqual([plain.currency, plain.dayCount, plain.firstPeriod], ["EUR", null, { basis: "assumed-full" }]);
  assert.match(forecastBasis(plain).join("; "), /30\/360, which is assumed.*charged in full.*no payout date/);

  const dated = await plan(["2026-02-28", "2026-03-10"], "actual-360");
  assert.equal(dated.firstPeriod, null, "opening day: the days since it are the period");
  assert.deepEqual(forecastBasis(dated), ["interest counted act/360, as the loan declares"]);

  const early = await plan(["2025-12-01"], null);
  assert.deepEqual(early.firstPeriod, { basis: "capped", from: "2026-02-28" });
  assert.match(forecastBasis(early).join("; "), /before 2026-02-28 is not included/);
});

test("the refinancing notice covers a year ahead and says nothing beyond it", () => {
  /* "Appears ONLY within twelve months" is half a rule, and the half that matters
     is the loan fixed a decade out saying nothing — otherwise the notice sits on
     the page for years and stops being read. Driving it showed the positive case;
     this pins the negative one. */
  const loans = [
    { fixedUntil: "2026-06-01" },   // inside a year of the `today` below
    { fixedUntil: "2035-05-01" },   // a decade out
    { fixedUntil: null },           // not fixed at all
    { fixedUntil: "2019-01-01" },   // already passed — still due, still shown
  ];
  const soon = refinancingSoon(loans, "2026-01-15");
  assert.deepEqual(soon.map((l) => l.fixedUntil), ["2026-06-01", "2019-01-01"]);
});

test("loanPayments answers for a window, and the window excludes its own start", async () => {
  /* WRITTEN BECAUSE A MUTATION SURVIVED. `loanPayments` documents itself as
     returning `(from, to]`, but the only caller — the cashflow source — applies
     the same bound again on the way out, so deleting the bound here changed no
     test. A public function whose stated contract is enforced only by its
     current caller is a contract the next caller will not get.

     The lower bound is exclusive on purpose: a repayment dated today has either
     already left the account or is about to, and the port's rule is that an
     Expectation is strictly future money. */
  const id = await property("Windowed");
  const l = await addLoan(scope, {
    propertyId: id, name: "Mortgage", principal: 120_000, annualRate: 3,
    method: "annuity", termMonths: 240, firstPaymentOn: "2026-02-01",
  });
  const mine = async (from: string, to: string) =>
    (await loanPayments(scope, from, to)).filter((p) => p.loanId === l).map((p) => p.date);

  assert.deepEqual(
    await mine("2026-01-15", "2026-04-15"), ["2026-02-01", "2026-03-01", "2026-04-01"],
  );
  assert.deepEqual(
    await mine("2026-02-01", "2026-04-15"), ["2026-03-01", "2026-04-01"],
    "a payment dated exactly `from` is not ahead of it",
  );
  assert.deepEqual(
    await mine("2026-01-15", "2026-03-01"), ["2026-02-01", "2026-03-01"],
    "but the far end is inclusive — the window is (from, to]",
  );
  assert.deepEqual(await mine("2026-01-15", "2026-01-20"), [], "a window with no payment in it");
});

test("loanPayments carries what the caller needs to decide whose loan it is", async () => {
  /* It deliberately returns EVERY open loan, including borrowing with no property
     behind it, because whether a car loan belongs in a given forecast is the
     caller's judgement and not this function's. That is only safe if the caller
     can tell them apart. */
  const id = await property("Secured");
  const secured = await addLoan(scope, {
    propertyId: id, name: "Mortgage", principal: 100_000, annualRate: 3,
    method: "annuity", termMonths: 120, firstPaymentOn: "2026-02-01",
  });
  const car = await addLoan(scope, {
    propertyId: null, name: "Car", principal: 20_000, annualRate: 6,
    method: "annuity", termMonths: 48, firstPaymentOn: "2026-02-01",
  });

  const rows = await loanPayments(scope, "2026-01-15", "2026-02-15");
  assert.equal(rows.find((p) => p.loanId === secured)!.propertyId, id);
  assert.equal(rows.find((p) => p.loanId === car)!.propertyId, null, "and the car loan is here too");
  assert.equal(rows.find((p) => p.loanId === car)!.currency, "EUR");
  assert.ok(rows.find((p) => p.loanId === car)!.amount > 0, "with what actually leaves the account");
});

test("an unschedulable loan reports no balance at fixed-rate expiry", async () => {
  /* CAUGHT BY THE TYPECHECKER, NOT BY A TEST, which is why it is now a test.
     Extracting `schedulable` into a function left one call site reading the
     function itself — always truthy — so a loan with a fixed-rate date but no
     term computed `balanceAt` anyway and reported a refinancing figure derived
     from a schedule that does not exist. That figure is the one the whole loan
     module says decides whether a purchase survives, so an invented one is worse
     than none.

     The rest of the view still has to work: what is drawn is still owed. */
  const id = await property("Fixed but unscheduled");
  await addLoan(scope, {
    propertyId: id, name: "Bridging", principal: 80_000, annualRate: 4,
    method: "bullet", fixedUntil: "2027-06-01",
  });

  const [loan] = (await only(id)).loans;
  assert.equal(loan!.balanceAtFixedEnd, undefined, "no schedule, so no figure at its expiry");
  assert.equal(loan!.outstanding, 80_000, "but what was drawn is still reported");
});
