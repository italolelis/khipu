import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildLots, parseDisposalWindow, REFUSALS_SHOWN, summariseDisposals,
  type Disposal, type LotLedger, type LotRefusal, type LotTrade, type RefusalKind,
} from "@/lib/lots";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "@/lib/page-size";

/* ---------------------------------------------------------------------------
   OF WHAT I SOLD, WHAT DID I ACTUALLY MAKE.

   `buildLots` has computed disposals since per-lot cost basis arrived and no
   screen has ever read one. This is the selector that answers the question, and
   it is pure over the ledgers `lotsFor` already returns — arrays in, arrays out,
   no database and no clock — which is the seam the spec agreed for exactly this
   reason: every failure here is arithmetic over a list.

   TWO CLAIMS CARRY THE WHOLE FILE, and both are about the difference between a
   page and a record:

     THE NET IS OVER EVERY DISPOSAL, NEVER THE PAGE. A footer summing page 3 of
     6 is worse than no footer — it looks authoritative and means nothing, which
     is the failure `ui/data-table` was written around. The same rule applies to
     a figure the page prints above the table.

     THE COUNT IS THE RECORD'S, NEVER `rows.length`. The transactions page
     shipped a tab labelled "all 2000" over a history of 10,000, and 80% of it
     was not slow to reach but absent. Disposals are the second unbounded set in
     this app — one per sale, one more with every sale — so the rule applies
     before the first row is rendered rather than after somebody notices.
--------------------------------------------------------------------------- */

/** A buy: quantity positive, amount negative — money leaving, as the feed has it. */
const buy = (date: string, quantity: number, unit: number): LotTrade =>
  ({ date, quantity, amount: -(quantity * unit) });

/** A sell: quantity negative. The amount is proceeds and does not set cost. */
const sell = (date: string, quantity: number, unit: number): LotTrade =>
  ({ date, quantity: -quantity, amount: quantity * unit });

/** A disposal written out by hand, so a paging test needs no trade history. */
const disposal = (date: string, cost: number, proceeds: number): Disposal =>
  ({ date, quantity: 1, cost, proceeds, consumed: [{ date: "2019-01-01", quantity: 1, unitCost: cost }] });

const ledger = (disposals: Disposal[]): LotLedger =>
  ({ lots: [], disposals, refusals: [] });

test("A DISPOSAL'S GAIN IS ITS PROCEEDS LESS THE COST OF THE LOTS IT CONSUMED", () => {
  /* The whole point of keeping lots: a position's single average cost cannot say
     what one sale made. Both terms come from `buildLots`, so this selector
     subtracts and does not re-derive — a second cost calculation is a second
     answer to what something cost. */
  const r = summariseDisposals([["X", ledger([disposal("2024-03-01", 100, 175)])]]);

  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0]!.cost, 100);
  assert.equal(r.rows[0]!.proceeds, 175);
  assert.equal(r.rows[0]!.gain, 75);
  assert.equal(r.net, 75);
});

test("one sale that emptied several lots reports every lot it took from", () => {
  /* First-in-first-out is only checkable if the parts survive the summary. The
     rows carry `consumed` through untouched so a reader can follow the
     subtraction down to the purchases it rests on. */
  const built = buildLots([
    buy("2024-01-01", 1, 100), buy("2024-02-01", 1, 200), buy("2024-03-01", 1, 300),
    sell("2024-04-01", 2.5, 400),
  ]);
  const r = summariseDisposals([["X", built]]);

  assert.deepEqual(
    r.rows[0]!.consumed.map((c) => [c.date, c.quantity, c.unitCost]),
    [["2024-01-01", 1, 100], ["2024-02-01", 1, 200], ["2024-03-01", 0.5, 300]],
  );
  assert.equal(r.rows[0]!.cost, 100 + 200 + 150);
});

test("A PARTIALLY REFUSED SALE REPORTS THE GAIN OF WHAT WAS MATCHED, not of what was sold", () => {
  /* Sell three against one on record. `buildLots` prorates the proceeds to the
     matched unit for exactly this reason, and a summary that used the feed's raw
     amount instead would report the profit of three sales against the cost of
     one — a row that is entirely self-consistent and wrong by a factor of three.
     Subtracting the two fields as given is what keeps that right, so this test
     dies if the selector ever reaches past `proceeds` for an amount. */
  const built = buildLots([buy("2024-01-01", 1, 100), sell("2024-02-01", 3, 400)]);
  const r = summariseDisposals([["X", built]]);

  assert.equal(r.rows[0]!.quantity, 1, "the matched quantity, not the three that were sold");
  assert.equal(r.rows[0]!.gain, 300);
  assert.equal(r.net, 300);
  /* AND THE INCOMPLETENESS IS COUNTED. The rows are right on their own; what a
     reader cannot see from them is that a sale the lots could not account for
     exists at all, so the count travels with the figure rather than waiting for
     the screen that itemises them. */
  assert.equal(r.refused.total, 1);
});

test("THE NET AND THE COUNT ARE OVER EVERY DISPOSAL, never over the page", () => {
  const five = ledger([
    disposal("2024-01-01", 10, 20), disposal("2024-02-01", 10, 20),
    disposal("2024-03-01", 10, 20), disposal("2024-04-01", 10, 20),
    disposal("2024-05-01", 10, 30),
  ]);
  const r = summariseDisposals([["X", five]], { page: 0, pageSize: 2 });

  assert.equal(r.rows.length, 2, "the client receives one page");
  assert.equal(r.total, 5, "and the record's own count beside it");
  assert.equal(r.pageCount, 3);
  assert.equal(r.net, 60, "four gains of 10 and one of 20 — the record, not the two rows shown");
  assert.equal(r.proceeds, 110);
  assert.equal(r.cost, 50);
});

test("every disposal appears on exactly one page, and none is lost between them", () => {
  /* The invariant that makes paging a window rather than a filter. An off-by-one
     in the slice drops a sale out of the app entirely, which is the failure that
     put 80% of the transaction history out of reach. */
  const rows = Array.from({ length: 7 }, (_, i) =>
    disposal(`2024-0${i + 1}-01`, 10, 10 + i));
  const seen: string[] = [];
  for (let p = 0; p < 4; p++) {
    seen.push(...summariseDisposals([["X", ledger(rows)]], { page: p, pageSize: 2 })
      .rows.map((d) => d.date));
  }
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7);
});

test("newest first, across every instrument at once", () => {
  /* One record of what selling has made, not one per security: a reader asking
     what they made on what they sold is not asking it instrument by instrument.
     Newest first because that is what every other dated table in this app does. */
  const r = summariseDisposals([
    ["A", ledger([disposal("2024-01-01", 1, 2), disposal("2026-01-01", 1, 2)])],
    ["B", ledger([disposal("2025-01-01", 1, 2)])],
  ]);
  assert.deepEqual(r.rows.map((d) => [d.date, d.securityId]), [
    ["2026-01-01", "A"], ["2025-01-01", "B"], ["2024-01-01", "A"],
  ]);
  assert.equal(r.from, "2024-01-01", "the window the record covers, oldest");
  assert.equal(r.to, "2026-01-01");
});

test("AN EMPTY RECORD IS ZERO AND SAYS SO, never NaN and never a page that does not exist", () => {
  /* A reader who has sold nothing gets a sentence, and the figures behind it
     have to survive the arithmetic: a mean over nothing, or a page count of
     zero, both render as something no format can print. */
  const r = summariseDisposals([]);
  assert.deepEqual(r.rows, []);
  assert.equal(r.total, 0);
  assert.equal(r.net, 0);
  assert.equal(r.cost, 0);
  assert.equal(r.proceeds, 0);
  assert.equal(r.pageCount, 1);
  assert.equal(r.page, 0);
  assert.equal(r.from, undefined);
  assert.equal(r.to, undefined);

  // A security that was bought and never sold is not a disposal of zero.
  const held = summariseDisposals([["X", ledger([])]]);
  assert.equal(held.total, 0);
  assert.equal(held.net, 0);
});

test("a hand-edited page lands on a real one rather than a convincing empty list", () => {
  const rows = Array.from({ length: 5 }, (_, i) => disposal(`2024-0${i + 1}-01`, 10, 20));
  const deep = summariseDisposals([["X", ledger(rows)]], { page: 999, pageSize: 2 });
  assert.equal(deep.page, 2, "clamped to the last page that exists");
  assert.equal(deep.rows.length, 1);

  const before = summariseDisposals([["X", ledger(rows)]], { page: -4, pageSize: 2 });
  assert.equal(before.page, 0);
  assert.equal(before.rows.length, 2);
});

test("an instrument with no name recorded is named by its id, never by a blank", () => {
  /* The ledgers are keyed by security id — an ISIN, or a synthetic key for a
     coin — and the name lives in another table. A row for a security that table
     has never heard of still has to identify itself, or a disposal appears in
     the total under no name at all. */
  const r = summariseDisposals(
    [["IE00B4L5Y983", ledger([disposal("2024-01-01", 1, 2)])], ["coin:BTC", ledger([disposal("2023-01-01", 1, 2)])]],
    { names: new Map([["IE00B4L5Y983", "Core MSCI World"]]) },
  );
  assert.equal(r.rows[0]!.name, "Core MSCI World");
  assert.equal(r.rows[1]!.name, "coin:BTC");
});

test("the same ledgers always summarise the same way, in any order given", () => {
  /* Derived on read and never stored, so there is no second copy to drift — but
     the ledgers arrive from a Map whose order is the insertion order of a SQL
     walk, and a summary that depended on it would report a different history
     after an unrelated index change. */
  const pair: Array<readonly [string, LotLedger]> = [
    ["A", ledger([disposal("2024-01-01", 1, 5)])],
    ["B", ledger([disposal("2024-06-01", 2, 3)])],
  ];
  const a = summariseDisposals(pair);
  const b = summariseDisposals([...pair].reverse());
  assert.deepEqual(a.rows, b.rows);
  assert.equal(a.net, b.net);

  /* TWO SALES ON ONE DATE ARE THE CASE THAT NEEDS THE TIE-BREAK, and a date is
     not a total order: `Array.prototype.sort` is stable, so without a second key
     the order of two same-day sales is the order the ledgers happened to arrive
     in — the insertion order of a SQL walk. That is invisible until a page
     boundary falls between them, at which point one sale appears on two pages
     and another on none for a reason no diff would show. */
  const sameDay: Array<readonly [string, LotLedger]> = [
    ["A", ledger([disposal("2024-01-01", 1, 5)])],
    ["B", ledger([disposal("2024-01-01", 2, 3)])],
  ];
  assert.deepEqual(
    summariseDisposals(sameDay).rows.map((d) => d.securityId),
    summariseDisposals([...sameDay].reverse()).rows.map((d) => d.securityId),
    "two same-day sales came back in the order the ledgers were given",
  );
});

test("A LOSS IS A REALISED FIGURE TOO, and it nets against the gains", () => {
  /* The word "gain" is the app's own for `proceeds − cost` whichever way it
     came out; a summary that floored at zero would report a year of selling at a
     loss as a year of making nothing. */
  const r = summariseDisposals([["X", ledger([disposal("2024-01-01", 300, 100), disposal("2024-02-01", 100, 150)])]]);
  assert.equal(r.rows.find((d) => d.date === "2024-01-01")!.gain, -200);
  assert.equal(r.net, -150);
});

/* ---------------------------------------------------------------------------
   BY CALENDAR YEAR — was a year good at disposing, or only good in aggregate.

   One rule decides every case below, and it is the one that is easy to get
   subtly wrong: THE YEARS DESCRIBE THE WHOLE RECORD AND EVERYTHING ELSE
   DESCRIBES THE SELECTION. The breakdown is a control as much as a reading, so a
   year that shrank to nothing the moment another year was picked would be a
   control that eats itself — the same argument `queryTransactions` makes for tab
   counts that ignore the other filters on purpose.

   And a calendar year is a calendar year. The app computes no tax from it, which
   is khipu-private#30's discipline for holding periods arriving one screen later: state the
   date, compute nothing from it.
--------------------------------------------------------------------------- */

test("A SALE ON NEW YEAR'S DAY IS NOT LAST YEAR'S, and the boundary is where that is decided", () => {
  const r = summariseDisposals([["X", ledger([
    disposal("2024-12-31", 100, 150),
    disposal("2025-01-01", 100, 120),
  ])]]);

  assert.deepEqual(r.years.map((y) => [y.year, y.sales, y.net]), [
    [2025, 1, 20],
    [2024, 1, 50],
  ], "the turn of the year fell in the wrong bucket");
});

test("AND IT IS THE SAME BOUNDARY IN LOS ANGELES, which is the version that gets this wrong", () => {
  /* THE FIRST VERSION OF THIS CLAIM LIVED IN A COMMENT AND NOTHING CHECKED IT.
     Swapping the grouping for `new Date(iso).getFullYear()` passed every test in
     this file on a machine in a UTC+1 zone, because that is east of UTC: a
     bare `YYYY-MM-DD` parses as UTC midnight, which is still 1 January locally.
     West of UTC it is 31 December of the year before, so the grouping would move
     a sale between years depending on where the reader is sitting — and the test
     that was supposed to guard it could not see the difference.

     Node applies a `TZ` change to `Date`s constructed after it, so the zone is
     the input here rather than the environment. Restored in a `finally`, because
     a test that leaks a timezone into its siblings is a worse bug than the one it
     is chasing.

     AND THE RESTORE HAS TO DELETE THE KEY RATHER THAN ASSIGN THE OLD VALUE. This
     shell exports no `TZ`, so `process.env.TZ = undefined` writes the STRING
     "undefined" — an invalid zone Node answers by falling back to GMT, which is
     the leak this note promised not to cause, left running for every test after
     it in this file. Written the wrong way first and caught by checking. */
  const before = process.env.TZ;
  const restore = () => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  };
  try {
    process.env.TZ = "America/Los_Angeles";
    assert.equal(new Date("2025-01-01").getFullYear(), 2024,
      "this zone no longer shifts the date, so the test below proves nothing");

    const r = summariseDisposals([["X", ledger([
      disposal("2024-12-31", 100, 150),
      disposal("2025-01-01", 100, 120),
    ])]]);
    assert.deepEqual(r.years.map((y) => y.year), [2025, 2024],
      "the year came from a clock rather than from the date's own text");
  } finally {
    restore();
  }
  assert.equal(process.env.TZ, before, "this test leaked its timezone to the ones after it");
});

test("the years sum to the record, so a breakdown cannot disagree with its own total", () => {
  const r = summariseDisposals([
    ["A", ledger([disposal("2024-03-01", 10, 25), disposal("2025-06-01", 10, 5)])],
    ["B", ledger([disposal("2025-07-01", 40, 60)])],
  ]);
  assert.equal(r.years.reduce((s, y) => s + y.net, 0), r.net);
  assert.equal(r.years.reduce((s, y) => s + y.sales, 0), r.total);
  assert.equal(r.years.reduce((s, y) => s + y.proceeds, 0), r.proceeds);
  assert.equal(r.years.reduce((s, y) => s + y.cost, 0), r.cost);
  // Newest first, like the rows and like every dated table in the app.
  assert.deepEqual(r.years.map((y) => y.year), [2025, 2024]);
});

test("A YEAR FILTER SCOPES THE FIGURES BUT NEVER THE BREAKDOWN, or the control eats itself", () => {
  const ledgers: Array<readonly [string, LotLedger]> = [
    ["A", ledger([disposal("2024-03-01", 10, 25), disposal("2025-06-01", 10, 5)])],
    ["B", ledger([disposal("2025-07-01", 40, 60)])],
  ];
  const r = summariseDisposals(ledgers, { year: 2025 });

  assert.equal(r.total, 2, "the count describes the year that was asked for");
  assert.equal(r.net, -5 + 20);
  /* ECHOED BACK, so the view states the reading it is SHOWING rather than the one
     the URL asked for. The two differ the moment a nonsense year is refused, and
     without this the screen would have to re-read the query string and could
     disagree with the figures beside it. */
  assert.equal(r.year, 2025);
  assert.equal(summariseDisposals(ledgers).year, undefined, "no filter, no claim of one");
  assert.deepEqual(r.rows.map((d) => d.date), ["2025-07-01", "2025-06-01"]);
  assert.equal(r.from, "2025-06-01", "the window covers the selection, not the record");
  assert.equal(r.to, "2025-07-01");

  /* THE BREAKDOWN IS UNCHANGED. It is the control that chose this year, so it
     has to go on offering the others — and each year's own figures stay its
     own, rather than collapsing to the selection. */
  assert.deepEqual(
    summariseDisposals(ledgers).years,
    r.years,
    "picking a year changed the years on offer",
  );
});

test("the year filter and the page compose, rather than the page being filtered", () => {
  /* THE FAILURE THIS RULES OUT is filtering a page instead of paging a filter:
     select a year, and the rows shown would be whichever members of page 1 of
     the whole record happen to fall in it — three rows on a page of fifty, with
     a count claiming more. The filter has to come first. */
  const ledgers: Array<readonly [string, LotLedger]> = [["X", ledger([
    ...Array.from({ length: 4 }, (_, i) => disposal(`2025-0${i + 1}-01`, 10, 20)),
    ...Array.from({ length: 6 }, (_, i) => disposal(`2024-0${i + 1}-01`, 10, 30)),
  ])]];

  const r = summariseDisposals(ledgers, { year: 2024, pageSize: 4 });
  assert.equal(r.total, 6, "six sales in 2024, whatever page they would land on");
  assert.equal(r.pageCount, 2);
  assert.equal(r.rows.length, 4);
  assert.ok(r.rows.every((d) => d.date.startsWith("2024")), "another year leaked onto the page");

  const second = summariseDisposals(ledgers, { year: 2024, page: 1, pageSize: 4 });
  assert.equal(second.rows.length, 2, "the last page of the FILTERED set, not of the record");
  assert.ok(second.rows.every((d) => d.date.startsWith("2024")));
});

test("a year with nothing sold in it is empty and honest, not a page of another year", () => {
  const r = summariseDisposals([["X", ledger([disposal("2025-01-01", 10, 20)])]], { year: 2019 });
  assert.deepEqual(r.rows, []);
  assert.equal(r.total, 0);
  assert.equal(r.net, 0);
  assert.equal(r.pageCount, 1);
  assert.equal(r.from, undefined);
  // The years on offer still name the year that does have sales in it.
  assert.deepEqual(r.years.map((y) => y.year), [2025]);
});

/* ---------------------------------------------------------------------------
   THE SALES THE LOTS COULD NOT EXPLAIN, named rather than counted.

   A count says something is missing. A row says WHAT — the instrument, the date,
   how much of the sale went unmatched, and the reason recorded against it — which
   is the difference between a reader who knows to go and fix an import and one
   who knows only that a number is suspect.

   AND THE LIST IS CAPPED WHILE THE COUNT IS NOT. Refusals grow with the history
   like the disposals they come from, so the summary carries every count and a
   bounded sample. The two live in one field for that reason: a bare array beside
   a bare number is two things a caller can print without noticing which is which.
--------------------------------------------------------------------------- */

const refusal = (
  date: string, quantity: number,
  kind: RefusalKind = "unmatched",
  reason = "disposal of 2 is more than the 1 on record",
): LotRefusal => ({ date, quantity, kind, reason });

test("A REFUSED SALE IS NAMED, WITH ITS UNMATCHED QUANTITY AND ITS REASON", () => {
  const r = summariseDisposals([["IE00B4L5Y983", {
    lots: [], disposals: [disposal("2025-05-01", 10, 20)],
    refusals: [refusal("2025-04-01", 1.5)],
    /* A GENERIC FIXTURE NAME, like `curve-coverage.test.ts` next door. The real
       instrument this reader holds has no business being in a test. */
  }]], { names: new Map([["IE00B4L5Y983", "A world tracker"]]) });

  assert.equal(r.refused.total, 1);
  assert.deepEqual(r.refused.shown.map((f) => [f.name, f.date, f.quantity]), [
    ["A world tracker", "2025-04-01", 1.5],
  ]);
  assert.match(r.refused.shown[0]!.reason, /more than/,
    "the reason `buildLots` recorded has to survive to the screen");
  assert.equal(r.refused.shown[0]!.securityId, "IE00B4L5Y983");
});

test("A REFUSAL KEEPS ITS KIND, because three of the four are not 'unmatched'", () => {
  /* THE SCREEN CALLED ALL FOUR "unmatched" AND THREE OF THEM ARE NOT MATCHING
     ANYTHING. `buildLots` refuses an oversold sale, an acquisition that cost
     nothing, and a unit cost that is not a number; `lotsFor` refuses a trade in a
     currency with no rate — which can be a PURCHASE. A reader told that a purchase
     is "unmatched" goes looking for a missing sale that never existed.

     The kind travels as data rather than being parsed back out of the reason,
     because a screen inferring meaning from prose breaks the next time the prose
     is improved. */
  const r = summariseDisposals([["X", {
    lots: [], disposals: [],
    refusals: [
      refusal("2025-01-01", 2, "unmatched"),
      refusal("2025-01-02", 5, "uncosted", "acquisition of 5 has no cost to spread over it"),
      refusal("2025-01-03", 4, "unpriced", "no rate for ZWL on 2025-01-03"),
    ],
  }]]);
  assert.deepEqual(r.refused.shown.map((f) => f.kind), ["unpriced", "uncosted", "unmatched"]);
});

test("and buildLots labels its own three, so nothing has to guess from the wording", () => {
  const oversold = buildLots([buy("2024-01-01", 1, 100), sell("2024-02-01", 3, 400)]);
  assert.equal(oversold.refusals[0]!.kind, "unmatched");

  const free = buildLots([{ date: "2024-01-01", quantity: 5, amount: 0 }]);
  assert.equal(free.refusals[0]!.kind, "uncosted");

  const overflow = buildLots([{ date: "2024-01-01", quantity: Number.MIN_VALUE, amount: -1e308 }]);
  assert.equal(overflow.refusals[0]!.kind, "uncosted");

  // Positive in every case, because the screen prints it next to a noun.
  for (const l of [oversold, free, overflow]) {
    for (const f of l.refusals) assert.ok(f.quantity > 0, `${f.reason} carried ${f.quantity}`);
  }
});

test("A YEAR WHOSE ONLY TRADE WAS REFUSED STILL HAS A ROW, or the count has nowhere to live", () => {
  /* THE BREAKDOWN WAS BUILT FROM THE DISPOSALS ALONE, so it accounted for none of
     the refusals the header counted. And the live case is the common one: every
     refusal in this database is a sale of something never bought, which produces
     no disposal at all — so the figure said six trades were outside it while every
     year row read clean, and a reader had no way to find which year they were in.
     A row of zeroes carrying one badge is the honest answer. */
  const r = summariseDisposals([["X", {
    lots: [],
    disposals: [disposal("2024-05-01", 10, 20)],
    refusals: [refusal("2019-03-01", 2)],
  }]]);

  assert.deepEqual(r.years.map((y) => [y.year, y.sales, y.refused]), [
    [2024, 1, 0],
    [2019, 0, 1],
  ]);
  assert.equal(r.years.reduce((s, y) => s + y.refused, 0), r.refused.total,
    "the breakdown has to account for every refusal the header counts");
  // A year that matched nothing reports no money rather than NaN.
  const ghost = r.years.find((y) => y.year === 2019)!;
  assert.deepEqual([ghost.net, ghost.cost, ghost.proceeds], [0, 0, 0]);
});

test("the sample is bounded and says how much it is a sample of", () => {
  /* A list that quietly stopped at twenty-five would be a window reading as a
     total — the defect that put 80% of the transaction history out of reach,
     arriving in a warning instead of a table. */
  const many = Array.from({ length: REFUSALS_SHOWN + 9 }, (_, i) =>
    refusal(`2025-01-${String(i + 1).padStart(2, "0")}`, 1));
  const r = summariseDisposals([["X", { lots: [], disposals: [], refusals: many }]]);

  assert.equal(r.refused.total, REFUSALS_SHOWN + 9, "the count is every one of them");
  assert.equal(r.refused.shown.length, REFUSALS_SHOWN, "the sample is bounded");
});

test("REFUSED TRADES ARE SORTED BEFORE THEY ARE CUT, so the sample is the newest ones", () => {
  /* THE FIRST VERSION OF THIS TEST COULD NOT FAIL FOR THE REASON IT NAMED. It used
     three refusals — fewer than the cap — so slicing before sorting was
     indistinguishable from sorting before slicing, and the field's own promise
     ("the newest, up to 25") went unchecked. So: more than the cap, with the
     newest deliberately LAST in the input, which is the order a SQL walk would
     hand them over in. Slice first and every one of these is missed. */
  const oldest = Array.from({ length: REFUSALS_SHOWN + 5 }, (_, i) =>
    refusal(`2019-01-${String(i + 1).padStart(2, "0")}`, 1));
  const newest = refusal("2026-06-01", 9);
  const r = summariseDisposals([["X", {
    lots: [], disposals: [], refusals: [...oldest, newest],
  }]]);

  assert.equal(r.refused.shown.length, REFUSALS_SHOWN);
  assert.equal(r.refused.shown[0]!.date, "2026-06-01",
    "the newest refusal was cut off by the cap before the sort could reach it");
  assert.equal(r.refused.total, REFUSALS_SHOWN + 6);
  // And descending throughout, not merely at the head.
  const dates = r.refused.shown.map((f) => f.date);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test("A YEAR CARRIES ITS OWN UNMATCHED COUNT, beside the figure it affects", () => {
  /* Without this the breakdown says 2021 lost money and stays silent about the
     two sales it could not account for, which is a figure resting on a gap the
     reader cannot see from the row it is on. */
  const r = summariseDisposals([["X", {
    lots: [],
    disposals: [disposal("2021-03-01", 10, 5), disposal("2024-03-01", 10, 20)],
    refusals: [refusal("2021-04-01", 1), refusal("2021-06-01", 2)],
  }]]);

  // A year whose sales are all accounted for says zero rather than nothing.
  assert.deepEqual(r.years.map((y) => [y.year, y.refused]), [[2024, 0], [2021, 2]]);

  /* AND EACH YEAR KEEPS ITS OWN COUNT WHILE ANOTHER YEAR IS SELECTED, which is
     the interaction of the two rules rather than either of them: the breakdown
     describes the record, so 2021 goes on reporting its two unmatched sales while
     the reader is looking at 2024. The count is taken before the filter is
     applied, one line above a `continue` that would otherwise swallow it. */
  const filtered = summariseDisposals([["X", {
    lots: [],
    disposals: [disposal("2021-03-01", 10, 5), disposal("2024-03-01", 10, 20)],
    refusals: [refusal("2021-04-01", 1), refusal("2021-06-01", 2)],
  }]], { year: 2024 });
  assert.deepEqual(filtered.years.map((y) => [y.year, y.refused]), [[2024, 0], [2021, 2]]);
  assert.equal(filtered.refused.total, 0, "and the SELECTION's own count is 2024's, which is none");
});

test("A REFUSAL COUNT FOLLOWS THE YEAR IT IS ABOUT", () => {
  /* The sentence beside the figures says how much is outside them. Under a year
     filter it has to mean that year, or a reader looking at 2025 is told about
     something that happened in 2021 with nothing saying so. */
  const withRefusals: LotLedger = {
    lots: [], disposals: [disposal("2025-05-01", 10, 20)],
    refusals: [refusal("2021-04-01", 1), refusal("2025-04-01", 1)],
  };
  assert.equal(summariseDisposals([["X", withRefusals]]).refused.total, 2, "the record's own count");
  assert.equal(summariseDisposals([["X", withRefusals]], { year: 2025 }).refused.total, 1);
  assert.equal(summariseDisposals([["X", withRefusals]], { year: 2019 }).refused.total, 0);
});

test("THE WINDOW IS VALIDATED RATHER THAN TRUSTED, because it comes from a URL", () => {
  /* `?size=1000000` is a way to ask the browser to render the whole record, and
     `?page=abc` is a page that does not exist. Both arrive from the same place
     as a legitimate one — the reader's address bar — so the parser offers only
     what the control itself offers, which is the rule `page-size.ts` exists for:
     a size the picker offers and the derivation refuses is a control that lies. */
  assert.deepEqual(parseDisposalWindow({}), { page: 0, pageSize: DEFAULT_PAGE_SIZE });
  assert.deepEqual(parseDisposalWindow({ page: "3", size: String(PAGE_SIZES[0]) }),
    { page: 3, pageSize: PAGE_SIZES[0]! });
  assert.deepEqual(parseDisposalWindow({ page: "abc" }), { page: 0, pageSize: DEFAULT_PAGE_SIZE });
  assert.deepEqual(parseDisposalWindow({ page: "-2" }), { page: 0, pageSize: DEFAULT_PAGE_SIZE });
  assert.deepEqual(parseDisposalWindow({ page: "1.5" }), { page: 0, pageSize: DEFAULT_PAGE_SIZE });
  assert.deepEqual(parseDisposalWindow({ size: "1000000" }), { page: 0, pageSize: DEFAULT_PAGE_SIZE });
  // Next hands a repeated parameter through as an array; the first one wins.
  assert.deepEqual(parseDisposalWindow({ page: ["2", "9"] }), { page: 2, pageSize: DEFAULT_PAGE_SIZE });

  /* A YEAR IS FOUR DIGITS OR IT IS NOTHING. `?year=2024` is a reading; `?year=0`
     and `?year=twenty` are not, and neither is a year no calendar has. Absent
     rather than clamped, because there is no nearest sensible year to fall back
     to — the honest answer to a nonsense year is the whole record. */
  assert.equal(parseDisposalWindow({}).year, undefined);
  assert.equal(parseDisposalWindow({ year: "2024" }).year, 2024);
  assert.equal(parseDisposalWindow({ year: "twenty" }).year, undefined);
  assert.equal(parseDisposalWindow({ year: "0" }).year, undefined);
  assert.equal(parseDisposalWindow({ year: "24" }).year, undefined);
  assert.equal(parseDisposalWindow({ year: "12345" }).year, undefined);
  assert.equal(parseDisposalWindow({ year: "2024.5" }).year, undefined);
});
