import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { createEmployer, createGrant } from "@/lib/equity-records";
import { equityPresentation } from "@/lib/equity-present";

/* ---------------------------------------------------------------------------
   Every grant from every employer, on one axis, in one currency.

   THE AGGREGATE IS WHERE THE CURRENCY MISTAKE HIDES. Per grant the figures are in
   the grant's own money and nothing can go wrong; the moment two are added the
   only thing standing between the reader and a meaningless number is that both
   were converted first, at each one's own price date. A silent 1:1 here would
   produce a chart that looked entirely correct — which is why the merge itself is
   pure and cannot reach for a rate, and why this file checks the conversion
   happened rather than trusting the shape.

   AND WHERE THE OMISSION HIDES. A grant with no price, or one whose currency has
   no rate on the day, cannot be drawn — and a chart that quietly left it out would
   end at a figure the table above disagrees with, with nothing on screen to say
   which one is lying. Every grant that is not in the drawing is named.

   THE CURRENCY IS XDR AND NOT XTS, WHICH IS DELIBERATE AND WAS LEARNED HERE. The
   test database is shared and `fx_rates` is global to it, so a rate is not
   test-local: this file first planted XTS on 2026-01-01 — the same code and the
   same day `equity-liquidation.test.ts` plants a different rate for — and whichever
   suite inserted first silently won, breaking a payout total by 3× in a file that
   had not been touched. A reserved code is not enough; it has to be a code no
   other suite has claimed. (The rate is a fact about a currency and a day, so
   scoping it per user is not available.)
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its user row and its FX rates with the SQLite query
   builder off `@/db`, so `npm run test:pg` could not get past the first line,
   and `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The
   suite's value is that flipping one environment variable re-runs every
   existing assertion against a different database." Not one assertion below is
   changed; only where the rows come from.

   THE FX RATE GOES THROUGH `shared`, NOT THROUGH `store`, and the distinction
   is the one `src/domain/global.ts` argues: `fx_rates` carries no `user_id`, so
   there is no identity to scope it by and a `Scope` would be a lie about it.
   `record` upserts on `(quote, date)`, which is the same `onConflictDoNothing`
   the statement it replaces relied on — a rate already planted by another file
   is left alone.
--------------------------------------------------------------------------- */

const USER = "e9017600-9999-4999-8999-999999999999";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "aggregate@example.invalid" });
(await saveProfile(scope, { currency: "EUR" }));

/** Two annual tranches, both long past, so every bar has landed. */
const VESTED = { start: "2020-01-01", cliffMonths: 12, totalMonths: 24, intervalMonths: 12 };
/** Starts later and runs longer, so its dates interleave with nothing. */
const RUNNING = { start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 12 };

const ASOF = "2026-06-01";

const acme = (await createEmployer(scope, {
  name: "Acme GmbH",
  price: { sharePrice: 10, currency: "EUR", on: "2026-01-01", source: "round" },
}));
const bolt = (await createEmployer(scope, {
  name: "Bolt Ltd",
  price: { sharePrice: 4, currency: "XDR", on: "2026-01-01", source: "round" },
}));

/* A rate for the second employer's currency, on the date its price is dated —
   which is the only date the conversion is allowed to use. EUR is the pivot, so
   the row is units of XDR per euro: half of one, making an XDR worth €2. */
await scope.shared.fx.record([{ quote: "XDR", date: "2026-01-01", rate: 0.5 }]);

(await createGrant(scope, {
  employerId: acme, kind: "vsop", units: 1_000, grantedOn: "2020-01-01",
  currency: "EUR", strike: 0, vesting: VESTED,
}));
(await createGrant(scope, {
  employerId: bolt, kind: "esop", units: 400, grantedOn: "2024-01-01",
  currency: "XDR", strike: 0, vesting: RUNNING,
}));

const data = (await equityPresentation(scope, ASOF));

test("two employers, two currencies, one axis", () => {
  /* Acme vests 500 in 2021 and 500 in 2022; Bolt vests 100 a year from 2025 to
     2028. Five distinct dates, in order, and no date invented between them. */
  assert.deepEqual(data.curve.map((p) => p.on), [
    "2021-01-01", "2022-01-01", "2025-01-01", "2026-01-01", "2027-01-01", "2028-01-01",
  ]);
});

test("CONVERTED BEFORE IT IS SUMMED, at each price's own date", () => {
  /* Acme: 1,000 units × €10 = €10,000, all of it landed by 2022.
     Bolt: 4 XDR a unit at a rate of 2 is €8 a unit — so each 100-unit tranche
     adds €800, and a chart that had added the raw XDR would show €400 steps. */
  const byDate = new Map(data.curve.map((p) => [p.on, p.value]));
  assert.equal(byDate.get("2022-01-01"), 10_000, "Acme alone, in euros");
  assert.equal(byDate.get("2025-01-01"), 10_800, "plus Bolt's first tranche, converted");
  assert.equal(byDate.get("2028-01-01"), 13_200, "and all four of them");
});

test("A GRANT HOLDS ITS VALUE ON DATES IT DOES NOT VEST", () => {
  /* Acme has no tranche in 2025 and does not vanish from the chart that year. A
     merge that only summed the series with a point on each date would draw a
     collapse nothing in the data explains. */
  const byDate = new Map(data.curve.map((p) => [p.on, p.units]));
  assert.equal(byDate.get("2025-01-01"), 1_100, "Acme's 1,000, still held, plus Bolt's 100");
});

test("solid only where every grant has landed", () => {
  const landed = new Map(data.curve.map((p) => [p.on, p.landed]));
  assert.equal(landed.get("2026-01-01"), true, "both grants are behind today");
  assert.equal(landed.get("2027-01-01"), false, "Bolt has not got there yet");
});

test("THE LAST BAR IS THE TILE PRINTED ABOVE IT", () => {
  /* The card shows "by the end of vesting" as a figure and then draws a chart
     ending at it. Two answers to one question on one card is the disagreement
     this codebase surfaces rather than resolves quietly. */
  assert.equal(data.curve.at(-1)!.value, data.curveIfYouStay);
  assert.equal(data.curveIfYouStay, data.totalIfYouStay,
    "and with nothing excluded, the whole-section figure too");
});

test("the vested total is the section's, not something the chart re-derives", () => {
  /* Acme is fully vested (€10,000); Bolt has 200 of 400 units vested by June
     2026, at €8 apiece. */
  assert.equal(data.total, 11_600);
});

test("A GRANT THAT CANNOT BE DRAWN IS NAMED, NOT DROPPED", async () => {
  /* An employer with no price on file: the section already withholds its figure,
     and the chart has to say the same thing rather than ending lower for a reason
     the reader cannot see. */
  const quiet = (await createEmployer(scope, { name: "Quiet AG" }));
  (await createGrant(scope, {
    employerId: quiet, kind: "rsu", units: 999, grantedOn: "2024-01-01",
    currency: "EUR", vesting: RUNNING,
  }));

  const after = (await equityPresentation(scope, ASOF));
  assert.deepEqual(after.curveExcluded.map((e) => e.employer), ["Quiet AG"]);
  assert.match(after.curveExcluded[0]!.why, /price/,
    "and the reason is the one the row withheld for, not a guess from counts");
  assert.deepEqual(after.curve, data.curve, "the drawing itself is unchanged");
  assert.equal(after.curveIfYouStay, data.curveIfYouStay,
    "the figure the chart is checked against covers the drawn grants only");
});
