import assert from "node:assert/strict";
import { test } from "node:test";
import { elapsedLabel } from "@/lib/format";

/* ---------------------------------------------------------------------------
   How long a lot has been held, in words.

   THE FAILURE IS A LABEL THAT CONTRADICTS THE LINE IT SITS ON. The first
   version divided days by 30.44, so 365 days floored to eleven months — and a
   lot that had just passed a one-year holding period printed "held 11 months"
   beside "past the holding period". Two statements about one lot, disagreeing,
   in the place where the elapsed time IS the point.
--------------------------------------------------------------------------- */

test("A YEAR READS AS A YEAR, not as eleven months", () => {
  assert.equal(elapsedLabel("2024-10-09", "2025-10-09"), "1 year");
  // And the day it passes the period, which is the day after.
  assert.equal(elapsedLabel("2024-10-09", "2025-10-10"), "1 year");
});

test("two years is two years, not one year and eleven months", () => {
  assert.equal(elapsedLabel("2024-01-01", "2026-01-01"), "2 years");
  assert.equal(elapsedLabel("2024-01-01", "2026-03-01"), "2y 2m");
});

test("days below a month stay days, because '0 months' says less", () => {
  assert.equal(elapsedLabel("2025-01-01", "2025-01-01"), "0 days");
  assert.equal(elapsedLabel("2025-01-01", "2025-01-02"), "1 day");
  assert.equal(elapsedLabel("2025-01-01", "2025-01-13"), "12 days");
});

test("a month that has not completed is not counted", () => {
  /* 1 March to 31 March is not a month, and the calendar has to say so or a
     lot reads as older than it is on the last day of every month. */
  assert.equal(elapsedLabel("2025-03-01", "2025-03-31"), "30 days");
  assert.equal(elapsedLabel("2025-01-31", "2025-02-28"), "28 days");
  assert.equal(elapsedLabel("2025-01-15", "2025-03-14"), "1 month");
  assert.equal(elapsedLabel("2025-01-15", "2025-03-15"), "2 months");
});

test("a date in the future is nothing, not a negative age", () => {
  assert.equal(elapsedLabel("2026-01-01", "2025-01-01"), "0 days");
});

test("an unreadable date says nothing rather than NaN", () => {
  // `NaN` reaching the screen is a bug the suite asserts against globally.
  assert.equal(elapsedLabel("not-a-date", "2025-01-01"), "");
});
