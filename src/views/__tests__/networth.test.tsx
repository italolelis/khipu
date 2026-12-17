import assert from "node:assert/strict";
import { test } from "node:test";
import { heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/networth");

const { NetWorth } = await import("@/views/NetWorth");
const { financeSchema } = await import("@/lib/schema");
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Net worth, and the one figure it must never contain.

   THE BROWSER TEST FOR THIS SKIPPED ITSELF ON CI AND WAS DATA-DEPENDENT
   LOCALLY: "employer equity is named on Net worth, and is in none of its
   figures" opened the route, read the Scenario total off `/equity`, and skipped
   when it was under a thousand — so the strongest claim in the app about what a
   total is allowed to include ran only when somebody's own grants happened to be
   priced. Here the grant, its price and its absence from the total are all
   chosen, so both the named case and the withheld one are asserted every run.

   THE FIXTURE IS PARSED, NOT CAST. `financeSchema.parse` fills every default the
   read model would fill, so the shape under test is the shape the app loads —
   and a field added to the schema shows up here as a parse error rather than as
   `undefined` reaching a `money()` call. `as unknown as FinanceData` would have
   compiled and then rendered "€NaN".
--------------------------------------------------------------------------- */

const data = (over: Record<string, unknown> = {}): FinanceData => financeSchema.parse({
  meta: { currency: "EUR", preferences: { emergencyMonths: 6 } },
  periods: [{
    id: "2026-07", label: "July 2026", netIncome: 6_000,
    lines: [
      { category: "Rent", amount: 1_800, bucket: "fixed" },
      { category: "Groceries", amount: 600, bucket: "variable" },
    ],
  }],
  accounts: [
    { id: "a1", name: "Main", institution: "N26", kind: "checking", balance: 24_000, baseBalance: 24_000, interestRate: 0.01 },
    { id: "a2", name: "Depot", institution: "Trade Republic", kind: "brokerage", balance: 5_000, baseBalance: 5_000 },
  ],
  holdings: [{ name: "Vanguard FTSE All-World", value: 80_000, marketValue: 92_000, shares: 900 }],
  ...over,
});

/** No employer equity at all — the common case, and it must render nothing. */
const noEquity = { scenario: null, withheld: null, grants: 0, realised: null, owed: null };

const draw = (
  d: FinanceData = data(),
  equity: Parameters<typeof NetWorth>[0]["equity"] = noEquity,
) => render(<NetWorth data={d} equity={equity} />);

test("THE TOTAL IS AT MARKET VALUE, AND NAMES THE POSITIONS HELD AT COST AND THE PRICES THAT ARE OLD", () => {
  /* A mixed basis is only defensible beside the figure: the reader is told which
     positions are at what they cost and which prices are not today's. */
  const read = reading(draw(data({
    holdings: [
      { name: "Priced Fund", value: 80_000, marketValue: 92_000, marketValueAsOf: "2020-01-02", marketValueSource: "provider" },
      { name: "Unpriced Fund", value: 3_000 },
    ],
  })));

  assert.match(read, /Held at cost, because no market price is stored: Unpriced Fund/);
  assert.match(read, /Priced more than 5 days ago: Priced Fund \(2020-01-02\)/);
  assert.match(read, /investments priced as of 2020-01-02/);
  // 24,000 + 5,000 broker cash + 92,000 market + 3,000 cost, not the 112,000 the cost basis gave.
  assert.match(read, /€124,000 of assets/);
});

test("THE PAGE CONTRACT: with accounts and with none", () => {
  pageContract(draw(), "/networth");
  pageContract(draw(data({ accounts: [], holdings: [] })), "/networth, nothing recorded");
});

test("EMPLOYER EQUITY IS NAMED, AND IS IN NONE OF THE FIGURES", () => {
  /* The claim the whole Equity section rests on, asserted where a reader could
     be misled by it. `netWorth(data)` cannot reach the equity prop — that is
     what makes this a fact about the code — and this is the check that the
     screen does not undo it by summing the two on the page. */
  const html = draw(data(), {
    scenario: 120_000, withheld: null, grants: 3, realised: 18_000, owed: 4_000,
  });
  const read = reading(html);
  const hero = heroOf(html);
  assert.ok(hero);

  assert.match(read, /Employer equity/);
  assert.match(read, /not counted above/);
  assert.match(read, /€120,000/, "the Scenario total is stated");
  assert.match(read, /3 grants on file/);
  /* Assets are 24,000 cash + 5,000 broker cash + 92,000 held = 121,000. The
     figure to fear is 241,000: the one where the conditional total was added in. */
  assert.doesNotMatch(hero.value, /241,000/);
  assert.doesNotMatch(read, /€241,000/);
});

test("and the reason it is left out is not optional", () => {
  /* "Not counted" without "a price nobody can verify, and staying employed"
     reads as an oversight somebody will one day helpfully fix. */
  const read = reading(draw(data(), {
    scenario: 120_000, withheld: null, grants: 1, realised: null, owed: null,
  }));

  assert.match(read, /rests on a share price you supplied for a company with no market/);
  assert.match(read, /conditional on staying employed/);
  assert.match(read, /1 grant on file/, "one grant is not '1 grants'");
});

test("WHAT EQUITY HAS ACTUALLY PAID IS SAID TO BE IN THE TOTAL, and what is owed is not", () => {
  /* Three different states of the same money, and the page has to keep them
     apart: realised is cash and IS counted, owed is agreed and is not, the
     Scenario value is conditional and is not. */
  const read = reading(draw(data(), {
    scenario: 120_000, withheld: null, grants: 2, realised: 18_000, owed: 4_000,
  }));

  assert.match(read, /€18,000 — IS in\s*the total already, as cash/);
  assert.match(read, /€4,000 is agreed and not yet paid, so it is not\s*in either figure/);
});

test("an unpriced grant says why rather than printing a zero beside 'not counted above'", () => {
  const read = reading(draw(data(), {
    scenario: null, withheld: "no share price on file for Acme", grants: 2, realised: null, owed: null,
  }));

  assert.match(read, /no share price on file for Acme/);
  assert.doesNotMatch(read, /not counted above\s*€\s*0/);
});

test("A TOTAL THAT LEFT AN ACCOUNT OUT NAMES IT, with the figure it holds", () => {
  /* Counting an unconvertible balance at par overstates net worth; excluding it
     silently understates it just as badly. The only defensible version names
     what is missing. */
  const read = reading(draw(data({
    accounts: [
      { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
      { id: "a3", name: "Nubank", kind: "savings", currency: "BRL", balance: 30_000, baseBalance: null },
    ],
  })));

  assert.match(read, /One account is not in these totals/);
  assert.match(read, /no exchange rate is available for BRL/);
  assert.match(read, /Nubank \(R\$30,000\)/);
});

test("A TOTAL THAT COULD NOT VALUE AN ACCOUNT NAMES IT AND WHY, and never shows it as an empty balance", () => {
  /* A bank may send no booked balance. The account then has no figure, which is
     not the same as a figure of nothing: the total is of what is known, and the
     page says which account it is missing and what the bank sent instead. */
  const read = reading(draw(data({
    accounts: [
      { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
      { id: "a4", name: "Joint", kind: "checking", balance: 0, baseBalance: 0,
        balanceWithheld: "The bank sent no balance for this account." },
    ],
  })));

  assert.match(read, /One account is not in these totals, because no balance is known for it/);
  assert.match(read, /Joint: The bank sent no balance for this account\./);
  // Not as an empty balance in the notice, and not in the account list below it either.
  assert.doesNotMatch(read, /Joint \(€\s*0\)/);
  assert.match(read, /Joint\n—\n—\n—/, "its row in the list has a dash for rate and for balance");
  // The total is of what is known: the same as without the account at all.
  const without = draw(data({ accounts: [{ id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 }] }));
  assert.equal(heroOf(draw(data({ accounts: [
    { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
    { id: "a4", name: "Joint", kind: "checking", balance: 0, baseBalance: 0, balanceWithheld: "x" },
  ] })))?.value, heroOf(without)?.value);
});

test("THE EMERGENCY FUND SAYS WHICH LIQUID ACCOUNTS IT DID NOT COUNT, AND EVERY WITHHELD BALANCE SHOWS ITS REASON IN THE LIST", () => {
  /* The runway excludes an account with no balance; saying nothing made 3.0 months look complete. And the
     notice names three, so the list below is where every one of them is named, with its reason on the row and
     not only in a tooltip. */
  const unvalued = (i: number) => ({
    id: `u${i}`, name: `Pot ${i}`, kind: "savings", balance: 0, baseBalance: 0, balanceWithheld: `Reason ${i} from the bank.`,
  });
  const read = reading(draw(data({
    accounts: [
      { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
      unvalued(1), unvalued(2), unvalued(3), unvalued(4),
    ],
  })));

  assert.match(read, /4 liquid accounts are not counted in the runway/, "the emergency fund says it");
  assert.match(read, /Pot 4\n—\n—\n—\nReason 4 from the bank\./, "the fourth is named, with its reason on its row, where the list is");
  for (let i = 1; i <= 4; i++) assert.match(read, new RegExp(`Reason ${i} from the bank\\.`));
  assert.match(read, /And 1 more\./);
});

test("A BROKERAGE WITH POSITIONS SHOWS THEIR VALUE IN THE BALANCE COLUMN, AND IS NOT NAMED AS LEFT OUT", () => {
  /* The audit found the accounts table totalling a brokerage group at zero and saying "no balance is
     recorded" while the same positions were counted in the total as Investments, and the notice above the
     hero listed the account as "not in these totals". The positions ARE in the totals, so all three
     surfaces have to say so. The cash balance is withheld here (an export with no balance column), which
     is what made the group read as nothing. */
  const read = reading(draw(data({
    accounts: [
      { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
      { id: "a2", name: "Depot", institution: "Trade Republic", kind: "brokerage", balance: 0, baseBalance: 0,
        balanceWithheld: "The export carries no balance." },
    ],
    holdings: [
      { name: "Priced Fund", value: 80_000, marketValue: 92_000, marketValueAsOf: "2099-01-02", marketValueSource: "provider", accountId: "a2" },
      { name: "Unpriced Fund", value: 3_000, accountId: "a2" },
    ],
  })));

  // The group's balance is what net worth counts for it: 92,000 at market + 3,000 at cost.
  assert.match(read, /Brokerage\n\n?€\s*95,000/, "the group row carries the positions' value");
  assert.match(read, /\+\s*€95,000 in 2 positions/, "the row says what the figure is made of");
  assert.match(read, /1 at cost/, "and which basis the mixed figure is on");
  assert.doesNotMatch(read, /Brokerage\n[^\n]*€\s*0\b/, "never a zero beside the group");
  // The positions are in the totals, so the account is not "left out of" them.
  assert.doesNotMatch(read, /not in these totals/);
  assert.doesNotMatch(read, /no balance is known/);
});

test("A GROUP WHOSE ONLY ACCOUNT HAS NO KNOWN BALANCE AND NO POSITIONS GIVES THE REASON, NOT ZERO", () => {
  /* A sum of nothing is not zero owed. Without positions there is nothing to total, so the group row
     withholds, with the same words the account row carries. */
  const read = reading(draw(data({
    accounts: [
      { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
      { id: "a2", name: "Depot", kind: "brokerage", balance: 0, baseBalance: 0,
        balanceWithheld: "The export carries no balance." },
    ],
    holdings: [],
  })));

  assert.match(read, /Brokerage\n[^\n]*—[^\n]*\n[^\n]*The export carries no balance\./, "the group row withholds, with its reason");
  assert.doesNotMatch(read, /Brokerage\n[^\n]*€\s*0\b/);
  assert.match(read, /One account is not in these totals, because no balance is known for it/, "and it is still named, because nothing of it is in the total");
});

test("NO UNVALUED ACCOUNT, NO NOTICE", () => {
  assert.doesNotMatch(reading(draw()), /not counted in the runway/);
  assert.doesNotMatch(reading(draw()), /no balance is known/);
});

test("THE COST-FALLBACK NOTICE SHOWS WHEN IT IS THE ONLY WARNING", () => {
  const read = reading(draw(data({ holdings: [{ name: "Unpriced Fund", value: 3_000 }] })));
  assert.match(read, /Held at cost, because no market price is stored: Unpriced Fund/);
  assert.doesNotMatch(read, /Priced more than/);
});

test("THE STALE-PRICE NOTICE SHOWS WHEN IT IS THE ONLY WARNING", () => {
  const read = reading(draw(data({ holdings: [
    { name: "Priced Fund", value: 80_000, marketValue: 92_000, marketValueAsOf: "2020-01-02", marketValueSource: "provider" },
  ] })));
  assert.match(read, /Priced more than 5 days ago: Priced Fund \(2020-01-02\)/);
  assert.doesNotMatch(read, /Held at cost/);
});

test("net worth qualifies off-plan property counted at contract price without changing the amount", () => {
  const property = {
    id: 1, name: "Off-plan flat", countryCode: null, use: "residential", status: "building",
    currency: "EUR", atCost: 70_000, value: 70_000, valueBasis: "cost", debt: 0,
    baseValue: 70_000, paymentScheduleUnknown: true,
  };
  const html = draw(data({ accounts: [], holdings: [], properties: [
    property,
    { ...property, id: 2, name: "Flat with plan", paymentScheduleUnknown: false },
    { ...property, id: 3, name: "Appraised flat", valueBasis: "valuation" },
  ] }));
  assert.equal(heroOf(html)?.value, "€210,000");
  assert.match(reading(html), /Off-plan flat: full contract price counted; payment schedule unknown/);
  assert.doesNotMatch(reading(html), /(?:Flat with plan|Appraised flat): full contract price counted/);
});

test("the idle-cash section uses the configured threshold that qualified the balance", () => {
  const read = reading(draw(data({
    meta: { currency: "EUR", preferences: { idleCashRate: 1.75 } },
    accounts: [{
      id: "a1", name: "Cash", kind: "checking", balance: 800, baseBalance: 800, balanceSource: "reported", interestRate: 1.5,
    }],
  })));
  assert.match(read, /Idle cash\s+Liquid accounts yielding under 1\.75%/);
  assert.match(read, /€800 is earning/);
});

test("the stat row is four tiles, and gross assets is the one that went", () => {
  /* Five drew as three-then-two, and the hero's own note already says
     "€X of assets, less €Y owed" — the fifth tile repeated a number from four
     lines above it. */
  const labels = tiles(draw()).map((t) => t.label);

  assert.deepEqual(labels, ["Liabilities", "Leverage", "Liquid cash", "Emergency runway"]);
});

test("WITH NOTHING RECORDED IT COUNTS ACCOUNTS, NOT MONEY", () => {
  /* A net worth of €0 is not shown in the meantime, because a zero total reads
     as a measurement rather than as the absence of one. */
  const html = draw(data({ accounts: [], holdings: [] }));
  const read = reading(html);

  assert.match(read, /0\s*accounts recorded yet/);
  assert.match(read, /counts accounts, not money/);
  /* ON THE HERO, NOT ON THE PAGE. The prose says the words "a net worth of €0"
     in the course of explaining why it is not shown, so a sweep for "€0" over
     the whole reading fails on the sentence that makes the promise. The figure
     is where the promise has to hold. */
  assert.equal(heroOf(html)?.value, "0");
  /* And it names something to do rather than the tables it wants filled — the
     copy used to say "add `accounts`, `holdings`, `properties`".

     THE ACT, NOT THE SENTENCE. This pinned "Connect a bank or broker" and so
     failed when the empty state started pointing at Import as well — a test that
     pins a sentence makes rewording a failure, and rewording was the point. What
     has to hold is that the reader is sent somewhere they can act. */
  assert.match(html, /href="\/sources\/import"/);
  assert.doesNotMatch(read, /`accounts`/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/networth", () => draw()));

test("PRIVACY: the equity footnote and the account left out of the totals blur their amounts too", (t) => {
  /* The states the populated fixture does not reach: the Scenario, paid and owed
     figures in the equity footnote, and a balance in another currency quoted in a
     sentence as "Nubank (R$30,000)". */
  privacyContract(t, "/networth", () => draw(
    data({
      accounts: [
        { id: "a1", name: "Main", kind: "checking", balance: 24_000, baseBalance: 24_000 },
        { id: "a3", name: "Nubank", kind: "savings", currency: "BRL", balance: 30_000, baseBalance: null },
      ],
    }),
    { scenario: 120_000, withheld: null, grants: 3, realised: 18_000, owed: 4_000 },
  ));
});
