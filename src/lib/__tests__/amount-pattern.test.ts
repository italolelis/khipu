import assert from "node:assert/strict";
import { test } from "node:test";
import { amountPattern, money, signed } from "@/lib/format";

/* ---------------------------------------------------------------------------
   What counts as a currency amount in text, for privacy mode (khipu-private#369).

   THE PATTERN IS THE GATE'S EYES. `WithAmounts` splits a sentence on it, and
   both privacy checks — the view-level one in `views/__tests__/render.ts` and
   the browser sweep — fail on any match left outside a `<Money>` marker. So a
   form it misses is an amount that leaks with privacy on and a check that
   cannot see it; a form it over-matches is a date, a percentage or a count
   blurred for nothing, or a check that fails on a page that is fine.

   LITERALS, NOT RECOMPUTED. Every expected value below is typed out, so the
   test cannot agree with the pattern by construction. The one sweep over every
   currency is the exception and says why.
--------------------------------------------------------------------------- */

const whole = (s: string) => s.match(amountPattern())?.[1];

test("EVERY SHAPE THE FORMATTERS WRITE is matched whole, sign and code included", () => {
  for (const s of [
    "€1,234", "€1,234.56", "€0", "$5", "£12", "¥1,235", "₹1,234", "CA$1,234", "R$12",
    // Intl puts the minus BEFORE the symbol; `signed()` writes its own + and U+2212.
    "-€1,234", "+€1,234", "−€1,234.50",
    // A code where en-US has no symbol, joined by a no-break space.
    "CHF\u00a01,234", "PLN\u00a01,234.50", "FCFA\u00a01,235",
    // The same with an ordinary space, as prose or a model writes it.
    "EUR 50,000", "USD 12",
    // The symbol after, as a reader in much of Europe writes it.
    "1,234 €", "1.234,56 €", "1,234 EUR", "-5 €",
    // Compact, as `moneyCompact` writes it.
    "€1.2K", "$1.4M",
  ]) assert.equal(whole(s), s, `did not match ${JSON.stringify(s)} whole`);
});

test("INSIDE A SENTENCE only the amount is taken, never its neighbours", () => {
  assert.equal(whole("needs €400 a month to close the gap"), "€400");
  assert.equal(whole("Move EUR 50,000 of idle cash"), "EUR 50,000");
  assert.equal(whole("down −€1,200, past year"), "−€1,200");
  assert.equal(whole("€1,234, which is"), "€1,234");
  assert.equal(whole("costs €40."), "€40");
  /* A DATE BEFORE A PREFIXED AMOUNT is not an amount with its symbol after: the
     first draft read "2026-10-29 €40" as "29 €" and left the 40 behind. */
  assert.equal(whole("decide by 2026-10-29 €40 more"), "€40");
});

test("AS A MODEL WRITES IT: ranges, magnitudes and space-grouped thousands, taken whole", () => {
  /* The advice on Insights is a model's prose, and it does not write the way
     `money()` does. Each of these left a figure readable with privacy on: the
     marker took "€12" and left "–15k" beside it, or took "000 €" and left the
     "12". A magnitude outside the marker ("€1.2" then " million") hides the
     digits but still says how big. */
  for (const s of [
    "€12k", "€12K", "EUR 12k", "€1.2m", "€1.2 million", "USD 1.5bn", "€3 thousand",
    "€12–15k", "€12-15k", "€45,000–€50,000", "€10 to €20", "€1.2–1.5 million",
    "10–15 €", "12 000 €", "€12 000", "1\u00a0234\u00a0567,89 €", "12 000–15 000 EUR",
  ]) assert.equal(whole(s), s, `did not match ${JSON.stringify(s)} whole`);
  assert.equal(whole("keep about €12–15k liquid"), "€12–15k");
  assert.equal(whole("roughly €3k a year"), "€3k");
  assert.equal(whole("€300/mo"), "€300");
  // A year after a space is not a thousands group, and a date range is not a range.
  assert.equal(whole("€40 2026 budget"), "€40");
  assert.equal(whole("by 2026-10-29 €40 more"), "€40");
  assert.equal(whole("€40 more in 12 months"), "€40");
});

test("NOT A DATE, A PERCENTAGE, A COUNT OR A QUANTITY", () => {
  for (const s of [
    "2026-08-15", "15.08.2026", "08/15/2026", "15 Aug 2026", "Aug 2026", "May–Jul 2026",
    "25%", "0.01%", "+3.4%", "12 holdings", "3 of 7", "1,234", "12,400 units",
    "0.00456422 BTC", "day 15 of 31", "75 points", "ETF 5", "S&P 500", "Q3 2026", "x2",
    "All 4 on Insights", "12 000 units", "3k steps", "10–15 holdings", "12 to 15",
  ]) assert.equal(whole(s), undefined, `matched ${JSON.stringify(s)}, which is not an amount`);
});

test("EVERY CURRENCY THIS RUNTIME CAN FORMAT is matched as `money()` and `signed()` write it", () => {
  /* THE ONE PLACE THE EXPECTATION COMES FROM THE FORMATTER, on purpose: the
     claim is that no currency the app can print escapes the pattern, and the
     list of those is the runtime's, not one typed here. The literals above pin
     the shapes; this pins the coverage. */
  for (const c of Intl.supportedValuesOf("currency")) {
    for (const s of [money(1234.5, c), money(-1234.5, c, { decimals: true }), signed(-12, c), signed(12, c)]) {
      assert.equal(whole(s), s, `${c}: did not match ${JSON.stringify(s)} whole`);
    }
  }
});
