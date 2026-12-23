import assert from "node:assert/strict";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   THE WRAPPED CUTOFF (#152): one `MM-DD` for the instance, read at start-up.
   An invalid value must stop start-up and name the variable, rather than fall
   back silently and move the date under every reader on the instance.
--------------------------------------------------------------------------- */

const { parseWrappedCutoff, wrappedWindow, isWrappable, FIRST_WRAPPED_YEAR } = await import("@/lib/wrapped/cutoff");

test("THE DEFAULT IS 22 DECEMBER, AND A VALID VALUE IS TAKEN AS GIVEN", () => {
  assert.deepEqual(parseWrappedCutoff(undefined), { month: 12, day: 22, text: "12-22" });
  assert.deepEqual(parseWrappedCutoff(""), { month: 12, day: 22, text: "12-22" });
  assert.deepEqual(parseWrappedCutoff("11-30"), { month: 11, day: 30, text: "11-30" });
});

test("AN INVALID VALUE THROWS AND NAMES THE VARIABLE", () => {
  for (const bad of ["12/22", "1222", "13-01", "02-30", "00-10", "12-00", "12-32", "2026-12-22", " 12-22"]) {
    assert.throws(() => parseWrappedCutoff(bad), /KHIPU_WRAPPED_CUTOFF/, bad);
  }
});

test("THE WINDOW RUNS FROM 1 JANUARY TO THE WRAPPED CUTOFF, INCLUSIVE", () => {
  const c = parseWrappedCutoff("12-22");
  assert.deepEqual(wrappedWindow(2026, c), { from: "2026-01-01", through: "2026-12-22" });
});

test("A YEAR OPENS THE DAY AFTER ITS CUTOFF, AND NEVER BEFORE 2026", () => {
  const c = parseWrappedCutoff("12-22");
  assert.equal(FIRST_WRAPPED_YEAR, 2026);
  assert.equal(isWrappable(2026, "2026-12-22", c), false, "the cutoff day itself is still in the window");
  assert.equal(isWrappable(2026, "2026-12-23", c), true);
  assert.equal(isWrappable(2026, "2027-01-03", c), true, "a holiday does not make the reader miss the year");
  assert.equal(isWrappable(2027, "2026-12-23", c), false, "a year that has not reached its cutoff");
  assert.equal(isWrappable(2025, "2026-12-23", c), false, "there is no story before 2026");
});
