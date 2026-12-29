import assert from "node:assert/strict";
import { test } from "node:test";
import {
  annuityPayment, balanceAt, schedule, totalCostOfCredit, totalInterest,
  type LoanTerms,
} from "@/lib/property/schedule";
/* `addMonths` moved to `holding-period` when vesting needed a third copy of it.
   The case below stays here as well as there: what it guards is that a LOAN's
   instalments do not drift a day every February, which is a claim about this
   schedule rather than about the helper. */
import { addMonths } from "@/lib/holding-period";

/* ---------------------------------------------------------------------------
   The loan engine, checked against arithmetic that can be done by hand.

   NO FIXTURES FROM THE REAL DATABASE HERE, on purpose. This is a product, not
   a model of one reader's two flats: the cases below are a German annuity, a
   Brazilian SAC, an interest-only tranche, a staged build and an inflation-
   linked balance, because those are the shapes a mortgage comes in anywhere.

   Where a figure is asserted exactly it is because it is derivable in closed
   form and I have checked it independently — not because the code produced it.
--------------------------------------------------------------------------- */

const base: LoanTerms = {
  principal: 100_000, annualRate: 6, termMonths: 12,
  firstPaymentOn: "2026-01-31", method: "annuity",
};

test("addMonths clamps into a shorter month rather than overflowing", () => {
  // 31 Jan + 1 month is 28 Feb. Naive date maths gives 3 March, which silently
  // shifts every subsequent instalment.
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29", "leap year");
  assert.equal(addMonths("2026-01-15", 12), "2027-01-15");
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
});

test("the annuity formula matches the closed form, and survives a zero rate", () => {
  // 100,000 at 0.5%/month over 12: p·i/(1−(1+i)^−n) = 8606.643...
  assert.ok(Math.abs(annuityPayment(100_000, 0.005, 12) - 8606.64) < 0.01);
  // An interest-free loan is a real thing; dividing by zero is not an answer.
  assert.equal(annuityPayment(12_000, 0, 12), 1000);
  assert.equal(annuityPayment(1000, 0.005, 0), 0);
});

test("an annuity closes at exactly zero and repays exactly what was lent", () => {
  const rows = schedule(base);
  assert.equal(rows.length, 12);
  assert.equal(rows.at(-1)!.closing, 0, "a schedule that does not close is not a schedule");
  const repaid = rows.reduce((s, r) => s + r.principal + r.extra, 0);
  assert.ok(Math.abs(repaid - 100_000) < 0.05, `repaid ${repaid}, lent 100000`);

  // The defining property: the payment is constant and the split moves.
  const payments = rows.map((r) => Math.round(r.payment));
  assert.equal(new Set(payments.slice(0, -1)).size, 1, "annuity payments should not vary");
  assert.ok(rows[0]!.interest > rows.at(-1)!.interest, "interest should fall");
  assert.ok(rows[0]!.principal < rows.at(-1)!.principal, "principal should rise");
});

test("constant-principal (SAC) repays evenly and costs less than annuity", () => {
  const sac = schedule({ ...base, method: "constant-principal" });
  assert.equal(sac.at(-1)!.closing, 0);

  const principals = sac.map((r) => Math.round(r.principal));
  assert.equal(new Set(principals).size, 1, "SAC repays a constant principal");
  assert.equal(principals[0], Math.round(100_000 / 12));

  // The payment falls, which is the whole reason a borrower picks it.
  assert.ok(sac[0]!.payment > sac.at(-1)!.payment);

  /* AND IT IS CHEAPER. SAC runs the balance off faster, so less interest
     accrues. A comparison screen that shows only the first instalment makes
     SAC look worse, which is exactly backwards. */
  assert.ok(
    totalInterest({ ...base, method: "constant-principal" }) < totalInterest(base),
    "SAC should cost less interest than annuity over the same term",
  );
});

test("a bullet loan repays nothing until the end", () => {
  const rows = schedule({ ...base, method: "bullet" });
  assert.ok(rows.slice(0, -1).every((r) => r.principal === 0));
  assert.equal(rows.at(-1)!.principal, 100_000);
  assert.equal(rows.at(-1)!.closing, 0);
  // Every month costs the same interest, because nothing was ever repaid.
  assert.equal(new Set(rows.map((r) => r.interest)).size, 1);
});

test("an interest-only period leaves the balance untouched, then amortises the rest", () => {
  /* KfW's tilgungsfreie Anlaufzeit. The danger it creates is that the balance
     at the end of the fixed-rate period is far higher than a borrower expects,
     so the test is on the balance, not on the payment. */
  const rows = schedule({ ...base, termMonths: 24, interestOnlyMonths: 12 });
  assert.equal(rows[11]!.closing, 100_000, "nothing should be repaid in the free period");
  assert.ok(rows.slice(0, 12).every((r) => r.principal === 0));
  assert.equal(rows.at(-1)!.closing, 0);

  const withFree = balanceAt({ ...base, termMonths: 24, interestOnlyMonths: 12 }, "2026-12-31");
  const without = balanceAt({ ...base, termMonths: 24 }, "2026-12-31");
  assert.ok(withFree > without, "the free period must leave MORE outstanding, not less");
});

test("a staged build accrues interest only on what has been drawn", () => {
  const staged: LoanTerms = {
    ...base, termMonths: 24, interestOnlyMonths: 12,
    disbursements: [
      { date: "2026-01-01", amount: 40_000 },
      { date: "2026-07-01", amount: 60_000 },
    ],
  };
  const rows = schedule(staged);
  /* Month one is charged on 40k, not on the 100k facility, and for the 29 days
     after the payout: 40,000 × 6% × 29/360. */
  assert.equal(rows[0]!.interest, 193.33);
  assert.equal(rows[1]!.interest, 200, "a full month of the first tranche");
  // The month the second tranche lands: 200 on the 40k, 60,000 × 6% × 29/360 on the rest.
  assert.equal(rows[6]!.interest, 490);
  assert.equal(rows[7]!.interest, 500, "and the full 100k from the month after");
  assert.equal(rows.at(-1)!.closing, 0);
});

test("undrawn money still costs something once the free period ends", () => {
  /* Bereitstellungszinsen. Real, deductible, and absent from most models — a
     slow build on a 100%-financed purchase pays this for months. */
  const terms: LoanTerms = {
    ...base, termMonths: 24, interestOnlyMonths: 12,
    disbursements: [
      { date: "2026-01-01", amount: 40_000 },
      { date: "2026-12-01", amount: 60_000 },
    ],
    commitmentRate: 3, commitmentFreeUntil: "2026-06-30",
  };
  const rows = schedule(terms);
  assert.equal(rows[0]!.commitmentFee, 0, "nothing is charged inside the free period");
  // 60,000 undrawn at 3%/yr = 150/month.
  assert.ok(Math.abs(rows[6]!.commitmentFee - 150) < 1, `fee ${rows[6]!.commitmentFee}`);
  /* THE MONTH OF THE DRAW CHARGES ONE OR THE OTHER FOR EVERY DAY. The tranche costs
     interest for 29 days, so it was undrawn for the thirtieth: 60,000 × 3% × 1/360. */
  assert.equal(rows[11]!.commitmentFee, 5);
  assert.ok(
    totalCostOfCredit(terms) > totalInterest(terms),
    "the commitment fee should show up in the cost of credit",
  );
});

test("a facility that charges for undrawn money is never assumed drawn", () => {
  /* THE BUG, AND IT ONLY ERRED ONE WAY. With no disbursement recorded this
     engine invented one — the whole principal, on `firstPaymentOn` — so a
     facility that had been signed and not yet drawn reported every cent of it as
     debt from day one, plus interest on money the lender had never advanced.

     That is the state a staged build is in when a reader first enters it: the
     contract exists, the first rate has not been called, and there is nothing to
     record. So the shape most likely to be typed produced the largest possible
     error, in the direction this app must never get wrong.

     `commitmentRate` IS THE INTENT, and it is not a guess: it is the lender
     charging for money it has NOT handed over. A facility carrying one cannot be
     assumed handed over in full. `interestOnlyMonths` is deliberately NOT read
     the same way — a promotional tranche drawn in one go at completion commonly
     starts with years of interest only, and reading that as a staged drawdown
     would zero out a real debt. */
  const facility: LoanTerms = {
    principal: 200_000, annualRate: 4, termMonths: 360,
    firstPaymentOn: "2026-01-31", method: "annuity",
    interestOnlyMonths: 18, commitmentRate: 3, commitmentFreeUntil: "2026-06-30",
  };
  const rows = schedule(facility);

  assert.ok(rows.every((r) => r.opening === 0 && r.closing === 0), "undrawn is not owed");
  assert.ok(rows.every((r) => r.interest === 0), "and money never advanced costs no interest");
  assert.equal(totalInterest(facility), 0);
  assert.equal(balanceAt(facility, "2027-06-30"), 0, "not on any date, not just at the start");

  /* AND THE FEE IS THE COST THAT IS REAL. It has to survive the schedule NOT
     breaking off at its first zero row — the early exit is for a loan that has
     been repaid, and a facility nobody has drawn has not been repaid. */
  assert.equal(rows[0]!.commitmentFee, 0, "nothing inside the free period");
  const charged = rows.filter((r) => r.commitmentFee > 0);
  // Six instalments fall on or before the free date (Jan to Jun), and every one
  // of the remaining 354 is charged — the fee does not stop while it is undrawn.
  assert.equal(charged.length, rows.length - 6, "every month after it, for as long as it stays undrawn");
  // 200,000 at 3%/yr = 500/month, and it is the whole payment.
  assert.ok(Math.abs(charged[0]!.commitmentFee - 500) < 0.01, `fee ${charged[0]!.commitmentFee}`);
  assert.equal(charged[0]!.payment, charged[0]!.commitmentFee);
  assert.ok(totalCostOfCredit(facility) > 0, "waiting is not free");
});

test("a plain loan with no disbursements is still handed over at the start", () => {
  /* The other half of the rule, and the reason it is not simply "no rows means
     nothing drawn": an ordinary completed purchase is drawn once, at completion,
     and nobody records a tranche for it. Reading that as an undrawn facility
     would report zero debt on every mortgage in the app. */
  assert.ok(balanceAt(base, "2026-01-31") > 90_000, "an ordinary loan is owed");
  assert.ok(totalInterest(base) > 0, "and it costs interest");

  /* AND AN INTEREST-ONLY HEAD START DOES NOT CHANGE THAT, which is the half of
     the rule that is easiest to get wrong: a tilgungsfreie Anlaufzeit says
     nothing about HOW the money arrived. A promotional tranche is commonly drawn
     in one go at completion and still opens with years of interest only, so
     reading that field as a staged drawdown would erase a debt that is real. */
  const interestOnly: LoanTerms = { ...base, termMonths: 24, interestOnlyMonths: 12 };
  assert.equal(balanceAt(interestOnly, "2026-06-30"), 100_000, "drawn in full, and standing still");
  assert.ok(totalInterest(interestOnly) > 0);
});

test("an indexed balance can rise while it is being paid", () => {
  /* The Brazilian case, and the one that most surprises a reader: correction is
     applied BEFORE amortisation, so paying every month is not the same as the
     balance going down. */
  const rows = schedule({
    ...base, termMonths: 12, annualRate: 0,
    indexFactor: () => 1.01,                 // +1% a month
  });
  assert.ok(rows[0]!.indexation > 0);
  assert.ok(rows[0]!.closing > 100_000 - rows[0]!.principal - 1,
    "indexation should have been added before amortisation");
  assert.equal(rows.at(-1)!.closing, 0, "it must still close");
});

test("monthly fees are in the payment but buy nothing", () => {
  // Brazil's MIP/DFI and taxa de administração. A P&I-only model understates
  // what actually leaves the account.
  const rows = schedule({ ...base, monthlyFees: 80 });
  assert.equal(rows[0]!.fees, 80);
  const plain = schedule(base);
  assert.ok(Math.abs(rows[0]!.payment - plain[0]!.payment - 80) < 0.01);
  assert.equal(rows.at(-1)!.closing, 0, "fees must not affect repayment");
});

test("an extra payment shortens the loan and cuts the interest", () => {
  const withExtra: LoanTerms = {
    ...base, termMonths: 36, extraPayments: [{ date: "2026-06-15", amount: 20_000 }],
  };
  assert.ok(totalInterest(withExtra) < totalInterest({ ...base, termMonths: 36 }));
  assert.equal(schedule(withExtra).at(-1)!.closing, 0);
});

test("balanceAt answers for any date, including before the first payment", () => {
  const staged: LoanTerms = {
    ...base, termMonths: 24, interestOnlyMonths: 12,
    disbursements: [
      { date: "2026-01-01", amount: 40_000 },
      { date: "2026-07-01", amount: 60_000 },
    ],
  };
  // Before anything is drawn, nothing is owed — not the facility.
  assert.equal(balanceAt(staged, "2025-12-01"), 0, "an undrawn facility is not a debt");
  // Between tranches only the first is owed. This is the figure a net-worth
  // screen needs during a build.
  assert.equal(balanceAt(staged, "2026-01-15"), 40_000);
  assert.ok(balanceAt(staged, "2026-08-31") >= 100_000 - 1);
  assert.equal(balanceAt(staged, "2099-01-01"), 0);
});

test("two loans on one property are two schedules, and the worst year is neither one alone", () => {
  /* The KfW-plus-bank shape, stated as a product rule rather than a German one:
     a promotional tranche is short, fixed and often interest-only at the start;
     the commercial tranche is longer. Their fixed periods CANNOT be assumed to
     coincide, so the refinancing exposure is the SUM at a date, and a model
     holding one loan per property cannot express it. */
  const promo: LoanTerms = {
    principal: 100_000, annualRate: 2.1, termMonths: 240,
    firstPaymentOn: "2026-01-31", method: "annuity", interestOnlyMonths: 24,
  };
  const bank: LoanTerms = {
    principal: 330_000, annualRate: 3.9, termMonths: 360,
    firstPaymentOn: "2026-01-31", method: "annuity",
  };
  const promoFixedEnds = "2036-01-31";     // 10 years
  const bankFixedEnds = "2041-01-31";      // 15 years — deliberately different

  const exposure = balanceAt(promo, promoFixedEnds) + balanceAt(bank, promoFixedEnds);
  assert.ok(exposure > 0);
  assert.ok(
    balanceAt(promo, promoFixedEnds) > balanceAt(promo, bankFixedEnds),
    "the promotional tranche keeps amortising after its own fixed period ends",
  );
  // The interest-only head start leaves more outstanding than a plain annuity.
  const plain = { ...promo, interestOnlyMonths: 0 };
  assert.ok(balanceAt(promo, promoFixedEnds) > balanceAt(plain, promoFixedEnds));
});

/* ---------------------------------------------------------------------------
   DAYS (#42). One interest-only 100,000 at 1.87%, so a year's interest is 1,870
   and every figure below is 1,870 × days / basis, worked by hand.
--------------------------------------------------------------------------- */

const tranche: LoanTerms = {
  principal: 100_000, annualRate: 1.87, termMonths: 24, interestOnlyMonths: 12,
  firstPaymentOn: "2026-04-30", method: "annuity",
  disbursements: [{ date: "2026-04-04", amount: 100_000 }],
};
const interestOf = (terms: LoanTerms, n: number) => schedule(terms).slice(0, n).map((r) => r.interest);

test("the month a disbursement lands is charged for the days it was outstanding", () => {
  // 4 April to 30 April is 26 of 30 days: 1,870 × 26/360. Then 1,870 / 12.
  assert.deepEqual(interestOf(tranche, 3), [135.06, 155.83, 155.83]);

  // Paid out ON a due date, it has been outstanding for none of that period.
  const onTheDay = { ...tranche, disbursements: [{ date: "2026-04-30", amount: 100_000 }] };
  assert.deepEqual(interestOf(onTheDay, 2), [0, 155.83]);

  /* Paid out before the first period opened, it is charged for one period and no
     more: the schedule has no row for the months before its first payment. */
  const early = { ...tranche, disbursements: [{ date: "2026-01-10", amount: 100_000 }] };
  assert.deepEqual(interestOf(early, 2), [155.83, 155.83]);
});

test("an ASSUMED drawdown is charged a full first month, not none", () => {
  /* With nothing recorded the engine dates the drawdown on the first payment.
     That date is a stand-in, not a payout: counting days from it would make the
     first month of every ordinary mortgage free. */
  assert.deepEqual(interestOf({ ...tranche, disbursements: undefined }, 2), [155.83, 155.83]);
});

test("a 30/360 month is thirty days, February and the 31st included", () => {
  const monthEnd: LoanTerms = {
    ...tranche, firstPaymentOn: "2026-01-31",
    disbursements: [{ date: "2026-01-31", amount: 60_000 }, { date: "2026-02-18", amount: 40_000 }],
  };
  /* February: 60,000 for the whole month is 93.50; 40,000 from the 18th to a
     month end that counts as the 30th is 12 days, 748 × 12/360 = 24.93. */
  assert.deepEqual(interestOf(monthEnd, 3), [0, 118.43, 155.83]);
});

test("a loan can declare the convention its lender uses", () => {
  // Periods end 30 Apr (26 days drawn), 30 May (30 days), 30 Jun (31 days).
  assert.deepEqual(interestOf({ ...tranche, dayCount: "thirty-360" }, 3), [135.06, 155.83, 155.83]);
  assert.deepEqual(interestOf({ ...tranche, dayCount: "actual-360" }, 3), [135.06, 155.83, 161.03]);
  assert.deepEqual(interestOf({ ...tranche, dayCount: "actual-365" }, 3), [133.21, 153.7, 158.82]);
});

test("counting actual days does not leave a balloon in the last instalment", () => {
  /* Act/360 charges about 365 days a year against a 360-day basis. An annuity
     quoted at a twelfth of the nominal rate falls short every month, and the
     final instalment silently collects thirty years of the difference. */
  for (const dayCount of ["actual-360", "actual-365"] as const) {
    const rows = schedule({
      principal: 330_000, annualRate: 3.9, termMonths: 360,
      firstPaymentOn: "2026-01-31", method: "annuity", dayCount,
    });
    const last = rows.at(-1)!;
    assert.equal(last.closing, 0);
    assert.ok(Math.abs(last.payment / rows[0]!.payment - 1) < 0.1,
      `${dayCount}: last ${last.payment}, usual ${rows[0]!.payment}`);
  }
});

test("a draw's undrawn days cost commitment only after the free period, and only within the facility", () => {
  const facility: LoanTerms = {
    principal: 100_000, annualRate: 4, termMonths: 24, interestOnlyMonths: 12,
    firstPaymentOn: "2026-01-30", method: "annuity", commitmentRate: 3,
    disbursements: [{ date: "2025-12-30", amount: 40_000 }, { date: "2026-03-20", amount: 60_000 }],
  };
  const march = (over: Partial<LoanTerms>) => schedule({ ...facility, ...over })[2]!.commitmentFee;
  // Undrawn from 28 February (the 30th) to 20 March: 60,000 × 3% × 20/360.
  assert.equal(march({}), 100);
  assert.equal(march({ commitmentFreeUntil: "2026-03-20" }), 0, "every undrawn day was free");
  assert.equal(march({ commitmentFreeUntil: "2026-03-10" }), 50, "ten of the twenty were");
  // 80,000 drawn, then 40,000 on the 15th: only 20,000 of it was ever undrawn facility.
  assert.equal(march({
    disbursements: [{ date: "2025-12-30", amount: 80_000 }, { date: "2026-03-15", amount: 40_000 }],
  }), 25);
});

test("a short first period costs less interest and changes nothing after it", () => {
  /* The saving is interest not charged, not extra principal: handing it to the
     balance would close a 360-month loan in 359. */
  const terms: LoanTerms = {
    principal: 330_000, annualRate: 3.9, termMonths: 360, firstPaymentOn: "2026-01-31", method: "annuity",
  };
  const full = schedule(terms);
  const short = schedule({ ...terms, disbursements: [{ date: "2026-01-16", amount: 330_000 }] });
  assert.equal(short.length, 360);
  // 14 of 30 days of 1,072.50.
  assert.equal(short[0]!.interest, 500.5);
  assert.deepEqual(short.slice(1), full.slice(1));
});

test("a payout on the day the first period opens is charged the whole period", () => {
  /* The end-of-February rule read 28 February as the 30th here too, so a payout on
     the opening day itself lost two days, and one made a day EARLIER cost more. */
  const first = (drawnOn: string, firstPaymentOn: string) => schedule({
    principal: 120_000, annualRate: 3, termMonths: 24, interestOnlyMonths: 12,
    firstPaymentOn, method: "annuity", disbursements: [{ date: drawnOn, amount: 120_000 }],
  })[0]!.interest;
  // 120,000 × 3% × 30/360.
  assert.equal(first("2026-02-28", "2026-03-28"), 300);
  assert.equal(first("2028-02-29", "2028-03-29"), 300, "leap year");
  assert.equal(first("2026-02-28", "2026-03-31"), 300, "due at month end");
  // The day after it opens: 27 of 30.
  assert.equal(first("2026-03-01", "2026-03-28"), 270);
});

test("a period due on the last day of February ends on the 30th, whatever day the loan is due on", () => {
  // 120,000 × 3% / 360 is 10 a day, so each figure is its days times ten.
  const interest = (firstPaymentOn: string, ...drawnOn: string[]) => schedule({
    principal: 120_000 * drawnOn.length, annualRate: 3, termMonths: 24, interestOnlyMonths: 12,
    firstPaymentOn, method: "annuity", disbursements: drawnOn.map((date) => ({ date, amount: 120_000 })),
  }).map((r) => r.interest);
  assert.equal(interest("2026-02-28", "2026-02-27")[0], 30, "the 27th to the 30th");
  assert.equal(interest("2026-02-28", "2026-02-28")[0], 0, "paid out on the due date");
  assert.equal(interest("2026-01-29", "2026-02-27")[1], 30, "due on the 29th, in a month without one");
  assert.equal(interest("2028-02-29", "2028-02-28")[0], 20, "leap year");
  assert.equal(interest("2028-02-28", "2028-02-27")[0], 10, "the 28th is not the last day of a leap February");
  // The rule is February's and not the loan's: in March the same loan is due on the 28th.
  assert.equal(interest("2026-02-28", "2026-01-28", "2026-03-18")[1], 400, "300, and ten days of the second");
});

test("an indexed draw is charged for its days and no others", () => {
  const first = (drawnOn: string) => schedule({
    principal: 120_000, annualRate: 3, termMonths: 24, interestOnlyMonths: 12,
    firstPaymentOn: "2026-04-15", method: "annuity", indexFactor: () => 1.01,
    disbursements: [{ date: drawnOn, amount: 120_000 }],
  })[0]!.interest;
  assert.equal(first("2026-04-15"), 0, "paid out on the due date: no days, so no interest on its correction");
  // 121,200 × 3% × 15/360, and × 30/360.
  assert.equal(first("2026-03-30"), 151.5);
  assert.equal(first("2026-03-15"), 303);
});

test("money still undrawn pays commitment only for the days after the free period", () => {
  const may = (over: Partial<LoanTerms>) => schedule({
    principal: 120_000, annualRate: 3, termMonths: 24, interestOnlyMonths: 12,
    firstPaymentOn: "2026-04-30", method: "annuity", commitmentRate: 3, ...over,
  })[1]!.commitmentFee;
  // 120,000 × 3% × 30/360, then the ten days after the 20th.
  assert.equal(may({}), 300);
  assert.equal(may({ commitmentFreeUntil: "2026-05-20" }), 100);
  assert.equal(may({ commitmentFreeUntil: "2026-05-30" }), 0, "free to the due date");
  assert.equal(may({ commitmentFreeUntil: "2026-08-15" }), 0, "and beyond it");
  assert.equal(may({ commitmentFreeUntil: "2026-08-15", dayCount: "actual-365" }), 0);
  // Half drawn on the 25th: 60,000 for all ten chargeable days, 60,000 for five of them.
  assert.equal(may({
    commitmentFreeUntil: "2026-05-20", disbursements: [{ date: "2026-05-25", amount: 60_000 }],
  }), 75);
});
