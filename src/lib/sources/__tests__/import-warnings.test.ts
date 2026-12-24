import assert from "node:assert/strict";
import { test } from "node:test";
import { mapKraken } from "../kraken/map";
import { encodeWarnings, gradeWarnings, readWarnings, toCheck } from "../warnings";

/* ---------------------------------------------------------------------------
   The grading, and the one rule it must never get backwards.

   THE WARNING THIS PROTECTS IS A REAL ONE. Trade Republic's adapter emits
   "Unrecognised types: …" naming every transaction type it could not classify,
   and it emitted that on the first import ever run against a real export.
   Nothing stored it, so the rows behind those types were mishandled for two
   years with every other fact about the import safely on record.

   The assertions below are therefore about direction rather than about wording:
   the sentence that could mean the data is wrong must come out as `check`, and
   anything unrecognised must come out as `check` too, because a grader that
   fails towards silence is the original defect in a new place.
--------------------------------------------------------------------------- */

/** Verbatim from `adapters/traderepublic.ts`, with invented counts. */
const UNRECOGNISED =
  "Unrecognised types: TAX_EXCHANGE (2×), FREE_DELIVERY (3×), GIFT (1×) — imported but not classified.";
const CENSUS = "412 rows read. Columns: id, timestamp, type, amount, shares, isin, symbol";
const RECONSTRUCTED =
  "9 positions reconstructed from trade history. Their value is COST BASIS, not market value.";

test("THE UNRECOGNISED-TYPE WARNING IS GRADED FOR A PERSON TO READ", () => {
  const [first] = gradeWarnings([RECONSTRUCTED, CENSUS, UNRECOGNISED]);
  assert.equal(first?.grade, "check");
  assert.equal(first?.text, UNRECOGNISED,
    "and it leads, so the routine pair cannot push it out of sight");
});

test("a warning nobody wrote a rule for is treated as worth checking", () => {
  /* THE DEFAULT DECIDES WHAT HAPPENS WHEN AN ADAPTER IS REWORDED, and a new
     adapter is written by somebody who never opened `warnings.ts`. Failing
     towards visible means the worst case is a reader ignoring a dull line. */
  const [only] = gradeWarnings(["Something nobody has written a pattern for yet."]);
  assert.equal(only?.grade, "check");
});

test("a sentence that repeats on every healthy import is graded routine", () => {
  const graded = gradeWarnings([CENSUS, RECONSTRUCTED]);
  assert.deepEqual(graded.map((w) => w.grade), ["routine", "routine"]);
});

test("`rows skipped` is never routine — it is how the stranded rows announced themselves", () => {
  const [only] = gradeWarnings(["5 rows skipped: no usable date or amount."]);
  assert.equal(only?.grade, "check",
    "a skipped row is data that did not arrive, whatever the row count says");
});

test("THE COLUMN INVENTORY IS DROPPED AND THE ROW COUNT SURVIVES", () => {
  /* The longest string any adapter emits, identical for every export of the
     same layout, and about the file's shape rather than about the money. */
  const [only] = gradeWarnings([CENSUS]);
  assert.equal(only?.text, "412 rows read.");
});

test("a warning repeated once per row is collapsed and counted", () => {
  /* ING pushes `Unfamiliar Buchungstext` from inside its row loop, so one
     unfamiliar type in a long statement arrives as hundreds of copies. Stored
     as they come they would bury everything else on the same import. */
  const line = 'Unfamiliar Buchungstext "Lastschrifteinzug" — imported, but worth a look.';
  const graded = gradeWarnings([line, line, line]);
  assert.equal(graded.length, 1);
  assert.equal(graded[0]!.text, `${line} (×3)`);
  assert.equal(graded[0]!.grade, "check", "repetition does not make it routine");
});

test("an import that raised nothing stores nothing, rather than an empty list", () => {
  assert.equal(encodeWarnings(gradeWarnings([])), null);
  assert.deepEqual(readWarnings(null), []);
});

test("A ROW WRITTEN BEFORE THIS EXISTED READS BACK EMPTY, and does not throw", () => {
  /* Every import recorded before the column existed has `null` here and what it
     said is gone. The settings page lists fifty runs at a time, so one
     unreadable value must cost that row and no other. */
  assert.deepEqual(readWarnings(undefined), []);
  assert.deepEqual(readWarnings("not json at all"), []);
  assert.deepEqual(readWarnings('{"text":"an object, not a list"}'), []);
  assert.deepEqual(readWarnings('[null, 7, {"grade":"check"}]'), []);
});

test("a stored grade nobody recognises reads back as worth checking", () => {
  assert.deepEqual(readWarnings('[{"text":"a line","grade":"whatever"}]'),
    [{ text: "a line", grade: "check" }]);
});

test("the round trip preserves what was graded", () => {
  const graded = gradeWarnings([UNRECOGNISED, CENSUS]);
  assert.deepEqual(readWarnings(encodeWarnings(graded)), graded);
  assert.deepEqual(toCheck(graded).map((w) => w.text), [UNRECOGNISED]);
});

test("the closed-position warning stays routine after its wording changed", () => {
  /* The grader matches sentences by pattern, which couples it to the exact
     words an adapter writes — and those words moved once already, when "fully
     sold" became a false claim about a position that had been transferred out.

     This asserts the coupling holds for BOTH spellings rather than only the
     current one, because the failure mode of getting it wrong is quiet in a
     way worth pinning: the demotion simply stops applying and an ordinary
     sentence starts arriving as something to check. */
  for (const text of [
    "13 positions were closed in this period — sold, or transferred out — and are not listed as holdings: A, B.",
    "2 positions were fully sold in this period and are not listed as holdings: A, B.",
  ]) {
    assert.equal(gradeWarnings([text])[0]?.grade, "routine", text);
  }
});

test("A FACT ABOUT THE EXPORT IS ROUTINE, not a warning to check", () => {
  /* These three are true of every import of that source: they describe what
     the export is, and nothing in them needs a person to act. Graded amber,
     they made up a large share of the Import page's "worth checking" count and
     taught a reader to skip the amber — which is where the real ones are. */
  const facts = [
    "2 cards on this account (-12345, -12353) imported together, because settlements only "
      + "land on the primary card. The cardholder is on each row, so a rule can still split "
      + "spending by person.",
    "1 card settlements marked as internal transfers, so they do not count as income. Make "
      + "sure the account that paid them is imported too, or the money will look like it "
      + "left without arriving.",
    "160 rows were originally in a different currency. The settled EUR amount is used, and "
      + "the original amount and currency are kept beside it where the file states both.",
  ];
  for (const f of facts) {
    assert.deepEqual(toCheck(gradeWarnings([f])), [], `graded as worth checking: "${f.slice(0, 50)}…"`);
  }
});

test("and a real problem from the same sources is still worth checking", () => {
  /* The rules must be narrow enough to leave these alone. */
  for (const real of [
    "Row 14 could not be read — it needs a date and an amount. Skipped rather than guessed.",
    "Cash balance not readable — the API key lacks the 'account' scope.",
  ]) {
    assert.equal(toCheck(gradeWarnings([real])).length, 1, `silenced: "${real}"`);
  }
});

test("A COSTED REWARD IS ROUTINE, AND ONE THAT COULD NOT BE COSTED IS NOT (khipu-private#31)", () => {
  /* FROM THE MAPPER'S OWN OUTPUT, not a copy of its sentence, so rewording
     either line in `kraken/map.ts` breaks this rather than silently changing
     which of the two a reader is asked to look at. */
  const staking = (id: string, day: number) => ({
    id, refid: `E${id}`, time: day, type: "staking", subtype: "", aclass: "currency",
    asset: "XETH", amount: "0.1000000000", fee: "0", balance: "0",
  });
  const DAY = 1_790_812_800;
  const r = mapKraken({
    balances: {}, ledger: [staking("A", DAY), staking("B", DAY + 86_400)],
    altnames: { XETH: "ETH", ZEUR: "EUR" }, prices: {}, quote: "EUR", asOf: "2026-10-02",
    closes: { ETH: { "2026-10-01": 2000 } },
  });
  const graded = gradeWarnings(r.warnings);
  const costed = graded.find((w) => /recorded at market value/.test(w.text));
  const refused = graded.find((w) => /no ETH price/.test(w.text));
  assert.equal(costed?.grade, "routine", r.warnings.join(" | "));
  assert.equal(refused?.grade, "check", "a reward with no cost was graded as nothing to see");
});
