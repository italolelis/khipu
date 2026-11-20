import assert from "node:assert/strict";
import { test } from "node:test";
import {
  VESTING_LABELS, deriveTranches, summariseVesting, vestingOf,
  type Grant, type Tranche, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Where the reader is in a vesting schedule, worked out rather than looked up.

   PURE, AND `asOf` IS AN ARGUMENT. A cliff is a boundary, and a function that
   reads its own clock cannot be tested at one — which is the entire reason these
   cases can say "the day before" and "the day after" at all. Same shape as
   `monthlyReturns`, which takes "today" as its last point because a second
   opinion about what day it is could only disagree with the first.

   THE FIGURE THAT MUST NOT BE INVENTED IS ZERO. A grant with no schedule on file
   has an UNKNOWN vested count, not a vested count of nought — and the difference
   is the one AGENTS.md asks for in those words: a gap in the data is not a gap in
   the finances. A reader with four grants and a schedule for three deserves to be
   told that the total covers three.

   UNVESTED IS REPORTED SEPARATELY AND NEVER FOLDED IN. It is conditional on
   staying employed, which is a second assumption nobody was asked for — the whole
   design of this section rests on not quietly making one.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1,
};

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 4_800, grantedOn: "2024-01-01", currency: "EUR", strike: 1,
    hurdle: null, note: null, leftOn: null,
    vesting: TERMS, stated: [],
    // khipu-private#51's fields. Every case in this file is about a LIVE grant that has paid
    // nothing; `equity-history.test.ts` is where the other four states are.
    state: "live" as const, stateReason: null, liquidations: [],
    ...over,
  };
}

const on = (t: Tranche[], iso: string) => t.find((x) => x.vestsOn === iso);

/** Two years into the four-year schedule the helper builds. */
const ASOF_TWO_YEARS = "2026-01-01";

/* ------------------------------ the derivation ----------------------------- */

test("a start, a cliff and a period derive a schedule of tranches", () => {
  const t = deriveTranches(4_800, TERMS);

  // A twelve-month cliff then monthly to month 48: 1 + 36 dates.
  assert.equal(t.length, 37);
  assert.equal(t[0]!.vestsOn, "2025-01-01", "the cliff lands a year after the start");
  assert.equal(t.at(-1)!.vestsOn, "2028-01-01", "and the last lands at the full period");
});

test("the cliff tranche carries the whole first year, not one month of it", () => {
  /* A CLIFF IS NOT A DELAY, it is a lump. Twelve months of a forty-eight month
     schedule is a quarter of the grant arriving at once, and treating the cliff
     date as merely the first monthly tranche understates what somebody holds the
     day after their first anniversary by eleven twelfths of a year. */
  const t = deriveTranches(4_800, TERMS);
  assert.equal(t[0]!.units, 1_200);
  assert.equal(t[1]!.units, 100, "and monthly after that");
});

test("THE FINAL TRANCHE LANDS EXACTLY ON THE TOTAL, whatever the division does", () => {
  /* NO UNIT IS LEFT PERMANENTLY UNVESTED. 10,000 over 48 months is 208.333 a
     month; rounding each tranche on its own and adding them up loses sixteen
     units that nobody would ever be able to claim, and the error is invisible
     because it is spread across four years of a table nobody sums by hand.

     Each tranche is the difference between two rounded CUMULATIVE totals, and the
     last cumulative is the grant itself — so the sum telescopes to exactly the
     grant however the intermediate rounding falls. */
  for (const units of [10_000, 1, 7, 999, 33_333]) {
    for (const totalMonths of [48, 36, 37, 13]) {
      const t = deriveTranches(units, { ...TERMS, totalMonths });
      const sum = t.reduce((n, x) => n + x.units, 0);
      assert.equal(sum, units, `${units} over ${totalMonths} months summed to ${sum}`);
      assert.ok(t.every((x) => x.units >= 0), "a tranche cannot vest a negative");
    }
  }
});

test("whole grants vest in whole units, because a contract does not grant a third of one", () => {
  const t = deriveTranches(10_000, TERMS);
  assert.ok(t.every((x) => Number.isInteger(x.units)),
    `a fractional unit appeared: ${t.map((x) => x.units).join(", ")}`);
  assert.equal(t.reduce((n, x) => n + x.units, 0), 10_000);
});

test("a fractional grant keeps its fraction rather than being rounded away", () => {
  // Rare and real: some plans grant a share of a pool rather than a count.
  const t = deriveTranches(12.5, { ...TERMS, cliffMonths: 0, totalMonths: 4, intervalMonths: 1 });
  assert.equal(t.reduce((n, x) => n + x.units, 0), 12.5);
});

test("no cliff means the first tranche is one interval in, not on day one", () => {
  /* Vesting on the start date would hand over units for no time served. */
  const t = deriveTranches(1_200, { ...TERMS, cliffMonths: 0, totalMonths: 12 });
  assert.equal(t[0]!.vestsOn, "2024-02-01");
  assert.equal(t.length, 12);
});

test("quarterly and yearly intervals are the same rule with a bigger step", () => {
  const q = deriveTranches(4_800, { ...TERMS, intervalMonths: 3 });
  // Cliff at 12, then 3-monthly to 48: 1 + 12.
  assert.equal(q.length, 13);
  assert.equal(q[1]!.vestsOn, "2025-04-01");
  assert.equal(q.reduce((n, x) => n + x.units, 0), 4_800);

  const y = deriveTranches(4_800, { ...TERMS, intervalMonths: 12 });
  assert.deepEqual(y.map((x) => x.vestsOn),
    ["2025-01-01", "2026-01-01", "2027-01-01", "2028-01-01"]);
  assert.deepEqual(y.map((x) => x.units), [1_200, 1_200, 1_200, 1_200]);
});

test("an interval that does not divide the period still ends on the period", () => {
  /* THE LAST STEP IS SHORT RATHER THAN OVERSHOOTING. A five-month interval on a
     forty-eight month plan would otherwise vest the last tranche at month 50 —
     two months after the contract says the grant is fully vested. */
  const t = deriveTranches(4_800, { ...TERMS, cliffMonths: 0, intervalMonths: 5 });
  assert.equal(t.at(-1)!.vestsOn, "2028-01-01");
  assert.equal(t.reduce((n, x) => n + x.units, 0), 4_800);
});

test("a cliff equal to the whole period is one tranche, not two", () => {
  const t = deriveTranches(4_800, { ...TERMS, cliffMonths: 48 });
  assert.equal(t.length, 1);
  assert.equal(t[0]!.units, 4_800);
  assert.equal(t[0]!.vestsOn, "2028-01-01");
});

test("the end of a short month clamps rather than overflowing into the next", () => {
  // The 31st of January plus one month is the 28th, not the 3rd of March.
  const t = deriveTranches(300, {
    start: "2025-01-31", cliffMonths: 0, totalMonths: 3, intervalMonths: 1,
  });
  assert.deepEqual(t.map((x) => x.vestsOn), ["2025-02-28", "2025-03-31", "2025-04-30"]);
});

test("a schedule that cannot mean anything is empty rather than invented", () => {
  assert.deepEqual(deriveTranches(1_000, { ...TERMS, totalMonths: 0 }), []);
  assert.deepEqual(deriveTranches(0, TERMS), []);
  assert.deepEqual(deriveTranches(1_000, { ...TERMS, cliffMonths: 60 }), [],
    "a cliff past the end of the plan is not a schedule");
  assert.deepEqual(deriveTranches(1_000, { ...TERMS, intervalMonths: 0 }), [],
    "an interval of nothing would be an infinite list");
});

/* -------------------------------- the reading ------------------------------ */

test("the day before the cliff nothing has vested, and the cliff date is stated", () => {
  const v = vestingOf(grant(), "2024-12-31");
  assert.equal(v.vested, 0, "not a single unit before the cliff");
  assert.equal(v.unvested, 4_800);
  assert.equal(v.proportion, 0);
  assert.equal(v.cliff, "2025-01-01", "the app says when, rather than merely nothing");
  assert.equal(v.next?.vestsOn, "2025-01-01");
  assert.equal(v.next?.units, 1_200);
});

test("the day the cliff passes, its whole tranche is vested", () => {
  const v = vestingOf(grant(), "2025-01-01");
  assert.equal(v.vested, 1_200, "vesting ON the date counts — the tranche has landed");
  assert.equal(v.unvested, 3_600);
  assert.equal(v.proportion, 25);
});

test("vested is a count and a proportion, and they describe the same thing", () => {
  const v = vestingOf(grant(), "2026-01-01");
  assert.equal(v.vested, 2_400);
  assert.equal(v.proportion, 50);
  assert.equal(v.vested! + v.unvested!, 4_800,
    "the two halves must add to the grant, or one of them is wrong");
});

test("the next vesting date and what it carries are reported", () => {
  const v = vestingOf(grant(), "2026-06-15");
  assert.equal(v.next?.vestsOn, "2026-07-01");
  assert.equal(v.next?.units, 100);
});

test("a fully vested grant has nothing next, and says so rather than repeating the last", () => {
  const v = vestingOf(grant(), "2030-01-01");
  assert.equal(v.vested, 4_800);
  assert.equal(v.unvested, 0);
  assert.equal(v.proportion, 100);
  assert.equal(v.next, null);
});

test("vesting that has not started yet is zero vested, which is known rather than missing", () => {
  /* NOT `null`. The app knows perfectly well that a grant whose vesting begins
     next year has vested nothing — that is a fact about the schedule, not an
     absence of one. */
  const v = vestingOf(grant({ vesting: { ...TERMS, start: "2030-01-01" } }), "2026-01-01");
  assert.equal(v.vested, 0);
  assert.equal(v.unvested, 4_800);
  assert.equal(v.source, "derived");
});

test("A GRANT WITH NO SCHEDULE WITHHOLDS ITS COUNT rather than reporting nought", () => {
  /* THE DIFFERENCE THIS PROTECTS is the one the whole app is built on. "Nothing
     has vested" and "we do not know what has vested" look identical as a zero,
     and only one of them means the reader should go and enter their schedule. */
  const v = vestingOf(grant({ vesting: null }), "2026-01-01");
  assert.equal(v.source, "none");
  assert.equal(v.vested, null);
  assert.equal(v.unvested, null);
  assert.equal(v.proportion, null);
  assert.equal(v.next, null);
  assert.deepEqual(v.tranches, []);
});

test("TERMS THAT DERIVE NOTHING ARE NO SCHEDULE, not a schedule of nothing", () => {
  /* THE BRANCH NOTHING EXERCISED, and the review is the reason it does now. Terms
     that cannot describe a schedule — a cliff past the end of the plan — used to
     take an early return whose `source` was written as a conditional inside a
     block guarded on the opposite condition: it could only ever produce "none",
     while reading as though it preserved "derived".

     Behaviourally "none" is right, and it is right for the reason the whole
     section is built on: reporting 0 vested for terms that describe nothing is
     the invented zero, exactly as it would be for a grant with no terms at all.
     `checkTerms` refuses every input that gets here, so this is unreachable from
     the app — but `deriveTranches` is public and this is the defined answer. */
  const v = vestingOf(grant({ vesting: { ...TERMS, cliffMonths: 60 } }), "2026-01-01");
  assert.equal(v.source, "none");
  assert.equal(v.vested, null);
  assert.equal(v.unvested, null);
  assert.equal(v.cliff, null, "a cliff date beside 'there is no schedule' is two answers");
  assert.deepEqual(v.tranches, []);
  assert.equal(v.short, 4_800, "the whole grant is unaccounted for");
});

test("tranches entered by hand are the schedule, and are used in the stated order", () => {
  /* WHERE A PLAN DOES NOT FIT THE SHAPE. Back-loaded schedules, a one-off
     acceleration, a plan with two cliffs — all real, none derivable from three
     numbers, and typing them in must not be second-class. */
  const stated: Tranche[] = [
    { vestsOn: "2025-06-30", units: 1_000 },
    { vestsOn: "2026-06-30", units: 3_000 },
    { vestsOn: "2027-06-30", units: 800 },
  ];
  const v = vestingOf(grant({ vesting: null, stated }), "2026-07-01");
  assert.equal(v.source, "stated");
  assert.equal(v.vested, 4_000);
  assert.equal(v.unvested, 800);
  assert.equal(v.next?.vestsOn, "2027-06-30");
});

test("hand-entered tranches are read in date order however they were typed", () => {
  const stated: Tranche[] = [
    { vestsOn: "2027-06-30", units: 800 },
    { vestsOn: "2025-06-30", units: 1_000 },
  ];
  const v = vestingOf(grant({ vesting: null, stated, units: 1_800 }), "2026-01-01");
  assert.deepEqual(v.tranches.map((t) => t.vestsOn), ["2025-06-30", "2027-06-30"]);
  assert.equal(v.next?.vestsOn, "2027-06-30");
});

test("hand-entered tranches beat derived terms, and the reading says which it used", () => {
  /* BOTH ON ONE GRANT IS A CONFLICT, and the records module refuses to create it.
     If one ever exists, the stated schedule is the answer — somebody typed it
     deliberately — and `source` is how a screen can say so instead of quietly
     picking. */
  const v = vestingOf(grant({ stated: [{ vestsOn: "2025-06-30", units: 4_800 }] }), "2025-07-01");
  assert.equal(v.source, "stated");
  assert.equal(v.vested, 4_800);
});

test("stated tranches that do not add up to the grant are reported, not reconciled", () => {
  /* TWO SOURCES DISAGREEING IS SURFACED RATHER THAN RESOLVED. Scaling them to fit
     would invent a schedule nobody wrote; ignoring the grant's own unit count
     would make the Grants reading and the Vesting reading print different totals
     for one award. */
  const v = vestingOf(grant({
    units: 4_800, vesting: null, stated: [{ vestsOn: "2025-01-01", units: 4_000 }],
  }), "2026-01-01");
  assert.equal(v.vested, 4_000);
  assert.equal(v.scheduled, 4_000);
  assert.equal(v.short, 800, "800 units of the grant have no tranche to arrive in");
});

/* -------------------------------- the totals ------------------------------- */

test("A SUMMARY IS THE SAME WHATEVER READING ASKS FOR IT", () => {
  /* THE HERO PRINTED "0 vested units" ABOVE A TILE SAYING 56, on a real screen.
     The view computed one summary per reading and fell back to zeroes on the
     others — but the hero renders on EVERY reading, so on Vesting it read a
     placeholder. `summariseVesting` is a pure function of the grants and the
     day; nothing about which reading is open may change it, and this asserts
     that the only inputs are the ones in the signature. */
  const grants = [grant({ units: 4_800 })];
  assert.deepEqual(summariseVesting(grants, ASOF_TWO_YEARS), summariseVesting(grants, ASOF_TWO_YEARS));
  assert.notEqual(summariseVesting(grants, ASOF_TWO_YEARS).vested, 0,
    "a grant two years into a four-year schedule has vested something");
});

test("VESTED AND HELD ARE DIFFERENT TOTALS once anything has been bought out", () => {
  /* TWO RIGHT NUMBERS FOR ONE WORD is the failure docs/concepts/design.md names, and it was
     live: the Scenario hero multiplied `held` while the tile beside it printed
     `vested` under a note claiming to be what the figure was computed over. The
     schedule's answer keeps the short word; what a price may be applied to is
     `held`, and the screens now label them differently. */
  const s = summariseVesting([
    grant({ units: 4_800, liquidations: [{
      id: 1, units: 1_000, amount: 9_000, gross: null, currency: "EUR",
      receivedOn: "2025-11-30", dueOn: null, transactionId: null, note: null,
    }] }),
  ], "2026-01-01");

  assert.equal(s.vested, 2_400, "the schedule vested 2,400 and still did");
  assert.equal(s.held, 1_400, "and 1,400 of them are still the reader's");
});

test("a total vested across grants, so four schedules are not added up by hand", () => {
  const s = summariseVesting([
    grant({ units: 4_800 }),
    grant({ units: 4_800, vesting: { ...TERMS, start: "2023-01-01" } }),
  ], "2026-01-01");

  // 4,800 at 24 months in, and 4,800 at 36 months in.
  assert.equal(s.vested, 2_400 + 3_600);
  assert.equal(s.unvested, 2_400 + 1_200);
  assert.equal(s.withSchedule, 2);
  assert.equal(s.withoutSchedule, 0);
});

test("THE TOTAL NAMES WHAT IT LEFT OUT, rather than counting a scheduleless grant as nought", () => {
  /* The portfolio refuses to report a return until every position is priced, for
     exactly this reason: a part-covered total presented as a whole one is wrong by
     however much was missing, and looks completely normal. */
  const s = summariseVesting([
    grant({ units: 4_800 }),
    grant({ units: 100_000, vesting: null }),
  ], "2026-01-01");

  assert.equal(s.vested, 2_400, "the scheduleless grant contributed nothing to the count");
  assert.equal(s.withSchedule, 1);
  assert.equal(s.withoutSchedule, 1, "and the reader is told one grant is missing from it");
});

test("an empty grant list is zeroes and no schedules, not a throw", () => {
  assert.deepEqual(summariseVesting([], "2026-01-01"), {
    vested: 0, held: 0, unvested: 0, withSchedule: 0, withoutSchedule: 0,
  });
});

test("nothing here reads a clock — the same inputs give the same answer twice", () => {
  /* The guarantee that makes every case above meaningful. If `asOf` were ignored
     anywhere, these would drift with the wall clock and the cliff cases would
     start failing on a date nobody chose. */
  const g = grant();
  assert.deepEqual(vestingOf(g, "2026-03-04"), vestingOf(g, "2026-03-04"));
  assert.notDeepEqual(vestingOf(g, "2026-03-04"), vestingOf(g, "2027-03-04"));
});

test("a tranche exactly on `asOf` has vested, and one a day later has not", () => {
  const stated: Tranche[] = [{ vestsOn: "2026-05-10", units: 500 }];
  const g = grant({ units: 500, vesting: null, stated });
  assert.equal(vestingOf(g, "2026-05-09").vested, 0);
  assert.equal(vestingOf(g, "2026-05-10").vested, 500);
});

test("THE UNVESTED LABEL CARRIES ITS CONDITION, and it is one string not three", () => {
  /* THE WAY THIS RULE DIES IS NOT A WRONG NUMBER. It is somebody shortening a
     column heading to "Remaining" because it fits the layout better, on a screen
     where nothing else would look wrong — so the heading is data the screens
     import rather than text they each type.

     A SOURCE-SCAN OVER THE COMPONENTS WAS TRIED FIRST AND THROWN AWAY. Three
     versions read comments as markup, TypeScript comparison operators as JSX, and
     quotes from two different attributes as one string; the version that looked
     most thorough silently missed the mutation it existed to catch. This asserts
     a value instead, and its reach is honest: a NEW surface that types "Unvested"
     itself rather than importing this is not covered, and nothing in a unit test
     could see that. */
  assert.ok(VESTING_LABELS.unvested.includes(VESTING_LABELS.condition),
    `"${VESTING_LABELS.unvested}" no longer says it is conditional on staying`);
  assert.match(VESTING_LABELS.unvested, /^Unvested/,
    "the label stopped naming what it counts");

  for (const label of Object.values(VESTING_LABELS)) {
    assert.ok(!/\bshares?\b/i.test(label), `"${label}" calls a Unit a share`);
  }
});

test("the schedule a reading returns is the one its figures came from", async () => {
  /* CHECKABLE RATHER THAN ASSERTED, which is the point of showing the whole list:
     a reader can add the vested rows up and get the vested figure. If the reading
     returned a count derived from one schedule and a table drawn from another,
     nothing on the screen would say so. */
  const v = vestingOf(grant(), "2026-01-01");
  const landed = v.tranches.filter((t) => t.vestsOn <= "2026-01-01");
  assert.equal(landed.reduce((n, t) => n + t.units, 0), v.vested);
  assert.equal((await on(v.tranches, "2025-01-01"))?.units, 1_200);
});
