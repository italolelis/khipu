import assert from "node:assert/strict";
import { test } from "node:test";
import { periodPassesOn, daysUntil } from "@/lib/holding-period";

/* ---------------------------------------------------------------------------
   When a holding period runs out — the one rule, for every asset.

   THERE WERE TWO IMPLEMENTATIONS OF THIS AND THEY DISAGREED. A coin's period was
   computed in `lots.ts` and a property's in `lib/property`, both from the same
   statute, and one of them used the anniversary while the other used the day
   after it. Same law, same reader, two different dates — and the property one
   was the wrong one, on the more consequential figure of the two.

   §187(1) BGB does not count the day of the event. §188(2) ends the period at
   the end of the day that CORRESPONDS to it. §188(3) ends it on a month's last
   day where no corresponding day exists. So the period runs out at the end of
   the anniversary and is PASSED the day after — and taking the day after first,
   then adding the years, makes the awkward cases fall out of the calendar rather
   than needing branches.
--------------------------------------------------------------------------- */

test("A PERIOD IS PASSED THE DAY AFTER THE ANNIVERSARY, not on it", () => {
  // Ten years from a notarised contract: still inside on the anniversary.
  assert.equal(periodPassesOn("2026-05-28", 10), "2036-05-29");
  // One year, the crypto case.
  assert.equal(periodPassesOn("2024-03-10", 1), "2025-03-11");
});

test("A LEAP DAY PASSES ON THE FIRST OF MARCH, not the second", () => {
  /* 29 February has no anniversary, so §188(3) ends the period at the end of 28
     February and it passes on 1 March. Adding the day BEFORE the years gives
     that; adding it after would give 2 March. This is the case that tells the
     two formulations apart, and it is why the order is what it is. */
  assert.equal(periodPassesOn("2024-02-29", 1), "2025-03-01");
  assert.equal(periodPassesOn("2024-02-29", 10), "2034-03-01");
});

test("month-end and year-end roll the way the calendar does", () => {
  assert.equal(periodPassesOn("2024-01-31", 1), "2025-02-01");
  assert.equal(periodPassesOn("2024-02-28", 1), "2025-03-01");
  assert.equal(periodPassesOn("2025-12-31", 1), "2027-01-01");
  assert.equal(periodPassesOn("2025-12-31", 10), "2036-01-01");
});

test("an unreadable date is undefined rather than a plausible wrong day", () => {
  // A property with no contract date must produce no milestone at all, and the
  // caller distinguishes that from a milestone in the future.
  assert.equal(periodPassesOn("", 10), undefined);
  assert.equal(periodPassesOn("not-a-date", 10), undefined);
  assert.equal(periodPassesOn("2026-13-45", 10), undefined);
});

test("DAYS UNTIL IS SIGNED, so a passed period is negative rather than clamped", () => {
  /* The property milestone shows a countdown, and a countdown that stops at zero
     cannot say how long ago something happened. Distinct from a lot's age, which
     IS clamped, because a negative age is always bad data. */
  assert.equal(daysUntil("2026-01-11", "2026-01-01"), 10);
  assert.equal(daysUntil("2026-01-01", "2026-01-01"), 0);
  assert.equal(daysUntil("2025-12-22", "2026-01-01"), -10);
});

test("days until counts across a leap day, because the calendar does", () => {
  assert.equal(daysUntil("2025-01-01", "2024-01-01"), 366);
  assert.equal(daysUntil("2026-01-01", "2025-01-01"), 365);
});
