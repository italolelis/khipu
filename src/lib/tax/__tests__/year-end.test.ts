import assert from "node:assert/strict";
import { test } from "node:test";
import { GERMAN_YEAR_END } from "../germany/year-end";
import { runYearEnd } from "../year-end";
import type { InvestmentFacts, TaxAccountFacts, TaxPaymentFacts, TaxSecurityFacts, YearEndCryptoLot, YearEndFacts } from "../types";
import type { TaxDisposal as LedgerDisposal } from "../ledger";

/* ---------------------------------------------------------------------------
   GERMANY'S YEAR-END RULES AS PURE FUNCTIONS (#50): facts in, dated findings
   out, with the clock handed in so every test can stand either side of a date.
   Invented banks and amounts throughout.

   WHAT IS ASSERTED is what a reader would see: a finding is there before its date
   and gone after it, it names only what the ledger established, and anything the
   ledger could not put in figures silences it rather than being estimated.
--------------------------------------------------------------------------- */

type Bank = { id: string; name: string; domestic: boolean; share?: number };

const account = (b: Bank): TaxAccountFacts => ({
  id: b.id, name: b.name, source: "x", sourceName: "X",
  taxAtSource: { payments: "gross", deductsFor: b.domestic ? [{ country: "DE" }] : [], breakdown: "itemised" },
  share: { share: b.share ?? 1, basis: "WHOLE", authority: null },
});

const sale = (accountId: string, date: string, proceeds: number, cost: number): LedgerDisposal => ({
  accountId, securityId: "S1", date, quantity: 1, proceeds, cost, consumed: [],
});

const paid = (accountId: string, date: string, amount: number | null): TaxPaymentFacts => ({
  accountId, date, kind: "dividend", securityId: "S1", description: "Dividend", amount, taxes: [],
});

function facts(over: {
  asOf: string; banks?: Bank[]; disposals?: LedgerDisposal[]; payments?: TaxPaymentFacts[];
  lots?: YearEndCryptoLot[]; cryptoYears?: number | null; allowance?: boolean;
  /** Securities the reader holds or held, and the ids of those still held at the end of each year. */
  securities?: TaxSecurityFacts[]; held?: Record<number, string[]>;
}): YearEndFacts {
  const heldAtYearEnd = new Map(Object.entries(over.held ?? {}).map(([y, ids]) => [Number(y), ids.map((id, i) => ({
    lotId: `${id}-${i}`, accountId: "a", securityId: id, acquired: `${Number(y)}-01-02`, quantity: 1, unitCost: 10,
  }))]));
  const inv = {
    accounts: new Map((over.banks ?? []).map((b) => [b.id, account(b)])),
    securities: new Map((over.securities ?? []).map((x) => [x.id, x])), payments: over.payments ?? [], strayTaxes: [],
    ledger: { disposals: over.disposals ?? [], heldAtYearEnd, heldOn: () => 0, moves: [], unpairedArrivals: [] },
    cryptoLedger: null,
    rewards: [],
    yearCloses: async () => ({ first: null, last: null }),
  } as InvestmentFacts;
  return {
    asOf: over.asOf, year: Number(over.asOf.slice(0, 4)), residence: "DE", currency: "EUR",
    allowance: (key) => over.allowance === false || key !== "sparer-pauschbetrag"
      ? null : { label: "Allowance", localName: "Sparerpauschbetrag", amount: 1000 },
    cryptoHolding: over.cryptoYears === null ? null : {
      years: over.cryptoYears ?? 1, label: "x", authority: "§23 EStG", note: "x",
    },
    investments: async () => inv,
    cryptoLots: async () => over.lots ?? [],
  };
}

const ids = async (f: YearEndFacts) => (await runYearEnd(GERMAN_YEAR_END, f)).map((x) => x.id);
const find = async (f: YearEndFacts, prefix: string) =>
  (await runYearEnd(GERMAN_YEAR_END, f)).find((x) => x.id.startsWith(prefix));

const A: Bank = { id: "a", name: "Bank A", domestic: true };
const B: Bank = { id: "b", name: "Bank B", domestic: true };
const ABROAD: Bank = { id: "c", name: "Broker C", domestic: false };

/* ----------------------------- loss certificate ----------------------------- */

const lossAtA = [sale("a", "2026-03-02", 400, 900)];
const gainAtC = [sale("c", "2026-04-02", 800, 500)];

test("THE LOSS CERTIFICATE FINDING IS THERE UP TO 15 DECEMBER INCLUSIVE AND GONE THE DAY AFTER", async () => {
  const base = { banks: [A, ABROAD], disposals: [...lossAtA, ...gainAtC] };
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-10-30" })), [], "46 days out is before its window");
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-10-31" })), ["tax-loss-certificate-a"]);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-15" })), ["tax-loss-certificate-a"], "the last day still counts");
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-16" })), []);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2027-01-10" })), []);
});

test("the loss certificate finding names the realised loss and the gains elsewhere, dated, with no annual value", async () => {
  const f = await find(facts({ banks: [A, ABROAD], disposals: [...lossAtA, ...gainAtC], asOf: "2026-12-01" }), "tax-loss");
  assert.ok(f);
  assert.equal(f.date, "2026-12-15");
  assert.equal(f.until, "2026-12-15");
  assert.match(f.detail, /Bank A/);
  assert.match(f.detail, /€500/);
  assert.match(f.detail, /Broker C/);
  assert.match(f.detail, /2026-12-15/);
  assert.ok(f.basedOn.some((b) => /Broker C gains and income/.test(b)));
  assert.equal(f.authority, "§43a Abs. 3 Satz 4-5 EStG");
  assert.equal("annualValue" in f, false);
  assert.doesNotMatch(f.detail + f.title + (f.action ?? ""), /refund|owe|liab|save/i, "no liability or refund is stated");
});

test("a loss with no gains or income elsewhere asks for no certificate", async () => {
  assert.deepEqual(await ids(facts({ banks: [A, ABROAD], disposals: lossAtA, asOf: "2026-12-01" })), []);
  /* A gain at the same bank is not elsewhere, and a loss elsewhere is not a gain. */
  assert.deepEqual(await ids(facts({
    banks: [A, ABROAD], disposals: [...lossAtA, sale("a", "2026-05-01", 900, 100), sale("c", "2026-05-01", 10, 50)],
    asOf: "2026-12-01",
  })), []);
});

test("income elsewhere counts as something for a loss to be set against", async () => {
  const f = facts({ banks: [A, B], disposals: lossAtA, payments: [paid("b", "2026-06-01", 120)], asOf: "2026-12-01" });
  assert.ok((await ids(f)).includes("tax-loss-certificate-a"));
});

test("a loss at a bank that is not a domestic paying agent is not certified by anyone", async () => {
  const f = facts({ banks: [ABROAD, A], disposals: [sale("c", "2026-03-02", 400, 900), sale("a", "2026-04-02", 900, 100)], asOf: "2026-12-01" });
  assert.deepEqual(await ids(f), []);
});

test("A SALE THE LEDGER REFUSED SILENCES THE ACCOUNT instead of being counted as nothing", async () => {
  const refused: LedgerDisposal = { ...sale("a", "2026-05-01", 0, 0), proceeds: null, cost: null, refused: "its cost is not known" };
  const f = facts({ banks: [A, ABROAD], disposals: [...lossAtA, refused, ...gainAtC], asOf: "2026-12-01" });
  assert.deepEqual(await ids(f), []);
});

test("last year's loss is not this year's", async () => {
  const f = facts({ banks: [A, ABROAD], disposals: [sale("a", "2025-03-02", 400, 900), ...gainAtC], asOf: "2026-12-01" });
  assert.deepEqual(await ids(f), []);
});

/* ----------------------------- allowance split ------------------------------ */

test("THE ALLOWANCE SPLIT FOLLOWS WHERE INCOME AROSE, in whole percents that add to 100", async () => {
  const f = facts({
    banks: [A, B], asOf: "2026-12-01",
    payments: [paid("a", "2026-03-01", 100), paid("b", "2026-03-01", 200)],
  });
  const s = await find(f, "tax-allowance-split");
  assert.ok(s);
  assert.match(s.detail, /Bank A 33%, Bank B 67%/);
  assert.match(s.detail, /one per person/);
  assert.equal(s.date, "2026-12-31");
  assert.equal(s.authority, "§44a Abs. 1 Satz 1, Abs. 2 Satz 1 Nr. 1 EStG");
  assert.equal("annualValue" in s, false);
});

test("the split counts realised gains too, and a loss is not negative income", async () => {
  const f = facts({
    banks: [A, B], asOf: "2026-12-01",
    disposals: [sale("a", "2026-03-02", 400, 900), sale("b", "2026-03-02", 300, 100)],
    payments: [paid("a", "2026-03-01", 100)],
  });
  /* A: loss floors at zero + 100 income. B: 200 gain. */
  assert.match((await find(f, "tax-allowance-split"))!.detail, /Bank A 33%, Bank B 67%/);
});

test("one domestic bank, or income that cannot all be put in figures, gives no split to suggest", async () => {
  assert.deepEqual(await ids(facts({ banks: [A, ABROAD], asOf: "2026-12-01", payments: [paid("a", "2026-03-01", 100)] })), []);
  assert.deepEqual(await ids(facts({
    banks: [A, B], asOf: "2026-12-01", payments: [paid("a", "2026-03-01", 100), paid("b", "2026-03-01", null)],
  })), []);
  assert.deepEqual(await ids(facts({ banks: [A, B], asOf: "2026-12-01" })), [], "no income, nothing to follow");
});

test("a residence whose allowance has no stated amount has no split", async () => {
  const f = facts({ banks: [A, B], asOf: "2026-12-01", allowance: false, payments: [paid("a", "2026-03-01", 100)] });
  assert.deepEqual(await ids(f), []);
});

test("THE ALLOWANCE SPLIT IS THERE THROUGH 31 DECEMBER AND GONE ON 1 JANUARY", async () => {
  const base = { banks: [A, B], payments: [paid("a", "2026-03-01", 100)] };
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-11-16" })), ["tax-allowance-split"]);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-11-15" })), []);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-31" })), ["tax-allowance-split"]);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2027-01-01", payments: [paid("a", "2027-01-01", 100)] })), []);
});

/* ------------------------------ crypto one-year ------------------------------ */

const lot = (acquired: string, quantity: number, securityId = "coin:BTC", name = "BTC"): YearEndCryptoLot =>
  ({ securityId, name, acquired, quantity });

test("A LOT'S ONE-YEAR MARK SHOWS UNTIL THE DAY BEFORE IT PASSES, when the period is passed it is gone", async () => {
  /* Acquired 20 December 2025: a year on, the period passes on 21 December 2026 (BGB 187/188). */
  const base = { lots: [lot("2025-12-20", 0.5)] };
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-10-20" })), [], "61 days before its last day");
  const f = await find(facts({ ...base, asOf: "2026-10-21" }), "tax-crypto-one-year");
  assert.ok(f);
  assert.equal(f.date, "2026-12-21");
  assert.equal(f.until, "2026-12-20");
  assert.equal(f.id, "tax-crypto-one-year-coin:BTC-2026-12-21");
  assert.match(f.detail, /0\.5 BTC acquired 2025-12-20/);
  assert.equal(f.severity, "low");
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-20" })), ["tax-crypto-one-year-coin:BTC-2026-12-21"]);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-21" })), [], "on the date itself the period has passed");
});

test("a coin bought in instalments shows its NEXT date only, and the following one once that has passed", async () => {
  const lots = [lot("2025-12-01", 1), lot("2025-12-01", 0.5), lot("2025-12-15", 2), lot("2026-02-01", 3)];
  const first = await runYearEnd(GERMAN_YEAR_END, facts({ lots, asOf: "2026-11-20" }));
  assert.equal(first.length, 1);
  assert.equal(first[0]!.date, "2026-12-02");
  assert.match(first[0]!.detail, /1\.5 BTC/, "both lots acquired that day pass together");
  const second = await runYearEnd(GERMAN_YEAR_END, facts({ lots, asOf: "2026-12-02" }));
  assert.deepEqual(second.map((x) => x.date), ["2026-12-16"]);
});

test("another coin has its own finding", async () => {
  const lots = [lot("2025-12-20", 1), lot("2025-12-25", 4, "coin:ETH", "ETH")];
  assert.deepEqual(await ids(facts({ lots, asOf: "2026-12-01" })), [
    "tax-crypto-one-year-coin:BTC-2026-12-21", "tax-crypto-one-year-coin:ETH-2026-12-26",
  ]);
});

test("a jurisdiction with no researched crypto period says nothing about a lot", async () => {
  assert.deepEqual(await ids(facts({ lots: [lot("2025-12-20", 1)], cryptoYears: null, asOf: "2026-12-01" })), []);
});

test("a rule outside its window is not even run", async () => {
  let asked = 0;
  const f = facts({ banks: [A, B], asOf: "2026-06-01" });
  const counted = { ...f, investments: async () => { asked++; return f.investments(); } };
  const rules = GERMAN_YEAR_END.filter((r) => r.key !== "crypto-one-year");
  assert.deepEqual(await runYearEnd(rules, counted), []);
  assert.equal(asked, 0, "the ledger was never read in June");
});

test("THE ENGINE DROPS A FINDING PAST ITS LAST DAY WHATEVER THE RULE RETURNED, and one with no date at all", async () => {
  const finding = (id: string, until?: string) => ({
    id, title: id, detail: "", severity: "low" as const, basedOn: [], ...(until ? { until, date: until } : {}),
  });
  const rule = {
    key: "k", authority: "§ Test", horizonDays: 30,
    derive: async () => [finding("past", "2026-05-31"), finding("today", "2026-06-01"), finding("soon", "2026-06-30"),
      finding("far", "2026-07-02"), finding("undated")],
  };
  const got = await runYearEnd([rule], facts({ asOf: "2026-06-01" }));
  assert.deepEqual(got.map((x) => x.id), ["today", "soon"]);
});

test("THE ALLOWANCE A RULE READS IS THE ONE IT NAMES, not whichever the pack lists first", async () => {
  /* A pack that lists a savings wrapper first must not have its wrapper's amount
     quoted as the Sparerpauschbetrag. */
  const { allowanceOf } = await import("@/lib/tax/year-end-read");
  const j = {
    allowances: [
      { label: "Savings wrapper", amount: 20_000, wrapper: true, note: "" },
      { key: "sparer-pauschbetrag", label: "Allowance", localName: "Sparerpauschbetrag", amount: 1000, note: "" },
    ],
  };
  assert.deepEqual(allowanceOf(j, "sparer-pauschbetrag"), { label: "Allowance", localName: "Sparerpauschbetrag", amount: 1000 });
  assert.equal(allowanceOf(j, "nothing-by-this-name"), null);
  assert.equal(allowanceOf({ allowances: [{ key: "k", label: "No amount", note: "" }] }, "k"), null, "an allowance with no amount states none");
});

/* ------------------------- funds with no classification ------------------------- */

const security = (id: string, name: string, over: Partial<TaxSecurityFacts> = {}): TaxSecurityFacts => ({
  id, name, isin: null, assetClass: "equity-etf", coin: false, classification: null, proposal: null, ...over,
});

test("A FUND WITH NO CLASSIFICATION IS NAMED BEFORE THE YEAR ENDS, DATED 31 DECEMBER, AND GONE ON 1 JANUARY", async () => {
  const base = { securities: [security("F1", "World Fund")], held: { 2026: ["F1"] } };
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-11-15" })), [], "46 days before");
  const f = await find(facts({ ...base, asOf: "2026-11-16" }), "tax-fund-classification");
  assert.ok(f);
  assert.equal(f.date, "2026-12-31");
  assert.equal(f.until, "2026-12-31");
  assert.equal(f.severity, "low");
  assert.match(f.title, /1 fund has no tax classification for 2026/);
  assert.match(f.detail, /World Fund/);
  assert.match(f.detail, /withheld/);
  assert.doesNotMatch(`${f.title} ${f.detail} ${f.action ?? ""}`, /deadline|penalt|tax-free|you owe|refund/i);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2026-12-31" })), ["tax-fund-classification-2026"]);
  assert.deepEqual(await ids(facts({ ...base, asOf: "2027-01-01" })), [], "the year's pack names it from here on");
});

test("only what the forms still need a type for: classified funds, shares, coins and others' securities stay silent", async () => {
  const securities = [
    security("F1", "Classified Fund", { classification: { value: "EQUITY_FUND", provenance: "READER" } }),
    security("S1", "A Share", { assetClass: "stock" }),
    security("C1", "Coin", { assetClass: "crypto", coin: true }),
    security("U1", "Unknown Thing", { assetClass: null }),
  ];
  const f = await find(facts({ securities, held: { 2026: ["F1", "S1", "C1", "U1"] }, asOf: "2026-12-01" }), "tax-fund-classification");
  assert.ok(f, "a security of no known kind needs a type too");
  assert.match(f.detail, /Unknown Thing/);
  assert.doesNotMatch(f.detail, /Classified Fund|A Share|Coin/);
});

test("a fund sold or paid out this year counts, though no longer held; one only held in an earlier year's past does not", async () => {
  const securities = [security("F1", "Sold Fund"), security("F2", "Paying Fund"), security("F3", "Old Fund")];
  const f = await find(facts({
    securities, held: { 2024: ["F3"], 2026: [] },
    disposals: [{ ...sale("a", "2026-05-02", 10, 8), securityId: "F1" }],
    payments: [{ ...paid("a", "2026-06-01", 5), securityId: "F2" }, { ...paid("a", "2025-06-01", 5), securityId: "F3" }],
    asOf: "2026-12-01",
  }), "tax-fund-classification");
  assert.ok(f);
  assert.match(f.title, /2 funds/);
  assert.match(f.detail, /Paying Fund, Sold Fund/);
  assert.doesNotMatch(f.detail, /Old Fund/);
});
