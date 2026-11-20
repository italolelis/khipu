import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { globalScope, scopeFor } from "@/lib/scope";
import {
  convert, loadFxRates, rateOn, toBaseSql, unconvertibleSql,
} from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   test-pg: sqlite-only because the subject IS the SQLite rendering. `toBaseSql`
   and `unconvertibleSql` generate a SQL fragment used by
   `src/storage/sqlite/sql/monthly-spend.sql` and nowhere else, and
   `src/storage/postgres/reporting.ts` states outright that its copy of that
   query is "not a transliteration" — so there is no Postgres rendering of these
   two functions to run this against. The Postgres side of the FIGURES is
   covered by "THE BUDGET FIGURES ARE THE SAME NUMBERS ON BOTH ADAPTERS,
   converted and grouped" in `src/storage/__tests__/store-parity.test.ts`, which
   drives the Postgres conversion path end to end on whichever adapter is
   configured.

   Two renderings of one conversion, held together.

   khipu-private#149 MADE THAT DECLARATION EXPLICIT AND GAVE THIS FILE ITS OWN HANDLE. Every
   fixture here moved onto the port — the user through `users.ensure`, the rates
   through `shared.fx.record` — and then the helpers below could not, because
   they are not fixtures: they execute the generated fragment and read back what
   it computed, which is the only way to check what a generated fragment
   computes. There is no port method for "run this literal expression", and
   `src/domain/store.ts` is explicit that a method whose only caller is a test is
   a method nothing verifies. So the raw connection is OPENED HERE rather than
   borrowed from a scope: after khipu-private#149 a `Scope` carries no database client, and a
   file that genuinely needs one has to say so in its own imports where a reader
   can see it.

   WHY THERE ARE TWO. The rollup behind Cashflow, Budget and the run rate
   aggregates in SQLite, and it summed raw amounts: R$10,000 of Brazilian
   investing arrived in a euro Sankey as €10,000, five times too big, on the
   largest chart in the app. Converting per row in JS would mean rebuilding the
   category and bucket rules outside the query that owns them — two
   implementations of what counts as "Fixed" is a worse duplication than two
   implementations of a rate lookup. So the rate lookup exists twice, and THIS
   FILE IS THE PRICE OF THAT.

   IT ASSERTS AGREEMENT, NOT CORRECTNESS. `convert` is tested on its own terms in
   `currency.test.ts`; what can go wrong here is drift — a fix applied to one
   rendering and not the other, which would be invisible because both keep
   returning plausible numbers. Every case below runs both and compares.

   THE PIVOT DIRECTION IS THE THING THAT DRIFTS. Rates are units-of-X per euro, so
   converting INTO euros divides and converting out multiplies; getting it
   backwards on a rate near 1 looks almost right and on a rate near 6 does not.
--------------------------------------------------------------------------- */

/**
 * The test database, opened directly. khipu-private#149.
 *
 * `KHIPU_DB` IS READ RATHER THAN DEFAULTED, and the missing-variable case is a
 * throw rather than a fallback. `src/db/index.ts` used to carry the guard that
 * refuses to open `data/khipu.db` from a test run — it is one person's real
 * financial history, and it has been written to twice by a test that reached the
 * default path. A file opening its own connection inherits that responsibility
 * along with the handle, and the honest version of it here is to refuse to guess
 * a path at all.
 */
const sqlite = new Database(
  process.env.KHIPU_DB
  ?? (() => { throw new Error("KHIPU_DB is unset — run `npm run test:unit`"); })(),
);

/* khipu-private#149: THE ONLY FIXTURE MOVE THIS FILE NEEDS, and it is unread by the rest of
   it — no assertion below ever looks the user up. `ensure` through the port is
   the like-for-like replacement for the raw insert, kept rather than deleted so
   the fixture stays exactly what it was. */
const USER = "e9017600-7777-4777-8777-777777777777";
await scopeFor(USER).store.users.ensure({ email: "fxsql@example.invalid" });

/* XOF AND XPF, WHICH NO OTHER SUITE HAS CLAIMED AND WHICH ISO KNOWS.

   BOTH PROPERTIES ARE LOAD-BEARING. `toBaseSql` checks the BASE currency against
   ISO before inlining it, so the reserved testing codes are unusable on that side
   — the first draft used XAU and XPT and every into-a-non-euro-base case threw
   rather than converting. `fx_rates` is global to the
   shared test database, so a code another file also plants is a rate whichever
   suite ran first silently wins — see the header of `equity-aggregate.test.ts`
   for the payout total that broke that way.

   khipu-private#149: `shared.fx.record` REPLACES `db.insert(s.fxRates)`, the port's write
   for the same table — see `src/domain/global.ts` § Fx.record for why it
   replaces on conflict rather than ignoring, which is what the raw
   `onConflictDoNothing` stood in for here. */
await globalScope().shared.fx.record([
  { quote: "XOF", date: "2024-01-01", rate: 6 },
  { quote: "XOF", date: "2025-06-01", rate: 5 },
  { quote: "XPF", date: "2024-01-01", rate: 0.8 },
]);

/**
 * The rate table the JS rendering reads, loaded ONCE for the whole file.
 *
 * Loaded from the same database the SQL rendering queries, and that is the
 * point of this file: two renderings of one rule, over one set of rates. A
 * hand-built table here would compare the SQL against rates the SQL cannot
 * see, which would not be a drift test at all.
 *
 * AFTER THE INSERTS ABOVE, NOT BEFORE. The table is a snapshot now rather than
 * a lookup per call, so a load hoisted above the fixture would miss it — and
 * every case below would be asserted against an empty table and agree with
 * nothing.
 */
const RATES = (await loadFxRates(globalScope()));

/**
 * Run the SQL rendering over one literal row.
 *
 * THE RAW CONNECTION, AND IT CANNOT MOVE. This is not a fixture that happens to
 * be expressed in SQL — it IS the thing under test, and the header says why the
 * file declares itself SQLite-only over it.
 */
function viaSql(amount: number, currency: string, date: string, base: string): number | null {
  const expr = toBaseSql({ amount: "r.amount", currency: "r.currency", date: "r.date", base });
  const row = sqlite.prepare(
    `SELECT ${expr} AS out FROM (SELECT ? AS amount, ? AS currency, ? AS date) r`,
  ).get(amount, currency, date) as { out: number | null };
  return row.out;
}

const CASES: Array<[number, string, string, string]> = [
  // The overwhelming majority: already in the reader's currency.
  [100, "EUR", "2025-01-01", "EUR"],
  // Into the pivot, which divides.
  [1_200, "XOF", "2025-01-01", "EUR"],
  [1_200, "XOF", "2025-07-01", "EUR"],
  // The rate on or BEFORE the date, never the next one along.
  [1_200, "XOF", "2024-06-15", "EUR"],
  // Out of the pivot, which multiplies.
  [100, "EUR", "2025-01-01", "XOF"],
  // Neither side is the pivot, so it goes through EUR both ways.
  [600, "XOF", "2025-01-01", "XPF"],
  // Negative, because every amount in the rollup's spending query is one.
  [-450.75, "XOF", "2025-01-01", "EUR"],
  [0, "XOF", "2025-01-01", "EUR"],
];

for (const [amount, from, date, base] of CASES) {
  test(`SQL and JS agree: ${amount} ${from} → ${base} on ${date}`, () => {
    const js = convert(amount, from, base, date, RATES);
    const sql = viaSql(amount, from, date, base);
    assert.notEqual(js, null, "the fixture should be convertible");
    assert.ok(Math.abs(sql! - js!) < 1e-9,
      `SQL said ${sql}, JS said ${js} — the two renderings have drifted`);
  });
}

test("AN ALIAS IS THE SAME CURRENCY IN BOTH RENDERINGS", () => {
  /* GBp is London quoting pence and USDT stands in for USD. The alias table is
     shared source rendered into SQL rather than retyped, and this is what proves
     the rendering works — a CASE that missed an entry would leave the code
     unmatched by any rate and convert to nothing at all. */
  for (const [alias, real] of [["USDT", "USD"], ["USDC", "USD"]] as const) {
    assert.equal(
      viaSql(100, alias, "2025-01-01", "EUR"),
      viaSql(100, real, "2025-01-01", "EUR"),
      `${alias} did not resolve to ${real} in SQL`,
    );
  }
});

test("THE ALIAS OF THE BASE CURRENCY IS ALSO ITSELF", () => {
  /* Converting XOF into USDT is converting it into USD, and the short-circuit
     that skips the rate table when the two match has to see through the alias on
     BOTH sides or it takes the long way round and disagrees with `convert`. */
  const js = convert(600, "USD", "USDT", "2025-01-01", RATES);
  assert.equal(viaSql(600, "USD", "2025-01-01", "USDT"), js);
});

test("NO RATE IS NULL, NOT THE AMOUNT BACK", () => {
  /* The distinction the whole FX module turns on. A caller handed its input back
     has no way to know anything was wrong; SUM over NULL at least leaves a hole
     something can count. XPF has a rate from 2024, so a date before it has none. */
  assert.equal(convert(100, "XPF", "EUR", "2020-01-01", RATES), null);
  assert.equal(viaSql(100, "XPF", "2020-01-01", "EUR"), null);
});

test("…and the hole is countable, which is why it is not enough to return null", () => {
  const args = { amount: "r.amount", currency: "r.currency", date: "r.date", base: "EUR" };
  const flag = (currency: string, date: string) => (sqlite.prepare(
    `SELECT ${unconvertibleSql(args)} AS lost FROM (SELECT 100 AS amount, ? AS currency, ? AS date) r`,
  ).get(currency, date) as { lost: number }).lost;

  assert.equal(flag("XPF", "2020-01-01"), 1, "before any rate exists");
  assert.equal(flag("XPF", "2025-01-01"), 0, "after one does");
  assert.equal(flag("EUR", "2020-01-01"), 0, "the base currency never needs one");
});

test("A BASE THAT IS NOT A CURRENCY IS A THROW, NOT A QUERY", () => {
  /* It is inlined rather than bound — the expression names it up to three times
     and better-sqlite3 will not mix named parameters with positional ones — and
     it comes off a profile the reader can type into. */
  for (const bad of ["'; DROP TABLE transactions; --", "", "EURO", "e"]) {
    assert.throws(() => toBaseSql({
      amount: "1", currency: "'EUR'", date: "'2025-01-01'", base: bad,
    }), /not a currency code/, `${JSON.stringify(bad)} reached the query`);
  }
});

/* ======================================================================
   THE RETIRED RATE LOOKUP, MOVED HERE BY khipu-private#149. See the test's own comment.
====================================================================== */

test("THE LOADED TABLE ANSWERS EXACTLY WHAT THE RETIRED QUERY ANSWERED", async () => {
  /* THE DIFFERENTIAL TEST, and the reason it is worth the lines: `rateOn` used
     to be one SQL statement per conversion —

         SELECT rate FROM fx_rates WHERE quote = ? AND date <= ?
          ORDER BY date DESC LIMIT 1

     — and it is now a binary search over a table read in one pass. Those are
     two implementations of one rule, so this runs the retired statement over
     every rate in the database and over the gaps between them, and requires
     the new one to agree. Nothing else here would catch an off-by-one at a
     series boundary, which is precisely where a backwards walk breaks.

     THE SQL IS THE RETIRED ONE VERBATIM; THE GUARD AROUND IT IS NOT, and the
     difference is worth naming rather than leaving for a reader to notice.
     `asRetired` re-applies the same zero-and-non-finite refusal the new
     `rateOn` applies, because that half of the old function was JavaScript and
     not SQL — so a zero-rate row is the one case these two renderings cannot
     structurally disagree about. It is covered instead by the test above, over
     a table built by hand, where a zero can actually be planted.

     OVER WHATEVER IS IN THE TABLE, which is at least this file's own seven rows
     and rather more in a full run, because `fx_rates` is global to the shared
     test database. That makes the test stronger the more the suite plants and
     never weaker, which is the right direction for a check of this kind. */
  /* khipu-private#149 MOVED THIS TEST HERE, OUT OF `currency.test.ts`, and the move is the
     point rather than tidying. The retired query is the THING UNDER TEST — the
     SQL statement `rateOn` used to run, executed exactly as written, so a
     byte-identical rendering is compared against the new pure lookup. That
     makes it SQLite-only in substance and not merely in spelling, and it was
     the single assertion keeping an otherwise dual-adapter file off Postgres.
     A file is the unit a declaration applies to, so the assertion moved to the
     file that is already declared rather than the declaration spreading to the
     file that did not need it. */
  const table = (await loadFxRates(globalScope()));
  const old = sqlite.prepare(
    "SELECT rate FROM fx_rates WHERE quote = ? AND date <= ? ORDER BY date DESC LIMIT 1",
  );
  const asRetired = (quote: string, date: string) => {
    const row = old.get(quote, date) as { rate: number } | undefined;
    return row?.rate && Number.isFinite(row.rate) ? row.rate : null;
  };

  /* THE ROWS TO WALK COME OFF THE PORT, NOT A SECOND RAW QUERY — this half is
     an ordinary read and `shared.fx.rates()` already answers it; only the
     RETIRED STATEMENT ABOVE has to stay raw. */
  const rows = await globalScope().shared.fx.rates();
  assert.ok(rows.length >= 7, `only ${rows.length} rates to compare — this would prove little`);

  let compared = 0;
  for (const { quote, date } of rows) {
    // The row's own date, the day before it, and the day after: on, just before
    // and just after every boundary the walk has to land on correctly.
    for (const d of [date, shift(date, -1), shift(date, 1)]) {
      assert.equal(rateOn(table, quote, d), asRetired(quote, d),
        `${quote} on ${d}: the loaded table and the retired query disagree`);
      compared++;
    }
  }
  assert.ok(compared >= 21, `only ${compared} comparisons ran`);

  // A currency nothing has ever published, asked both ways.
  assert.equal(rateOn(table, "ZWL", "2025-06-30"), asRetired("ZWL", "2025-06-30"));
});

/** A date, shifted by whole days. */
function shift(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}
