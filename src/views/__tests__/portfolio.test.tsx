import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { atReading, heroOf, mockNavigation, pageContract, privacyContract, reading, render, tiles } from "./render";

mockNavigation("/portfolio");

const { Portfolio } = await import("@/views/Portfolio");
const { PORTFOLIO_VIEWS } = await import("@/lib/navigation");
const { financeSchema } = await import("@/lib/schema");
const { TodayReading } = await import("@/components/portfolio/Today");
import type { FinanceData } from "@/lib/schema";
import type { PortfolioReading } from "@/services/portfolio";
import type { DividendSummary } from "@/lib/dividends";
import type { LotHolding, RealisedSummary } from "@/lib/lots";
import type { Performance as Perf } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   Eight tabs, each with a hero, and a gain that is either shown or explained.

   EVERY READING IS ITS OWN SURFACE — its own body, its own empty state, its own
   `h1` — and the browser suite reached them by navigating to `?view=…` twice
   over, once per viewport. Fourteen page loads against a production build. Here
   the reading is a prop (it is a route now, khipu-private#410) and the same contract
   runs over all eight in a few milliseconds, WITH the fixture chosen, which is
   the part that could not be done before. Three of these readings are the ones
   that skipped on CI for want of trade history.

   THE GAIN IS THE CLAIM THIS FILE EXISTS FOR. `analysePortfolio` withholds it
   for one of two reasons and both are sentences a reader has to be given where
   the movement goes: a partly-priced total against a full cost base is WRONG
   rather than approximate, and a cost base of nothing makes the whole value read
   as gain. It used to simply vanish, with the reasoning in a collapsible callout
   above — so a reader who folded it saw a headline with no movement and nothing
   anywhere saying why.
--------------------------------------------------------------------------- */

const holding = (over: Record<string, unknown> = {}) => ({
  name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80", accountId: "a1",
  value: 60_000, shares: 500, costBasis: 60_000,
  assetClass: "Equity", geography: "World",
  marketValue: 72_000, marketValueAsOf: "2026-08-28", marketValueSource: "provider",
  symbol: "VWCE", securityId: "IE00BK5BQT80",
  ...over,
});

const data = (over: Record<string, unknown> = {}): FinanceData => financeSchema.parse({
  meta: { currency: "EUR" },
  accounts: [
    { id: "a1", name: "Depot", institution: "Trade Republic", kind: "brokerage", balance: 0, baseBalance: 0 },
  ],
  holdings: [holding()],
  ...over,
});

const dividends = (): DividendSummary => ({
  payers: [], totalReceived: 0, months: [], trailing12: 0, projected12: 0, calendar: [],
});

const realised = (over: Partial<RealisedSummary> = {}): RealisedSummary => ({
  rows: [], years: [], total: 0, page: 0, pageCount: 1, pageSize: 25,
  net: 0, cost: 0, proceeds: 0, refused: { total: 0, shown: [] },
  ...over,
});

const draw = (opts: {
  reading?: PortfolioReading;
  data?: FinanceData;
  performance?: Perf | null;
  lots?: Record<string, LotHolding[]>;
  realised?: RealisedSummary;
} = {}) => render(
  /* EVERY PROP IS PASSED WHATEVER THE READING, which the route never does (the
     Service reads only what the tab draws): a view must draw from its own props
     and ignore the rest, and a test that withheld the rest would be asserting the
     Service, which `demo-fixture.test.ts` does. `hasTrades` mirrors the old
     `performance !== null` so the Realised empty states keep their fixtures. */
  <Portfolio
    reading={opts.reading ?? "allocation"}
    data={opts.data ?? data()}
    dividends={dividends()}
    performance={opts.performance ?? null}
    lots={opts.lots ?? {}}
    realised={opts.realised ?? realised()}
    hasTrades={(opts.performance ?? null) !== null}
    lotsAsOf="2026-08-29"
  />,
);

test("THE PAGE CONTRACT, ON EVERY READING AND ON NONE", () => {
  /* Seven readings and the empty state, each with one `h1`, nothing above the
     figure and no tile that has gone quiet without saying why. The rail's own
     list is what is iterated, so a reading added to `PORTFOLIO_VIEWS` is checked
     here without anybody remembering to add it. */
  for (const v of PORTFOLIO_VIEWS) {
    pageContract(draw({ reading: v.key as PortfolioReading }), `/portfolio/${v.key}`);
  }
  pageContract(draw({ data: data({ holdings: [] }) }), "/portfolio, nothing imported");
});

test("and each reading says what it is for, rather than relying on a nine-character label", () => {
  for (const v of PORTFOLIO_VIEWS) {
    assert.match(reading(draw({ reading: v.key as PortfolioReading })),
      new RegExp(v.blurb.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `/portfolio/${v.key} dropped its blurb`);
  }
});

test("THE TABS THAT ARE NOT ABOUT WHAT IS HELD DO NOT CARRY ITS CONCENTRATION TILES", () => {
  /* Largest position and top-3 concentration answer Allocation and Positions.
     Under Returns or Income they are a figure about a different question (khipu-private#410). */
  for (const key of ["allocation", "positions"] as const) {
    assert.deepEqual(tiles(draw({ reading: key })).map((t) => t.label),
      ["Largest position", "Top 3 concentration"], `/portfolio/${key}`);
  }
  for (const key of ["returns", "months", "income", "realised"] as const) {
    const labels = tiles(draw({ reading: key })).map((t) => t.label);
    assert.ok(!labels.includes("Largest position"), `/portfolio/${key} still shows the concentration tiles`);
  }
});

test("INCOME AND REALISED LEAD WITH THEIR OWN FIGURE, not the portfolio total", () => {
  const income = heroOf(draw({
    reading: "income",
  }));
  assert.ok(income);
  assert.equal(income.value, "€0", "Income's hero is the trailing-12-month dividends");
  const sale = heroOf(draw({ reading: "realised", realised: realised({ net: 250, total: 1 }) }));
  assert.ok(sale);
  assert.equal(sale.value, "+€250", "Realised's hero is the net of the sales");
});

test("REALISED NAMES THE YEAR ITS FIGURE IS FOR, because the totals are the selection's", () => {
  atReading("year=2024");
  const html = draw({ reading: "realised" });
  atReading("");
  assert.match(reading(html), /Realised, net, 2024/);
  atReading("year=twenty");
  const loose = reading(draw({ reading: "realised" }));
  atReading("");
  assert.doesNotMatch(loose, /Realised, net, /, "a malformed year was labelled as one");
});

test("THE GAIN IS SHOWN WHERE EVERY POSITION IS PRICED", () => {
  const html = draw();
  const hero = heroOf(html);
  assert.ok(hero);

  assert.equal(hero.value, "€72,000");
  assert.equal(hero.withheld, false);
  assert.match(reading(html), /\+€12,000/);
  assert.match(reading(html), /unrealised, against cost/);
});

test("THE HERO COUNTS THE ASSET CLASSES THE ALLOCATION NAMES, WORKED OUT BY HAND", () => {
  /* A realty trust, a company with "Global" in its name, a bond fund and a bond issued by a realty
     company are three classes: real estate, individual stocks and bonds (the note is a bond, not real
     estate). Before the realty rule the trust was a stock, so the same holdings read as two. */
  const mixed = data({ holdings: [
    holding({ name: "Northgate Realty Income Trust", isin: "US0000000001", symbol: "NRIT", securityId: "US0000000001", assetClass: "stock", value: 300, costBasis: 300, marketValue: 300 }),
    holding({ name: "Acme Global Inc", isin: "US0000000002", symbol: "ACMEG", securityId: "US0000000002", assetClass: "stock", value: 100, costBasis: 100, marketValue: 100 }),
    holding({ name: "Example Global Aggregate UCITS ETF", isin: "IE0000000001", symbol: "EXGAGG", securityId: "IE0000000001", assetClass: "bond-etf", value: 600, costBasis: 600, marketValue: 600 }),
    holding({ name: "Harbor Realty 4.25% 2032", isin: undefined, symbol: undefined, securityId: "name:harbor realty 4.25% 2032", assetClass: "bond", value: 100, costBasis: 100, marketValue: 100 }),
  ] });
  const read = reading(draw({ data: mixed }));
  assert.match(read, /4 positions/);
  assert.match(read, /across 3 asset classes/);
});

/* `holding()` names a fund of its own; a row added below that is not about the instrument takes this one. */
const invented = {
  name: "Example World ETF", isin: "IE0000000002", symbol: "EXWLD", securityId: "IE0000000002",
};

test("THE HOLDINGS' COST IS CALLED COST BASIS, AND 'PAID IN' IS KEPT FOR THE CASH-FLOW FIGURE", () => {
  /* "Paid in" is the money the reader put in, which Returns measures; this sum is what the
     holdings cost, and the two can differ (a gain taken, a market-carried import). */
  const read = reading(draw({ data: data({ holdings: [holding(invented)] }) }));
  assert.match(read, /cost basis/);
  assert.doesNotMatch(read, /paid in/);
});

test("WITH NO COST KNOWN, NO COST TOTAL IS PRINTED AS ZERO", () => {
  /* A coin carried at market with no cost basis: the sum of the known costs is empty. */
  const unknown = data({ holdings: [holding({
    name: "Invented Coin", isin: undefined, assetClass: "crypto", costBasis: undefined,
    symbol: "INVEUR", securityId: "coin:INV",
  })] });
  assert.match(reading(draw({ data: unknown })), /cost basis not derivable/);
  for (const view of ["positions", "crypto"] as const) {
    const html = draw({ reading: view, data: unknown });
    const foot = /<tfoot>.*?<\/tfoot>/s.exec(html)?.[0] ?? "";
    assert.match(foot, /not derivable/, `/portfolio/${view} has no cost total saying so`);
    assert.doesNotMatch(foot, /€(<[^>]*>|\s)*0(?![\d.,])/, `/portfolio/${view} totals an unknown cost as zero`);
  }
  /* Every holding in a pension leaves the Portfolio no positions: no cost is unknown there. */
  const none = reading(draw({ data: data({
    accounts: [{ id: "p1", name: "Pot", institution: "Invented", kind: "pension", balance: 0, baseBalance: 0 }],
    holdings: [holding({ ...invented, accountId: "p1" })],
  }) }));
  assert.match(none, /0 positions/);
  assert.doesNotMatch(none, /not derivable/);
});

/* THE COINS TABLE'S COST AND GAIN TOTALS SIT SIDE BY SIDE, so one cannot say what the other denies.
   Each case states both. A `known` coin is worth 200 and cost what is said; `unknown` units have no cost basis. */
const custody = (name: string, over: Record<string, unknown>) => holding({
  name, securityId: `coin:${name}`, symbol: `${name}EUR`, isin: undefined, assetClass: "crypto", shares: 1,
  marketValue: 200, ...over,
});
const known = (name: string, cost: number) => custody(name, { value: cost, costBasis: cost });
const unknown = (name: string, over: Record<string, unknown> = {}) => custody(name, { value: 90, costBasis: undefined, ...over });
const unpriced = { marketValue: undefined, marketValueAsOf: undefined, marketValueSource: undefined };

for (const [state, holdings, costTotal, gainTotal] of [
  ["EVERY COST KNOWN", [known("AXX", 100), known("BYY", 30)], /^€130$/, /^\+€270 /],
  ["ONE COIN PARTLY KNOWN, ONE KNOWN", [known("AXX", 100), unknown("AXX", { accountId: "a2" }), known("BYY", 30)],
    /^€130$/, /^cost not derivable for AXX$/],
  ["ONE COIN WHOLLY UNKNOWN, ONE KNOWN", [unknown("AXX"), known("BYY", 30)], /^€30$/, /^cost not derivable for AXX$/],
  ["EVERY COST UNKNOWN", [unknown("AXX", { marketValue: 300 }), unknown("BYY")],
    /^not derivable$/, /^cost not derivable for AXX and BYY$/],
  /* No share count, so nothing is "underived": the recorded cost is simply nothing. */
  ["NOTHING LEFT OUT AND A COST OF 0", [custody("AXX", { value: 0, costBasis: 0, shares: undefined })],
    /^€0$/, /^no cost recorded$/],
  ["A COIN WITH NO VALUE", [known("AXX", 100), custody("BYY", { value: 30, costBasis: 30, ...unpriced })],
    /^€130$/, /^needs every price$/],
  ["A COIN WITH NO VALUE AND NO COST", [unknown("AXX", unpriced), known("BYY", 30)], /^€30$/, /^needs every price$/],
] as const) {
  test(`THE COINS COST AND GAIN TOTALS AGREE: ${state}`, () => {
    const html = draw({ reading: "crypto", data: data({
      accounts: ["a1", "a2"].map((id) => ({ id, name: id, institution: "Invented", kind: "brokerage", balance: 0, baseBalance: 0 })),
      holdings: [...holdings],
    }) });
    const cells = (part: string) => [...(new RegExp(`<${part}.*?</${part}>`, "s").exec(html)?.[0] ?? "")
      .matchAll(/<(t[dh])[\s>].*?<\/\1>/gs)].map((m) => reading(m[0]).trim());
    const head = cells("thead");
    const foot = cells("tfoot");
    const under = (header: string) => foot[head.findIndex((h) => h.startsWith(header))] ?? "";
    assert.match(under("Cost"), costTotal, `Cost total of ${JSON.stringify(foot)}`);
    assert.match(under("Gain"), gainTotal, `Gain total of ${JSON.stringify(foot)}`);
  });
}

test("A PARTLY-PRICED PORTFOLIO WITHHOLDS THE GAIN AND SAYS WHAT IS MISSING", () => {
  /* Comparing a partly-priced total against the full cost base produces a gain
     that is simply wrong, so it is withheld rather than estimated — and the
     coverage is stated as a figure, because "some positions" is not actionable. */
  const html = draw({
    data: data({
      holdings: [
        holding(),
        holding({ name: "Old broker fund", marketValue: undefined, marketValueAsOf: undefined, value: 40_000, costBasis: 40_000 }),
      ],
    }),
  });
  const read = reading(html);

  assert.match(read, /gain needs every position priced/);
  assert.match(read, /Portfolio \(partly priced\)/, "the label says so too, not only the caveat");
  assert.match(read, /1 of 2 positions have no market value/);
  assert.match(read, /those\s*figures are cost basis, and performance is not shown/);
  assert.doesNotMatch(read, /unrealised, against cost/);
});

test("and with no cost recorded it says that instead, because the whole value would read as gain", () => {
  const html = draw({
    data: data({ holdings: [holding({ costBasis: 0, value: 0, marketValue: 72_000 })] }),
  });

  assert.match(reading(html), /gain needs a recorded cost to measure against/);
});

test("A POSITION WITH NO KNOWN COST IS LEFT OUT OF THE GAIN, AND NAMED WHERE THE GAIN IS", () => {
  /* Shares with a cost of nothing would count their whole market value as gain.
     The gain is measured over the rest, and says what it does not cover. */
  const html = draw({
    data: data({
      holdings: [
        holding(),
        holding({
          name: "Gamma Holdings", isin: "US0000000009", securityId: "US0000000009",
          value: 0, costBasis: 0, shares: 31, marketValue: 4_600,
        }),
      ],
    }),
  });
  const read = reading(html);

  assert.match(read, /\+€12,000/, "the unknown-cost position's value was counted as gain");
  assert.match(read, /gain excludes Gamma Holdings — cost not derivable from the\s*imported history/);
  assert.match(read, /cost = net cash invested; includes gains already realised on partial sells/);
});

test("THE PRICED-TO DATE IS THE OLDEST STAMP, because a sum is only as current as its stalest term", () => {
  const read = reading(draw({
    data: data({
      holdings: [
        holding({ marketValueAsOf: "2026-08-28" }),
        holding({ name: "iShares Core", isin: "IE00B4L5Y983", securityId: "IE00B4L5Y983", marketValueAsOf: "2026-06-01" }),
      ],
    }),
  }));

  assert.match(read, /priced to/);
  assert.match(read, /2026-06-01|01\.06\.2026|Jun/, "the older of the two dates");
  assert.doesNotMatch(read, /2026-08-28|28\.08\.2026/);
});

test("and a hand-entered value cannot make the feed look stale, because no refresh will ever move it", () => {
  /* `valueHoldings` skips a holding the user valued by hand, so its stamp
     freezes on the day it was set — counting it turns the line amber two trading
     days later for ever, which is a warning about the feed that is not about the
     feed. */
  const read = reading(draw({
    data: data({
      holdings: [
        holding({ marketValueAsOf: "2026-08-28" }),
        holding({
          name: "Flat in Lisbon fund", isin: "PT0000000001", securityId: "PT0000000001",
          marketValueAsOf: "2024-01-01", marketValueSource: "manual",
        }),
      ],
    }),
  }));

  assert.doesNotMatch(read, /2024-01-01|01\.01\.2024/);
});

test("the two tiles are concentration, and the largest position is named", () => {
  const labels = tiles(draw()).map((t) => t.label);

  assert.deepEqual(labels, ["Largest position", "Top 3 concentration"]);
  assert.match(reading(draw()), /Vanguard FTSE All-World/);
});

test("NO CURVE IS AN ANSWER, AND IT IS GIVEN AS ONE — on both readings drawn from the index", () => {
  /* Returns are reconstructed from trade history, so a broker that exported
     positions without trades produces no series at all. On the old single scroll
     that was invisibly absent; as a reading somebody has just clicked, silence
     reads as a broken tab. The matrix needs the sentence too, and cannot share
     it — a reader who clicked "By month" never saw the one on "Returns". */
  for (const key of ["returns", "months"] as const) {
    const read = reading(draw({ reading: key, performance: null }));

    assert.match(read, /No return history yet/, `/portfolio/${key} said nothing`);
    assert.match(read, /valuing\s*today's shares against past prices would be a backtest/);
  }
});

test("A COIN IS A QUANTITY IN COIN UNITS, under a heading that does not say Shares", () => {
  /* The whole reason Crypto is a reading rather than a page: every figure on the
     hero already includes it, and what it adds is the unit. */
  const read = reading(draw({
    reading: "crypto",
    data: data({
      accounts: [{ id: "c1", name: "Kraken", kind: "custody", balance: 0, baseBalance: 0 }],
      holdings: [holding({
        name: "Bitcoin", isin: undefined, symbol: "BTC", securityId: "coin:BTC",
        /* `crypto`, THE CLASS THE IMPORT SETS, not the "Crypto" label the chart
           prints. `inferAssetClass` asks what it IS before what it is called,
           because the import writes "BTC" as the name and the name hint does not
           fire on a ticker — the coin landed in "Unclassified" that way once. */
        /* A TYPICAL SMALL COIN HOLDING. Four decimals turns
           0.00456422 BTC into 0.0046 and a smaller one into nothing — a position
           rendered as zero on the screen whose job is to say what is held. The
           browser test could only assert that no quantity READ as zero, because a
           rendered cell does not carry the value behind it; a fixture knows the
           input, so the precision itself is checkable here. */
        shares: 0.00456422, assetClass: "crypto", value: 18_000, costBasis: 18_000,
        marketValue: 26_500, accountId: "c1",
      })],
    }),
    lots: {
      "coin:BTC": [{
        date: "2024-03-11", quantity: 0.00456422, unitCost: 43_842,
        heldDays: 901, passed: true,
      }],
    },
  }));

  assert.match(read, /0\.00456422/,
    "the positions table rounds at four decimals, which renders this as 0.0046");
  assert.match(read, /Quantity/);
  assert.doesNotMatch(read, /\bShares\b/);
  assert.match(read, /Quantities are in coin units, not shares/);
});

test("A READER WITH NO SALES AND A READER WITH NO TRADES GET DIFFERENT SENTENCES", () => {
  /* Both see an empty record, and `performance` is the only signal on hand that
     tells them apart — the same trade-history test the Returns reading makes. */
  const noTrades = reading(draw({ reading: "realised", performance: null }));
  const noSales = reading(draw({
    reading: "realised",
    performance: {
      twr: 0.08, mwr: 0.07, byMonth: [], series: [], benchmark: null,
    } as unknown as Perf,
  }));

  assert.notEqual(noTrades, noSales, "one message for two different facts");
});

test("WITH NOTHING IMPORTED IT ASKS FOR THE TRADE HISTORY, not just today's positions", () => {
  const read = reading(draw({ data: data({ holdings: [] }) }));

  assert.match(read, /0\s*holdings recorded yet/);
  assert.match(read, /Holdings are replaced per\s*source on each import rather than appended/);
  assert.match(read, /import as\s*far back as the broker will export/);
});

test("WHAT IS WRONG WITH THE SHAPE IS ONE LINE HERE, and the detail is on Insights", () => {
  /* The Allocation reading carried a folded "Worth a look" box that opened to a
     full screen — every duplicate, every overlap, its member funds and a note
     on each — restating findings `/insights` already ranks with everything
     else. ADR 0006: an observation belongs on the one surface for them. This
     reading keeps the COUNT, because a reader looking at the shape should know
     something about it is flagged, and where to read it. */
  const html = draw({
    data: data({
      accounts: [
        { id: "a1", name: "Depot", institution: "Trade Republic", kind: "brokerage", balance: 0, baseBalance: 0 },
        { id: "a2", name: "Invest", institution: "Trading 212", kind: "brokerage", balance: 0, baseBalance: 0 },
      ],
      holdings: [holding({ accountId: "a1" }), holding({ accountId: "a2", shares: 100, value: 10_000, costBasis: 10_000, marketValue: 12_000 })],
    }),
  });
  const read = reading(html);

  assert.match(read, /1 held at two brokers/, "the reading no longer says anything is flagged");
  assert.match(html, /href="\/insights"/, "the count does not say where the detail is");
  assert.doesNotMatch(read, /Same instrument, two brokers/,
    "the full duplicate list is still here, restating Insights");
});

/* PRIVACY MODE (khipu-private#369): every reading, each its own test, so a failure names
   the reading.

   THE HERO ALONE WOULD PASS EVERY ONE OF THESE. It carries an amount on all
   eight readings, and `privacyContract` only refuses a draw with NONE — so a
   reading whose body was never migrated would go green behind it. Each reading
   is therefore drawn with data that gives its OWN body an amount: a payer and a
   calendar for Income, a curve and a gain for Returns, a sale with its lots for
   Realised, a coin with a lot for Crypto. Today fetches in an effect, which a
   server render never runs, so it is drawn through `TodayReading` with an answer.
   "By month" is percentages only, so its body has nothing to mark. */

const point = (date: string, value: number, invested: number, index: number) =>
  ({ date, value, invested, index, held: 1, unpriced: 0 });

const withCurve = (): Perf => ({
  points: [
    point("2024-01-01", 100, 100, 100),
    point("2024-12-01", 150, 100, 120),
  ],
  twr: 20, twrAnnualised: 20, mwr: { rate: 20 }, maxDrawdown: -5, volatility: 8,
  currentValue: 150, totalInvested: 100, absoluteGain: 50, dividendsReceived: 12,
  warnings: [], byMonth: [],
} as unknown as Perf);

const paying = (): DividendSummary => ({
  payers: [{
    name: "Vanguard FTSE All-World", payments: [], days: [], total: 480, count: 4, recentAverage: 120,
    cadence: "quarterly", medianGapDays: 91, lastPaid: "2026-06-30", outliers: [],
    open: true, nextExpected: "2026-09-30", confidence: "high",
  }],
  totalReceived: 480, months: [], trailing12: 480, projected12: 500,
  calendar: [{
    month: "2026-09", expected: 125,
    items: [{ payer: "Vanguard FTSE All-World", amount: 125, confidence: "high" }],
  }],
  yieldOnValue: 1.2,
});

const sold = (): RealisedSummary => realised({
  rows: [{
    securityId: "IE00BK5BQT80", name: "Vanguard FTSE All-World", date: "2026-05-11",
    quantity: 10, cost: 1_000.5, proceeds: 1_250.25, gain: 249.75,
    consumed: [{ date: "2024-03-11", quantity: 10, unitCost: 100.05 }],
  }],
  years: [{ year: 2026, sales: 1, cost: 1_000.5, proceeds: 1_250.25, net: 249.75, refused: 0 }],
  total: 1, net: 249.75, cost: 1_000.5, proceeds: 1_250.25, from: "2026-05-11", to: "2026-05-11",
});

const coinHolding = () => holding({
  name: "Bitcoin", isin: undefined, symbol: "BTC", securityId: "coin:BTC",
  shares: 0.5, assetClass: "crypto", value: 18_000, costBasis: 18_000,
  marketValue: 26_500, accountId: "c1",
});

const coinData = () => data({
  accounts: [{ id: "c1", name: "Kraken", kind: "custody", balance: 0, baseBalance: 0 }],
  holdings: [coinHolding()],
});

const READING_BODY: Record<string, () => string> = {
  returns: () => draw({ reading: "returns", performance: withCurve() }),
  income: () => render(<Portfolio
    reading="income" data={data()} dividends={paying()} performance={null} lots={{}}
    realised={realised()} lotsAsOf="2026-08-29" />),
  realised: () => draw({ reading: "realised", performance: withCurve(), realised: sold() }),
  crypto: () => draw({
    reading: "crypto",
    data: coinData(),
    lots: { "coin:BTC": [{ date: "2024-03-11", quantity: 0.5, unitCost: 36_000, heldDays: 901, passed: true }] },
  }),
  /* A week, so the market is neither open nor closed and the status says only when
     the latest trade was; two positions, so the table has rows and a footer. */
  today: () => render(createElement(TodayReading, {
    currency: "EUR", range: "week", onRange: () => {}, error: null,
    answer: {
      range: "week", reporting: "EUR", fetchedAt: "2026-08-29T10:00:00Z", excluded: [], coins: 0,
      holdings: [{
        key: "IE00BK5BQT80", name: "Vanguard FTSE All-World", symbol: "VWCE", currency: "USD",
        quantity: 500, cost: 60_000,
        points: [
          { t: "2026-08-24T15:00:00Z", price: 120.5, value: 70_000 },
          { t: "2026-08-28T15:00:00Z", price: 123.1, value: 72_000 },
        ],
        previous: { price: 119, value: 69_500 },
      }],
      total: {
        points: [
          { t: "2026-08-24T15:00:00Z", value: 70_000 },
          { t: "2026-08-28T15:00:00Z", value: 72_000 },
        ],
        previous: 69_500,
      },
    },
  })),
};

test("LOTS ARE NOT CALLED 'STILL HELD' FOR A COIN THE EXCHANGE SAYS IS MOSTLY GONE", () => {
  /* Withdrawals and transfers out are not trades, so a trade ledger can net a
     coin to more than the exchange holds. Every lot was then listed "still held",
     each with a holding period running toward a date. The lots are refused and the sentence says why;
     the ones that DO add up to the holding are untouched. */
  const lotsOf = (quantity: number) => ({
    "coin:BTC": [{ date: "2024-03-11", quantity, unitCost: 36_000, heldDays: 901, passed: true }],
  });
  const gone = reading(draw({ reading: "crypto", data: coinData(), lots: lotsOf(2) }));
  assert.doesNotMatch(gone, /1 lot still held/);
  assert.match(gone, /lots not shown/);
  assert.match(gone, /2/, "the ledger's quantity is not said");
  assert.match(gone, /0\.5/, "the reported holding is not said");

  const agrees = reading(draw({ reading: "crypto", data: coinData(), lots: lotsOf(0.5) }));
  assert.match(agrees, /1 lot still held/);
  assert.doesNotMatch(agrees, /lots not shown/);
});

for (const v of PORTFOLIO_VIEWS) {
  test(`PRIVACY: every amount on /portfolio/${v.key} is behind <Money>`, (t) =>
    privacyContract(t, `/portfolio/${v.key}`, () =>
      (READING_BODY[v.key] ?? (() => draw({ reading: v.key as PortfolioReading })))()));
}

test("PRIVACY: the readings' own bodies carry the amounts the check is reading", () => {
  /* The guard on the guard. A body fixture that stopped reaching its component —
     a renamed prop, a reading that gates on something the fixture lacks — would
     leave only the hero for the check to read, and pass. So each is asked for a
     marker that the hero cannot supply. */
  const bodies: Array<[string, string, RegExp]> = [
    ["returns", "returns", /Dividends and interest received/],
    ["income", "income", /Projected next 12m/],
    ["realised", "realised", /realised-years/],
    ["crypto", "crypto", /coin-lots-Bitcoin/],
    ["today", "today", /Worth now/],
  ];
  for (const [key, , marker] of bodies) {
    const html = READING_BODY[key]!();
    assert.match(html, marker, `/portfolio/${key}: the fixture no longer reaches the reading's body`);
  }
});
