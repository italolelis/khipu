import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, reading } from "@/views/__tests__/render";

mockNavigation("/import");

const { ImportHistory } = await import("@/components/import/ImportHistory");

/* ---------------------------------------------------------------------------
   Where a reader meets the warning, weeks after the import.

   STORING IT IS NOT ENOUGH AND THE HISTORY OF THIS BUG IS THE PROOF. The
   sentence naming the transaction types Trade Republic could not classify was
   displayed, in full, in the app — for as long as a toast lasts. Putting the
   same sentence behind a disclosure chevron in a table of fifty runs would be
   the same outcome reached more slowly.

   So the claim under test is where the text is, not that it exists: a warning
   worth acting on prints in the row, and the ones that repeat every run are
   counted rather than printed, so they cannot crowd it out.
--------------------------------------------------------------------------- */

const UNRECOGNISED =
  "Unrecognised types: TAX_EXCHANGE (2×), FREE_DELIVERY (3×) — imported but not classified.";
const RECONSTRUCTED = "9 positions reconstructed from trade history.";

const run = (over: Partial<Parameters<typeof ImportHistory>[0]["runs"][number]> = {}) => ({
  id: 1, ranAt: 1_700_000_000, source: "traderepublic", fileName: "export.csv",
  rowsInserted: 412, periodFrom: "2020-02-27", periodTo: "2026-08-03",
  note: "3 internal, 9 uncategorised",
  warnings: [] as Array<{ text: string; grade: "check" | "routine" }>,
  ...over,
});

const draw = (runs: Array<ReturnType<typeof run>>) =>
  render(<ImportHistory runs={runs} />);

test("A WARNING WORTH ACTING ON IS PRINTED IN THE ROW, not hidden behind the chevron", () => {
  const html = draw([run({
    warnings: [
      { text: UNRECOGNISED, grade: "check" },
      { text: RECONSTRUCTED, grade: "routine" },
    ],
  })]);
  assert.ok(reading(html).includes(UNRECOGNISED),
    "the sentence that says the data may be wrong is not on the screen");
});

test("the ones that repeat every import are counted, so they cannot crowd it out", () => {
  const html = draw([run({
    warnings: [
      { text: RECONSTRUCTED, grade: "routine" },
      { text: "412 rows read.", grade: "routine" },
    ],
  })]);
  const text = reading(html);
  assert.ok(text.includes("2 routine"), "a routine-only run should report a count");
  assert.ok(!text.includes(RECONSTRUCTED),
    "a routine warning printed in the row is what buries the one that matters");
});

test("a run that raised nothing says so, rather than leaving the cell blank", () => {
  assert.ok(reading(draw([run()])).includes("None"));
});

test("EVERY WARNING STAYS REACHABLE — the disclosure names the run it belongs to", () => {
  /* The routine ones are records too. They are one click away rather than
     absent, and the button says which import it opens: "Expand" tells a screen
     reader nothing about what is behind it. */
  const html = draw([run({ warnings: [{ text: RECONSTRUCTED, grade: "routine" }] })]);
  assert.match(html, /aria-label="Warnings from the traderepublic import of [^"]+"/);
});

test("a run with no warnings says that in its disclosure too", () => {
  assert.match(draw([run()]), /aria-label="The traderepublic import of [^"]+ raised no warnings"/);
});

test("the filter box searches warning text, so a type can be found by name", () => {
  /* THE QUESTION THIS TABLE HAS TO ANSWER IS ASKED MONTHS LATER — "did anything
     ever complain about FREE_DELIVERY?" — and it is asked of fifty runs across
     six sources. Searching only the source name cannot answer it. */
  const html = draw([run({ warnings: [{ text: UNRECOGNISED, grade: "check" }] })]);
  assert.ok(html.includes("Filter by source or warning"));
});

test("A RUN IS DATED IN THE READER'S DATE FORMAT, NOT A SEPARATE LOCALE", async () => {
  const { DateFormatProvider } = await import("@/components/ui/date-text");
  const html = render(
    <DateFormatProvider value="dmy-dot"><ImportHistory runs={[run()]} /></DateFormatProvider>,
  );
  // 1_700_000_000 is 2023-11-14 in UTC and in every zone within a day of it.
  assert.match(html, /1[345]\.11\.2023<\/time> \d\d:\d\d/);
});
