import assert from "node:assert/strict";
import { test } from "node:test";
import { ADAPTERS } from "../registry";
import { isFileAdapter } from "../types";

/* ---------------------------------------------------------------------------
   Every Source that arrives as a Statement can say where its export is hidden.

   THE HINTS WERE WRITTEN, REVIEWED, COMMITTED AND DEAD. Five adapters carried
   plain-English, per-bank export instructions; the import surface accepted the
   field and read only the id and the name. So the guidance a beginner needs
   shipped as dead code while all the rendered prose belonged to the two Sources
   with an API — the jargon shipped and the help did not.

   NOW THAT ONE RENDERS, A MISSING ONE IS A BLANK SPACE. A file adapter with no
   `setupHint` satisfies the type — the field is a `string` — and produces a
   reader who chose their own bank and was told nothing. That is a build failure
   here rather than a hole on a screen, which is khipu-private#109's own acceptance criterion:
   "a Source whose instructions are missing is a build failure, not a blank
   space".

   API ADAPTERS ARE OUT OF SCOPE and deliberately so. Their hint is about
   obtaining credentials and is rendered elsewhere; this is about the surface
   where a reader is holding a file.
--------------------------------------------------------------------------- */

const files = ADAPTERS.filter(isFileAdapter);

test("the guard can see the adapters it claims to guard", () => {
  /* FIRST, BECAUSE A LOOP OVER AN EMPTY LIST PASSES FOR EVER. Exactly the
     failure `design-system.test.ts` documents for its greps, and the reason each
     of those asserts its own reach: this file's only real risk is that
     `ADAPTERS` or the predicate changes shape and the sweep quietly stops
     covering anything. Five file Sources exist today and the floor is set below
     that so adding one is not a test edit — going UP is the safe direction. */
  assert.ok(files.length >= 5,
    `only found ${files.length} file adapters — the registry or the predicate moved`);
  const ids = files.map((a) => a.id);
  for (const known of ["ing", "amex", "nubank", "traderepublic", "bunq-crypto", "n26"]) {
    assert.ok(ids.includes(known), `${known} arrives as a Statement and is not in the sweep`);
  }
  /* And the predicate is doing work rather than passing everything: bunq's API
     adapter must not be in this list, or the sweep is over `ADAPTERS`. */
  assert.ok(!ids.includes("bunq"), "an API adapter reached the file sweep");
});

test("EVERY SOURCE THAT ARRIVES AS A STATEMENT SAYS WHERE ITS EXPORT IS", () => {
  const silent = files.filter((a) => a.setupHint.trim().length === 0);

  assert.deepEqual(silent.map((a) => a.id), [],
    "these Sources render a chosen institution and then say nothing about it");
});

test("…and the hint is instructions rather than a restatement of the name", () => {
  /* THE EMPTY STRING IS NOT THE ONLY WAY TO SAY NOTHING — the same argument
     `Stat`'s withheld union makes about "Unavailable". A hint has to survive
     being read by somebody who has never exported anything, so a handful of
     words cannot be one. Twenty is well under the shortest real hint and well
     over anything that could only be a placeholder. */
  for (const a of files) {
    assert.ok(a.setupHint.trim().length > 20,
      `${a.id}'s hint is too short to be instructions: "${a.setupHint}"`);
    assert.ok(!/^\W*$/.test(a.setupHint), `${a.id}'s hint carries no words`);
  }
});
