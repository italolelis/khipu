import assert from "node:assert/strict";
import { test } from "node:test";
import { timelineOf, type Grant, type VestingTerms } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Where a grant is, drawn on time rather than counted in a table.

   VESTING IS A THING THAT HAPPENS OVER YEARS AND WE RENDERED IT AS NUMBERS. A
   reader asking "how far through am I" was being handed a count and a percentage
   and left to picture the four years themselves. One bar on a dated axis answers
   it before the sentence under it is read, which is the whole reason the
   comparable everybody likes is legible.

   THE AXIS IS TIME AND THE FILL IS VESTING, and keeping those apart is the
   design. The bar fills to the LAST TRANCHE THAT HAS LANDED, not to today —
   before a cliff those are wildly different, and a bar that filled with the
   calendar would show a year of progress on a grant that has vested nothing.
   Today gets its own mark, so the gap between the fill and the mark IS the
   cliff, drawn rather than explained.

   PURE, AND `asOf` IS AN ARGUMENT, like everything else in this module. A chart
   that read its own clock could not be tested on the day before a cliff, which
   is the only day worth testing.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1,
};

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 4_800, grantedOn: "2024-01-01", currency: "EUR", strike: 1, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}

const near = (a: number, b: number, msg?: string) =>
  assert.ok(Math.abs(a - b) < 1.2, msg ?? `${a} is not within a point of ${b}`);

test("the axis runs from the vesting start to fully vested", () => {
  const t = timelineOf(grant(), "2026-01-01")!;
  assert.equal(t.start, "2024-01-01");
  assert.equal(t.end, "2028-01-01");
  assert.equal(t.cliff, "2025-01-01");
});

test("today sits where today is, and the fill sits where vesting got to", () => {
  /* TWO YEARS INTO FOUR. Both are at halfway here because monthly vesting has
     been running for a year — the interesting case is the one below. */
  const t = timelineOf(grant(), "2026-01-01")!;
  near(t.todayAt, 50);
  near(t.vestedTo, 50);
});

test("BEFORE THE CLIFF THE BAR IS EMPTY AND TODAY IS NOT, which is the point", () => {
  /* A YEAR HAS PASSED AND NOTHING IS VESTED. A bar that filled with the calendar
     would show a quarter of the way through on a grant the reader owns none of —
     the exact implication khipu-private#49 forbids in words, drawn instead. */
  const t = timelineOf(grant(), "2024-12-31")!;
  assert.equal(t.vestedTo, 0, "not one unit has landed");
  near(t.todayAt, 25, "and a quarter of the time has gone");
  assert.ok(t.todayAt > t.vestedTo, "the gap between them IS the cliff");
});

test("the day the cliff lands, the bar jumps to it", () => {
  const t = timelineOf(grant(), "2025-01-01")!;
  near(t.vestedTo, 25);
  near(t.cliffAt!, 25);
});

test("a fully vested grant is full, and says it is complete", () => {
  const t = timelineOf(grant(), "2030-06-01")!;
  assert.equal(t.vestedTo, 100);
  assert.equal(t.todayAt, 100, "today is clamped onto the axis rather than running off it");
  assert.equal(t.complete, true);
});

test("a grant whose vesting has not started is all ahead of the reader", () => {
  const t = timelineOf(grant({ vesting: { ...TERMS, start: "2030-01-01" } }), "2026-01-01")!;
  assert.equal(t.vestedTo, 0);
  assert.equal(t.todayAt, 0, "clamped at the near end, not off the left");
  assert.equal(t.complete, false);
});

test("the ticks are the years the axis crosses, positioned on it", () => {
  const t = timelineOf(grant(), "2026-01-01")!;
  assert.deepEqual(t.ticks.map((x) => x.label), ["2024", "2025", "2026", "2027", "2028"]);
  near(t.ticks[0]!.at, 0);
  near(t.ticks[4]!.at, 100);
  for (const tick of t.ticks) assert.ok(tick.at >= 0 && tick.at <= 100);
});

test("A HAND-TYPED SCHEDULE DRAWS TOO, from its own first and last dates", () => {
  /* NO TERMS TO READ A START AND AN END OFF, so they come from the tranches —
     which is the whole reason a plan gets typed by hand. A timeline that only
     worked for derived schedules would be absent exactly where the plan is
     unusual enough to be worth looking at. */
  const t = timelineOf(grant({
    vesting: null,
    stated: [
      { vestsOn: "2025-06-30", units: 1_000 },
      { vestsOn: "2027-06-30", units: 3_000 },
    ],
  }), "2026-06-30")!;

  assert.equal(t.start, "2025-06-30");
  assert.equal(t.end, "2027-06-30");
  assert.equal(t.cliff, null, "a typed schedule states no cliff");
  near(t.vestedTo, 0, "the first tranche is the origin, so it fills nothing yet");
  near(t.todayAt, 50);
});

test("no schedule draws nothing, rather than a bar of nothing", () => {
  /* AN EMPTY TRACK WOULD READ AS "vested nothing" when the truth is that nobody
     has said. The screen shows the same withheld sentence it shows everywhere. */
  assert.equal(timelineOf(grant({ vesting: null }), "2026-01-01"), null);
});

test("a same-day schedule does not divide by zero", () => {
  /* A CLIFF EQUAL TO THE WHOLE PERIOD is one tranche, so the first and last
     dates are the same and the axis has no length. */
  const t = timelineOf(grant({ vesting: { ...TERMS, cliffMonths: 48 } }), "2029-01-01");
  assert.ok(t, "one tranche is still a schedule");
  assert.ok(Number.isFinite(t!.vestedTo));
  assert.ok(Number.isFinite(t!.todayAt));
  assert.equal(t!.complete, true);
});

test("nothing here reads a clock", () => {
  const g = grant();
  assert.deepEqual(timelineOf(g, "2026-03-04"), timelineOf(g, "2026-03-04"));
  assert.notDeepEqual(timelineOf(g, "2026-03-04"), timelineOf(g, "2027-03-04"));
});
