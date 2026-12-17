import assert from "node:assert/strict";
import { test } from "node:test";
import { all, heroOf, mockNavigation, pageContract, privacyContract, reading, render, slotText, tiles } from "./render";

mockNavigation("/property/12");

const { PropertyDetail } = await import("@/views/PropertyDetail");
const { propertyFormOptions, costOptions } = await import("@/lib/property/options");
const { PROPERTY_VIEWS } = await import("@/lib/navigation");
import type { PropertyInBase } from "@/lib/property/present";
import type { HoldingReading, UnlinkedInstalment } from "@/lib/property/index";

/* ---------------------------------------------------------------------------
   One property, five readings, and four different reasons a total is short.

   THIS ROUTE WAS THE ONE THE PAGE CONTRACT EXEMPTED. It is reached by clicking,
   so it could not join the static list of paths the browser sweeps walked — the
   contract applied to eleven static routes and quietly skipped the page with most
   of the app's depth. The tests that did reach it walked `/property`, clicked the
   first row and skipped when there was none, which on CI is always.

   AND EVERY CAVEAT HERE NEEDS A STATE SOMEBODY'S DATA HAS TO BE IN. A loan in
   another currency, an unpaid cost past its date, an instalment in a third
   currency, an estimate on file that is not admissible as the value, a fixed rate
   ending inside a year: five, each of which must be NAMED beside the figure it is
   missing from, and none of which a click can arrange. They are one field each
   here.
--------------------------------------------------------------------------- */

const options = propertyFormOptions();

/**
 * One loan, written out in full rather than cast.
 *
 * THE COMPILER IS THE POINT. A cast through `unknown` compiles and then fails at
 * render on whichever field the view touches first, which reads as a bug in the
 * view — the Equity fixture found five missing fields that way. Spelled out, this
 * is also what says when a loan grows a field this page has to answer for.
 */
const loan = (over: Partial<PropertyInBase["loans"][number]> = {}): PropertyInBase["loans"][number] => ({
  id: 1, propertyId: 12, name: "KfW", lender: "KfW", currency: "EUR",
  facility: 300_000, drawn: 300_000, outstanding: 290_000,
  /* WHAT THE ENGINE ASSUMED, and the default is the ordinary case: no drawdown
     recorded, no commitment rate, so the facility counts as handed over on the
     first payment date. An undrawn facility carries null here instead. */
  assumedDrawnOn: "2024-11-01",
  annualRate: 3.4, method: "annuity", fixedUntil: "2033-05-01",
  termMonths: 300, firstPaymentOn: "2024-11-01", interestOnlyMonths: 0,
  monthlyFees: null, commitmentRate: null, commitmentFreeUntil: null,
  overpayAllowancePct: 5, reference: null, note: null, events: [],
  ...over,
});

const property = (over: Partial<PropertyInBase> = {}): PropertyInBase => ({
  id: 12, name: "Beethovenstraße 12", address: null,
  countryCode: "DE", region: "BE", use: "residential", status: "held",
  currency: "EUR", areaSqm: 78,
  contractDate: "2023-04-11", completionDate: "2024-09-30",
  handoverDate: "2024-10-15", soldDate: null, soldPrice: null, note: null,
  landSharePct: null, landShareSource: null, ownershipShare: 1,

  atCost: 452_000, purchasePrice: 420_000,
  acquisitionCosts: 32_000, financingCosts: 4_100, runningCosts: 1_800,
  committedCosts: 0, committedExcluded: [], overdueCosts: [], costs: [],
  claimedTransactions: 6,

  value: 452_000, valueBasis: "cost", valuations: [],
  loans: [], debt: 0, debtExcluded: [], equityAtCost: 452_000,
  instalments: [], paymentScheduleUnknown: false, instalmentsOutstanding: 0, instalmentsExcluded: [],

  baseValue: 452_000, baseAtCost: 452_000, baseDebt: 0,
  ...over,
});

const ARGUED_DASHES = ["Instalments outstanding"];

/* WHICH READING THE NEXT `draw` IS OF. Each reading is its own route beneath the
   record now (`/property/12/costs`, ADR-0030) and the page hands its view the key,
   so a reading is a parameter of the fixture rather than of a query string. */
let current = "purchase";
const at = (key: string) => { current = key; };

const draw = (opts: {
  property?: PropertyInBase;
  holding?: HoldingReading;
  unlinked?: UnlinkedInstalment[];
} = {}) => {
  const p = opts.property ?? property();
  return render(
    <PropertyDetail
      property={p}
      reading={current}
      options={options}
      currencies={[]}
      costOptions={costOptions(p.countryCode, p.region, p.purchasePrice)}
      proposals={[]}
      dismissedProposals={[]}
      seriesProposals={[]}
      aiConnected={false}
      holding={opts.holding ?? {}}
      unlinked={opts.unlinked ?? []}
    />,
  );
};

test("THE PAGE CONTRACT, ON THE ROUTE IT USED TO EXEMPT — every reading of it", () => {
  for (const v of PROPERTY_VIEWS) {
    at(v.key);
    pageContract(draw(), `/property/12/${v.key}`, { dashes: ARGUED_DASHES });
  }
  at("purchase");
});

test("and each reading says what it is for", () => {
  for (const v of PROPERTY_VIEWS) {
    at(v.key);
    assert.match(reading(draw()), new RegExp(v.blurb.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `${v.key} dropped its blurb`);
  }
  at("purchase");
});

test("THE HERO IS WHAT IT IS WORTH, AND SAYS WHICH CLAIM THAT IS", () => {
  /* "What these cost" and "what they might fetch" are different claims, and a
     screen that presents them identically is lying by omission. */
  at("purchase");
  const atCost = reading(draw());

  assert.match(atCost, /Beethovenstraße 12/);
  assert.match(atCost, /€452,000/);
  assert.match(atCost, /at cost/);
});

test("THE FOUR TILES, AND THE NOTE ON EACH SAYS WHAT THE FIGURE LEAVES OUT", () => {
  /* No fifth tile: five draw as three-then-two and read as two grids that failed
     to line up. And a reader looking at a number that seems too low needs to see
     why here rather than by counting the list below. */
  const labels = tiles(draw()).map((t) => t.label);

  assert.deepEqual(labels, ["At cost", "Outstanding", "Equity at cost", "Instalments outstanding"]);
  assert.match(reading(draw()), /price plus €32,000 paid/);
});

test("an unpaid cost is named on the tile as excluded, in the words that do not overclaim", () => {
  /* "unpaid", not "invoiced": `committedCosts` also carries a dateless legacy
     row, and calling one of those invoiced asserts something no column says. */
  const read = reading(draw({ property: property({ committedCosts: 5_400 }) }));

  assert.match(read, /€5,400 unpaid, so not counted/);
  assert.doesNotMatch(read, /dateless legacy row|\/\*/);
});

test("a building with no payment plan shows the same contract price basis in the hero and tile", () => {
  const html = draw({ property: property({
    status: "building", paymentScheduleUnknown: true, acquisitionCosts: 0, atCost: 420_000, value: 420_000,
  }) });
  const costTile = all(html, "stat").find((t) => slotText(t, "stat-label") === "At cost");
  assert.equal(heroOf(html)?.value, "€420,000");
  assert.equal(tiles(html).find((t) => t.label === "At cost")?.value, "€420,000");
  assert.match(slotText(html, "hero-meta") ?? "", /full contract price; payment schedule unknown/);
  assert.match(reading(costTile ?? ""), /full contract price; payment schedule unknown/);
  assert.doesNotMatch(reading(html), /nothing paid yet/);
});

test("OUTSTANDING COUNTS ONLY WHAT ITS OWN FIGURE COVERS", () => {
  /* It said "3 loans" beside a total that included two of them, because the
     third is in another currency and excluded — a note that contradicts the
     number it sits under is worse than no note. */
  const read = reading(draw({
    property: property({
      currency: "EUR",
      loans: [
        loan(),
        loan({
          id: 2, name: "Swiss tranche", lender: "UBS", currency: "CHF",
          facility: 100_000, drawn: 100_000, outstanding: 96_000,
        }),
      ],
      debt: 290_000,
      debtExcluded: [{ id: 2, name: "Swiss tranche", currency: "CHF", outstanding: 96_000 }],
    }),
  }));

  assert.match(read, /€290,000/);
  assert.match(read, /1 loan, 1 excluded/);
  assert.match(read, /Swiss tranche owes CHF\s*96,000/);
  assert.match(read, /excluded from the figures above rather\s*than added at par/);
  assert.doesNotMatch(read, /2 loans/);
});

test("A FACILITY NOBODY HAS DRAWN IS NOT A MISSING FIGURE, and both surfaces say which", () => {
  /* `Outstanding` prints a dash rather than €0 by argument, so a facility that
     has been signed and not yet called renders exactly like a figure that failed
     to arrive — and the reader has to be able to tell a gap in the finances from
     a gap in the data. The engine used to invent the drawdown instead and report
     the whole principal as debt, which is the error this state replaced. */
  const undrawn = property({
    loans: [loan({
      drawn: 0, outstanding: 0, commitmentRate: 3, fixedUntil: null, assumedDrawnOn: null,
    })],
    debt: 0,
  });

  assert.match(reading(draw({ property: undrawn })), /1 loan, none of it drawn yet/);

  // And on the loan itself, where the balance of zero is otherwise mute.
  at("loans");
  const loans = reading(draw({ property: undrawn }));
  const drawnLoans = reading(draw({ property: property({ loans: [loan()], debt: 290_000 }) }));
  at("purchase");
  assert.match(loans, /not yet drawn/);
  // And the mark is a claim about this loan, not decoration on every one.
  assert.doesNotMatch(drawnLoans, /not yet drawn/);
  assert.doesNotMatch(drawnLoans, /none of it drawn yet/);
});

test("A PROPERTY WITH NO RATE IS EXCLUDED FROM NET WORTH AND SAYS SO ON ITS OWN PAGE", () => {
  const read = reading(draw({
    property: property({ currency: "BRL", baseValue: null, baseAtCost: null, baseDebt: null }),
  }));

  assert.match(read, /No exchange rate is available for BRL/);
  assert.match(read, /excluded from\s*net worth rather than counted at par/);
  assert.match(read, /It is named on the total it is missing from/);
});

test("AN OVERDUE COST IS LOUDER THAN A BILL THAT IS NOT YET DUE, and its title carries the count", () => {
  /* The forecast refuses anything not strictly ahead, so an overdue cost would
     otherwise vanish from every figure in the app.

     THE TITLE IS THE WHOLE CLAIM, because a titled `Callout` starts collapsed and
     its body is not in the server markup — which is how the plural branch came to
     be written for the noun and not for the pronoun: "2 unpaid costs past ITS due
     date". Nothing could see the sentence, because nothing could reach a property
     with two overdue costs. */
  const two = reading(draw({
    property: property({
      overdueCosts: [
        { id: 1, kind: "notary", dueOn: "2026-07-01", amount: 1_200, currency: "EUR", daysOverdue: 59 },
        { id: 2, kind: "repair", dueOn: "2026-08-29", amount: 300, currency: "EUR", daysOverdue: 0 },
      ],
    }),
  }));
  const one = reading(draw({
    property: property({
      overdueCosts: [
        { id: 1, kind: "notary", dueOn: "2026-07-01", amount: 1_200, currency: "EUR", daysOverdue: 59 },
      ],
    }),
  }));

  assert.match(two, /2 unpaid costs past their due date/);
  assert.match(one, /1 unpaid cost past its due date/);
});

test("AN ESTIMATE THAT CANNOT BE AN ASSET VALUE SAYS SO, and the property stays at cost", () => {
  /* An estimate is not evidence. The notice names the method and the figure so a
     reader can see which estimate is being declined. */
  const read = reading(draw({
    property: property({
      valueBasis: "cost",
      valuations: [{
        id: 3, value: 610_000, low: null, high: null, currency: "EUR", asOf: "2026-05-02",
        method: "model", methodLabel: "Model estimate", admissible: false,
        source: "example.de/listing", url: null, confidence: null, basis: null,
        usedForNetWorth: false,
      }],
    }),
  }));

  assert.match(read, /An estimate on file is not being used as the value/);
});

test("A FIXED RATE ENDING INSIDE A YEAR NAMES THE BALANCE THAT HAS TO BE REFINANCED", () => {
  /* Not the end of the term — the balance at the end of the FIXED period is the
     figure to plan against, and it is knowable now. Earlier than twelve months
     out it is not yet a decision and would sit on the page for years. */
  const soon = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  const read = reading(draw({
    property: property({
      loans: [loan({ fixedUntil: soon, balanceAtFixedEnd: 281_400 })],
      debt: 290_000,
    }),
  }));

  assert.match(read, /KfW is fixed only until/);
  assert.match(read, /€281,400 still to refinance at that date/);
  assert.match(read, /That is the figure to plan against, not the end of the term/);
});

test("A HOLDING PERIOD IS SHOWN WHERE A RULE EXISTS", () => {
  /* Only Germany declares one today. Where one is declared the app states the
     date and nothing more: no tax figure, and no advice. */
  at("purchase");
  const read = reading(draw({
    holding: {
      milestone: {
        label: "Ten years from the contract date", localName: "Spekulationsfrist",
        on: "2033-04-11", daysAway: 2_417, reached: false,
        note: "A sale after this date is free of German speculation tax on the gain.",
      },
    },
  }));
  at("purchase");

  assert.match(read, /Spekulationsfrist/);
  assert.match(read, /Ten years from the contract date/);
  assert.match(read, /This app states the date; it computes no tax figure/);
  assert.match(read, /none of this is advice/);
});

test("AND WHERE THE RESIDENCE DECLARES NONE THE REASON IS SAID, not another country's rule", () => {
  at("purchase");
  const read = reading(draw({
    property: property({ countryCode: "DE" }),
    holding: { withheld: "Portugal has no holding period in Khipu's rules for it" },
  }));
  at("purchase");

  assert.match(read, /No date: Portugal has no holding period/);
  assert.doesNotMatch(read, /Spekulationsfrist/);
});

test("A PROPERTY ABROAD SHOWS THE TREATY NOTICE BESIDE THE DATE", () => {
  at("purchase");
  const read = reading(draw({
    holding: { withheld: "needs the contract date", treatyNotice: "This property is in Portugal and your tax residence is Germany. Khipu does not model tax treaties." },
    property: property({ countryCode: "PT" }),
  }));
  at("purchase");

  assert.match(read, /does not model tax treaties/);
});

test("AND NOTHING AT ALL IS DRAWN WHEN THERE IS NEITHER A DATE NOR A REASON", () => {
  at("purchase");
  assert.doesNotMatch(reading(draw()), /Holding period/);
});

test("A PAID INSTALMENT WITH NO PAYMENT LINKED IS SURFACED, and offers its candidate", () => {
  /* The link is what claims the charge, so an unlinked one leaves the money
     counted twice — as the plan and as the month's spending. This one opens by
     default, because there is something to press. */
  at("instalments");
  const read = reading(draw({
    unlinked: [{
      id: 7, kind: "instalment", dueOn: "2026-03-01", paidOn: "2026-03-03",
      paidAmount: 42_000, currency: "EUR",
      match: {
        id: 991, date: "2026-03-03", amount: -42_000, currency: "EUR",
        amountApart: 0, daysApart: 0, ambiguous: false, alternatives: [],
      },
    }],
  }));
  at("purchase");

  assert.match(read, /1 paid instalment has no payment linked — 1 can be matched now/);
  assert.match(read, /the same money appears twice/);
  assert.match(read, /instalment due 2026-03-01/);
  assert.match(read, /recorded €42,000\.00/);
  assert.match(read, /€42,000\.00 on 2026-03-03/);
  assert.match(read, /Link this payment/);
});

test("and one nothing could have paid is counted rather than given a row of its own", () => {
  /* Some of these predate the bank history, and a row each would be the "twelve
     amber badges is not advice" failure. The count carries them; only the
     actionable offers get a row — so this one stays shut, and its title says
     which kind it is. */
  at("instalments");
  const read = reading(draw({
    unlinked: [{
      id: 8, kind: "instalment", dueOn: "2026-03-01", paidOn: "2026-03-03",
      paidAmount: 42_000, currency: "EUR", match: null,
    }],
  }));
  at("purchase");

  assert.match(read, /1 paid instalment has no payment linked — 1 with no payment in the statements/);
  assert.doesNotMatch(read, /Link this payment/);
});

test("AN INSTALMENT IN ANOTHER CURRENCY IS EXCLUDED FROM THE TOTAL AND NAMED", () => {
  at("instalments");
  const read = reading(draw({
    property: property({
      instalmentsExcluded: [{ id: 4, dueOn: "2026-12-01", currency: "CHF", baseAmount: 60_000 }],
    }),
  }));
  at("purchase");

  assert.match(read, /The instalment due/);
  assert.match(read, /excluded from the total above rather\s*than added at par/);
});

test("THE PLAN'S LARGEST FIGURE AHEAD SAYS WHEN IT IS DUE, and whether it is a contract figure", () => {
  /* The balloon is usually index-linked, and quoting it bare beside a labelled
     row implied a precision the contract never had. */
  const read = reading(draw({
    property: property({
      instalments: [{
        id: 4, kind: "instalment", dueOn: "2027-03-01", baseAmount: 84_000, currency: "EUR",
        indexCode: "BAUPREISINDEX", indexed: true, paidOn: null, paidAmount: null,
        state: "due", transactionId: null, note: null,
      }],
      instalmentsOutstanding: 84_000,
      largestInstalmentAhead: { dueOn: "2027-03-01", amount: 84_000 },
    }),
  }));

  assert.match(read, /largest €84,000 due 2027-03-01/);
  assert.match(read, /\(contract figure\)/);
});

test("and a property with no plan says so rather than showing a zero balance", () => {
  const byLabel = new Map(tiles(draw()).map((t) => [t.label, t]));

  assert.equal(byLabel.get("Instalments outstanding")?.value, "—");
  assert.match(reading(draw()), /no plan recorded/);
});

/* PRIVACY MODE (khipu-private#369): every reading, each its own test, so a failure names
   the reading. */
for (const v of PROPERTY_VIEWS) {
  test(`PRIVACY: every amount on the ${v.key} reading is behind <Money>`, (t) =>
    privacyContract(t, `/property/12/${v.key}`, () => {
      at(v.key);
      try { return draw(); } finally { at("purchase"); }
    }));
}
