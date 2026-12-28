import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count, FORBIDDEN, mockNavigation, pageContract, privacyContract, render, reading as innerText, text } from "./render";

mockNavigation("/import");

const { Import } = await import("@/views/Import");
const { hintSource } = await import("@/components/import/ImportFile");
import type { FileSource } from "@/components/import/ImportFile";
import type { ImportReading } from "@/lib/imports";

/* ---------------------------------------------------------------------------
   What the Import route renders, in both of its states.

   THE EMPTY STATE IS THE ONE THAT MATTERS HERE, and it is the one a database
   cannot arrange: this route reports on a table that is never empty on the
   owner's machine and always empty on CI, so before fixtures neither run could
   see the other's page. A first run has to read as "0 · none yet" rather than as
   a broken route — khipu-private#107's own acceptance criterion — and that is now one line of
   props.

   COPY IS NOT PINNED SENTENCE BY SENTENCE. khipu-private#103's testing decisions are explicit
   that a test which pins a sentence makes rewording a failure, and rewording is
   the point of this work. What is asserted is what a reader can observe: a
   figure, a reason, a named empty state, a warning worth checking being
   distinguishable from a routine one.
--------------------------------------------------------------------------- */

const SOURCES: FileSource[] = [
  { id: "ing", name: "ING (DE)", kind: "csv", formats: ["csv"], setupHint: "ing.de → Banking → Umsätze → CSV." },
  { id: "nubank", name: "Nubank", kind: "csv", formats: ["csv", "ofx"], setupHint: "In the app: Exportar extrato → upload the OFX." },
  { id: "amex", name: "American Express", kind: "csv", formats: ["csv"], setupHint: "americanexpress.com → Umsätze → CSV." },
];

const CHECK = "Unrecognised types: TAX_EXCHANGE (2×) — imported but not classified.";
const ROUTINE = "412 rows read.";

const run = (over: Partial<ImportReading["runs"][number]> = {}): ImportReading["runs"][number] => ({
  id: 1, ranAt: 1_700_000_000, source: "ing", fileName: "umsatz.csv",
  rowsInserted: 12, periodFrom: "2026-01-01", periodTo: "2026-01-31",
  note: "0 internal, 3 uncategorised", warnings: [],
  ...over,
});

const populated = (over: Partial<ImportReading> = {}): ImportReading => ({
  runs: [run()], statements: 4, lastStatement: 1_700_000_000, needChecking: 0, ...over,
});

/** A first run: no Statement, no history, and nothing withheld. */
const first = (): ImportReading =>
  ({ runs: [], statements: 0, lastStatement: null, needChecking: 0 });

const draw = (r: ImportReading) =>
  render(<Import reading={r} sources={SOURCES} />);

test("THE PAGE CONTRACT: populated and empty alike", () => {
  /* New route, so it goes through the contract from its first commit — Settings
     spent a year as the one route nothing could see, and khipu-private#103 says a new page
     must not start life the same way. */
  pageContract(draw(populated()), "/import");
  pageContract(draw(first()), "/import, nothing imported");
  assert.equal(count(draw(populated()), "h1"), 1);
});

test("A FIRST RUN READS AS ZERO WITH A REASON, NOT AS A BROKEN ROUTE", () => {
  const html = draw(first());

  /* The hero's own slot, so this cannot be satisfied by a zero somewhere else on
     the page — the history's row counts are zeroes too. */
  assert.match(html, /data-slot="hero-value"[^>]*>0</);
  assert.match(text(html), /none yet/);
  /* AND NOT A DASH. Nothing here is unknown: the answer is none. `pageContract`
     would already fail an unmarked dash, so this asserts the other half — that
     the figure was not withheld at all. */
  assert.doesNotMatch(html, /data-withheld/);
});

test("no state of this view renders NaN, Infinity or undefined", () => {
  assert.doesNotMatch(draw(populated()), FORBIDDEN);
  assert.doesNotMatch(draw(first()), FORBIDDEN);
  assert.doesNotMatch(
    draw(populated({ runs: [run({ rowsInserted: null, periodFrom: null, periodTo: null, note: null, fileName: null })] })),
    FORBIDDEN,
  );
});

test("THE HISTORY READING NAMES ITS OWN EMPTY STATE, rather than falling through to a generic one", () => {
  const words = text(draw(first()));

  /* The claim is that the reading says what would fill it — the act, on this
     route — not that it says any particular sentence. */
  assert.match(words, /statement/i, "the empty reading does not name what it is empty of");
  assert.match(words, /import\b[^.]*\babove/i, "nothing points at the upload that would fill it");
});

test("A WARNING WORTH CHECKING IS DISTINGUISHABLE FROM A ROUTINE ONE", () => {
  /* Both grades are stored against the run and both are records. The one that
     says the figures may be wrong prints in the row; the ones that repeat every
     import are counted, because a routine warning printed in full is what buried
     the important one for two years. */
  const html = draw(populated({
    runs: [run({ warnings: [{ text: CHECK, grade: "check" }, { text: ROUTINE, grade: "routine" }] })],
    needChecking: 1,
  }));
  const words = innerText(html);

  assert.ok(words.includes(CHECK), "the sentence that says the data may be wrong is not on screen");
  assert.ok(!words.includes(ROUTINE), "a routine warning in the row is what buries the one that matters");
  // And the count is on the tile, so it is visible before the table is read.
  assert.match(words, /Worth checking\n1\b/);
});

test("a run that raised nothing says so on the tile as a zero, not as a dash", () => {
  const html = draw(populated({ runs: [run()], needChecking: 0 }));

  assert.match(innerText(html), /Worth checking\n0\b/);
  assert.doesNotMatch(html, /data-withheld/);
});

test("THE SETUP HINT IS FOR ONE INSTITUTION, AND NONE BEFORE ONE IS KNOWN", () => {
  /* WITH NOTHING DROPPED AND NOTHING CHOSEN, NO HINT. That is the state a static
     render is in, so it is asserted against the markup: five sets of export
     instructions on screen at once is the generic paragraph again, longer. */
  const html = text(draw(first()));
  for (const s of SOURCES) {
    assert.ok(!html.includes(s.setupHint), `${s.id}'s instructions are on screen unasked`);
  }
  // The institutions are still offered by name — the question is on screen even
  // though its answer is not.
  assert.ok(html.includes("ING (DE)") && html.includes("Nubank"));
});

test("…and the institution chosen by hand is the one whose instructions render", () => {
  /* THROUGH THE CHOOSER, BECAUSE THE CHOICE IS CLIENT STATE. `forced` and the
     detected adapter both live in `useState`, which server-rendered markup cannot
     reach — so the decision is a pure function and the render is one `&&` over
     its result. The type is what forbids two hints; these are the cases. */
  assert.equal(hintSource(SOURCES, null, "nubank")?.setupHint, SOURCES[1].setupHint);
  assert.equal(hintSource(SOURCES, null, "")?.setupHint, undefined,
    "an unanswered question rendered an answer");

  // Detected from the dropped file, which outranks the dropdown.
  assert.equal(hintSource(SOURCES, "amex", "")?.id, "amex");
  /* AND THIS STATE IS UNREACHABLE ON THE SURFACE, which is the point of the pair.
     "Detected beats chosen" is only safe because naming a source re-previews the
     file through it, so the two ids agree by the time both are set — see
     `chooseSource`. Before that, correcting a mis-detected file left the old
     adapter's instructions on screen AND its plan under a commit that would have
     used the new one, which is the guarantee this whole screen exists for. The
     ordering is still asserted, because the function must be total. */
  assert.equal(hintSource(SOURCES, "amex", "ing")?.id, "amex",
    "the dropdown overrode what the file itself said it was");

  // An adapter this surface does not carry says nothing, rather than throwing on
  // a route whose whole job is the upload underneath it.
  assert.equal(hintSource(SOURCES, "bunq", ""), null);
});

test("NAMING A SOURCE RE-PREVIEWS, so nothing is committed that was not shown", () => {
  /* THE REGRESSION, AS SOURCE. The handler is client state and a transition, so
     there is no render that can show it — but what went wrong is structural and
     greppable: `previewOf`/`commitOne` read `forced` out of the closure, so a
     `setForced` in the same tick left the preview describing one adapter's parse
     while the commit sent another's id. A reader who corrected a mis-detected file
     would have written a parse they had never seen.

     Asserted on the source rather than not at all, in the style
     `frame.test.ts` and `design-system.test.ts` use for claims a render cannot
     reach: the select's handler must be `chooseSource`, and `chooseSource` must
     re-preview. */
  const src = readFileSync(join(process.cwd(), "src/components/import/ImportFile.tsx"), "utf8");

  assert.match(src, /onChange=\{\(e\) => chooseSource\(e\.target\.value\)\}/,
    "the institution select no longer goes through chooseSource, so naming one "
    + "leaves the preview describing a different adapter's parse");
  const handler = src.slice(src.indexOf("const chooseSource"), src.indexOf("if (!sources.length)"));
  assert.match(handler, /setPreview\(await previewOf\(file, id\)\)/,
    "chooseSource does not re-preview the loaded file through the source just named");

  /* AND THE ID IS PASSED, NOT CLOSED OVER. This is the actual defect: with the
     parameter gone both calls silently revert to the stale `forced`. */
  assert.match(src, /const previewOf = async \(f: File, sourceId = forced\)/);
  assert.match(src, /const commitOne = async \(f: File, sourceId = forced, stagedId\?: string\)/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => {
  /* THIS ROUTE PAINTS NO FIGURE OF ITS OWN: its counts are not amounts. What can
     carry one is PROSE the adapters wrote — a warning, a run's note — such as
     Wise's "(12.50 EUR on 2026-01-02) is refunded", so the fixture puts one in
     every place that prose is drawn: the row's check, and the routine one kept
     in the expansion. */
  const WITH_AMOUNT = "WISE-1 (12.50 EUR on 2026-01-02) is refunded and importing it would count money that came back.";
  privacyContract(t, "/import", () => draw(populated({
    runs: [run({
      note: "3 uncategorised, largest €1,250.00",
      warnings: [{ text: WITH_AMOUNT, grade: "check" }, { text: "Closing balance €900.00 was not set.", grade: "routine" }],
    })],
    needChecking: 1,
  })));
});

test("the preview's and the result's prose goes through WithAmounts, since a static render cannot reach them", () => {
  /* The dry-run preview and the result callout exist only after a file is
     dropped, which no view test can arrange. Their warnings are the adapters'
     own sentences, so each place one is drawn has to be the marked kind. */
  const src = readFileSync(join(process.cwd(), "src/components/import/ImportFile.tsx"), "utf8");
  assert.match(src, /<WithAmounts text=\{w\} \/>/);
  assert.match(src, /<WithAmounts text=\{done\.message\} \/>/);
  assert.match(src, /<WithAmounts text=\{preview\.message\} \/>/);
});

/* An accept list filters what the reader can even choose, so it follows the sources' declared formats (#196). */
test("THE FILE INPUT ADMITS EXACTLY THE FORMATS THE SOURCES DECLARE", () => {
  const accept = (sources: FileSource[]) =>
    /accept="([^"]*)"/.exec(render(<Import reading={first()} sources={sources} />))?.[1];
  assert.equal(accept(SOURCES), ".csv,text/csv,.ofx,application/x-ofx");
  assert.equal(accept(SOURCES.filter((s) => s.id === "ing")), ".csv,text/csv");
});
