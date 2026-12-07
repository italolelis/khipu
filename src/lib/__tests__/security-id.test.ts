import assert from "node:assert/strict";
import { test } from "node:test";
import { isIsin } from "@/lib/security-id";

/* ---------------------------------------------------------------------------
   THE ONE ISIN SHAPE (ISO 6166). The adapters, the importer's positions and the
   tax pack read it through this; one of the old copies took a letter as the
   check digit, so that case is pinned. Invented identifiers.
--------------------------------------------------------------------------- */

test("an ISIN is two letters, nine letters or digits, and a check DIGIT", () => {
  assert.equal(isIsin("IE00B4L5Y983"), true);
  assert.equal(isIsin("DE000A0D9PT0"), true);
  assert.equal(isIsin("IE00B4L5Y98X"), false, "a letter is not a check digit");
  assert.equal(isIsin("ie00b4l5y983"), false, "an ISIN is uppercase");
  assert.equal(isIsin("coin:BTC"), false);
  assert.equal(isIsin(null), false);
});
