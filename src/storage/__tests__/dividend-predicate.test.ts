import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   THE DIVIDEND-TYPED PREDICATE, HELD IDENTICAL ACROSS THE QUERY FILES THAT SPELL IT.

   A `.sql` file cannot include another, and the queries are files — rather than
   strings generated per call — so that `sqlc` can be pointed at them (ADR-0004).
   The consequence is that the same four lines are typed into several files, and
   the failure mode of that is silent: one file loosens its `like` and a dividend
   is income in one figure and an "Investments" purchase in the next, with every
   test still green because each query is right about ITSELF.

   So the predicate has ONE canonical text, here, and ONE list of the files that
   must contain it. `./sql/dividend-payments.sql` argues what it means and why it is
   a prefix; this file is what stops the copies drifting from it.

   A FILE THAT NEEDS THE PREDICATE LATER — the spend queries leave dividend-typed
   rows out of every bucket — IS ADDED TO `DIVIDEND_FILES`, never retyped from
   memory. A file on the list that stops containing it fails; a file that contains it
   and is not on the list is the omission this cannot see, which is why the list is
   short and sits beside the argument.

   WHAT IT MATCHES, FROM THE REAL DESCRIPTIONS (invented names here):
     Trading 212   "Dividend Example Corp"               yes
     Degiro        "Dividend — Example Corp"             yes
     Degiro tax    "Dividend tax withheld — Example Corp"  no (its tax row)
     Degiro        "Dividend reinvestment — Example Corp"  no (a purchase)
     a SELL of a fund whose name begins "Dividend"       no, via `movement is null`
--------------------------------------------------------------------------- */

/** `t` is the alias every file gives `transactions`; the text is whitespace-normalised before comparing. */
export const DIVIDEND_TYPED = `
  lower(t.description) like 'dividend%'
  and lower(t.description) not like 'dividend tax%'
  and lower(t.description) not like 'dividend reinvest%'
  and t.movement is null
`;

/** The withholding-tax line that belongs to a dividend, netted against it per payer-day. */
export const DIVIDEND_TAX = `lower(t.description) like 'dividend tax%' and t.movement is null`;

/** Every query that spells the predicate, per dialect directory. */
export const DIVIDEND_FILES = [
  "dividend-payments",
  "performance-income",
  "monthly-income",
  "income-months",
  "monthly-payers",
  // The spend side: a dividend, its reversal and its tax are income, so they leave every spend bucket.
  "monthly-spend",
  "category-spend",
  "uncategorised-spend",
  // #47: the Tax pack's rows, so a dividend on a form is the dividend on the Dividends page.
  "tax-income",
  /* --- #155 --- */
  // The Wrapped merchant card's spending lines: the spend side, ungrouped.
  "window-spend",
  /* --- end #155 --- */
] as const;

/**
 * The two share-trade predicates the spend queries hold. `monthly-spend` SELECTS trades (it folds them
 * into one net-of-sales investing figure); `category-spend` and `uncategorised-spend` leave them out
 * because that figure has no category and no unfiled spending in it. They are two readings of one
 * fact — `movement = 'trade'` — and must stay each other's complement.
 */
export const TRADE_SELECTED = `t.movement = 'trade'`;
export const TRADE_EXCLUDED = `coalesce(t.movement, '') <> 'trade'`;
export const TRADE_FILES = { selected: ["monthly-spend"], excluded: ["category-spend", "uncategorised-spend", "window-spend" /* #155 */] } as const;

const squash = (s: string) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();

for (const dialect of ["sqlite", "postgres"] as const) {
  for (const file of DIVIDEND_FILES) {
    test(`${dialect}/${file}.sql spells the dividend-typed predicate exactly`, () => {
      const text = squash(readFileSync(`src/storage/${dialect}/sql/${file}.sql`, "utf8"));
      assert.ok(
        text.includes(squash(DIVIDEND_TYPED)),
        `${file}.sql no longer contains the canonical dividend-typed predicate. It is held identical `
        + "across files on purpose — change the canonical text in dividend-predicate.test.ts and every file together.",
      );
      assert.ok(
        text.includes(squash(DIVIDEND_TAX)),
        `${file}.sql no longer contains the dividend tax predicate`,
      );
    });
  }
}

for (const dialect of ["sqlite", "postgres"] as const) {
  for (const file of TRADE_FILES.selected) {
    test(`${dialect}/${file}.sql selects share trades exactly as the spend files agree`, () => {
      const text = squash(readFileSync(`src/storage/${dialect}/sql/${file}.sql`, "utf8"));
      assert.ok(text.includes(squash(TRADE_SELECTED)), `${file}.sql no longer selects trades by \`movement = 'trade'\``);
    });
  }
  for (const file of TRADE_FILES.excluded) {
    test(`${dialect}/${file}.sql leaves share trades out, the complement of monthly-spend`, () => {
      const text = squash(readFileSync(`src/storage/${dialect}/sql/${file}.sql`, "utf8"));
      assert.ok(text.includes(squash(TRADE_EXCLUDED)), `${file}.sql no longer excludes trades`);
    });
  }
}
