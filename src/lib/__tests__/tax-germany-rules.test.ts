import assert from "node:assert/strict";
import { test } from "node:test";
import { deemedReceived, monthFactor, vorabpauschalePerUnit } from "@/lib/tax/germany/vorabpauschale";
import { ownershipShare, shareWorking } from "@/lib/tax/share";
import { GERMANY } from "@/lib/tax/jurisdictions";
import { freigrenzeFor, inPrivateSalePeriod } from "@/lib/tax/germany/crypto";

/* ---------------------------------------------------------------------------
   THE GERMAN PACK'S FORM RULES, AS PURE FUNCTIONS (#47). Facts in, figures out,
   at the boundaries statute arithmetic turns on. Expected values are worked by
   hand from the statute's wording, not recomputed the way the code does.
   Invented prices.
--------------------------------------------------------------------------- */

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("the Vorabpauschale is 70% of the Basiszins on the first price, when the year gained more than that", () => {
  /* 100 x 0.7 x 2.53% = 1.771; the year gained 10, so no cap. */
  const v = vorabpauschalePerUnit({ firstPrice: 100, lastPrice: 110, distributionsPerUnit: 0, basiszinsPct: 2.53 });
  close(v.perUnit, 1.771);
});

test("THE CAP: a year that gained less than the Basisertrag is taxed on the gain, not the Basisertrag", () => {
  /* 100 x 0.7 x 3.2% = 2.24, but the year gained only 0.50. */
  const v = vorabpauschalePerUnit({ firstPrice: 100, lastPrice: 100.5, distributionsPerUnit: 0, basiszinsPct: 3.2 });
  close(v.perUnit, 0.5);
  assert.ok(v.workings.some((w) => /capped/.test(w)));
});

test("a year that lost money has no Vorabpauschale, and never a negative one", () => {
  const v = vorabpauschalePerUnit({ firstPrice: 100, lastPrice: 90, distributionsPerUnit: 1, basiszinsPct: 3.2 });
  close(v.perUnit, 0);
});

test("distributions come off the Basisertrag, and covering it leaves nothing", () => {
  close(vorabpauschalePerUnit({ firstPrice: 100, lastPrice: 110, distributionsPerUnit: 1, basiszinsPct: 2.53 }).perUnit, 0.771);
  close(vorabpauschalePerUnit({ firstPrice: 100, lastPrice: 110, distributionsPerUnit: 2, basiszinsPct: 2.53 }).perUnit, 0);
});

test("THE MONTH OF PURCHASE: one twelfth off for each full month before it, and none for a unit held all year", () => {
  /* Bought in March: January and February are the full months before it. */
  close(monthFactor("2025-03-15", 2025), 10 / 12);
  close(monthFactor("2025-01-31", 2025), 1);
  close(monthFactor("2025-12-01", 2025), 1 / 12);
  close(monthFactor("2024-12-31", 2025), 1);
});

test("it is deemed received on the first working day of the following year", () => {
  /* 2 January 2027 is a Saturday: the BMF's own letter names 4 January 2027. */
  assert.equal(deemedReceived(2026), "2027-01-04");
  assert.equal(deemedReceived(2024), "2025-01-02");
});

test("THE JOINT-ACCOUNT DEFAULT: a joint account the reader has not set is half theirs, and says why", () => {
  const forms = GERMANY.forms!;
  const joint = ownershipShare({ joint: true, ownershipShare: null }, forms);
  assert.deepEqual(joint, { share: 0.5, basis: "JOINT_DEFAULT", authority: "§430 BGB" });
  assert.match(shareWorking("Joint savings", joint)!, /50%.*§430 BGB/);

  assert.deepEqual(ownershipShare({ joint: true, ownershipShare: 0.3 }, forms), { share: 0.3, basis: "READER", authority: null });
  assert.deepEqual(ownershipShare({ joint: false, ownershipShare: null }, forms), { share: 1, basis: "WHOLE", authority: null });
  assert.equal(shareWorking("Current account", ownershipShare({ joint: false, ownershipShare: null }, forms)), null);
});

/* --- #49 CRYPTO, ANLAGE SO ------------------------------------------------- */
test("THE ONE-YEAR BOUNDARY IS THE END OF THE ANNIVERSARY DAY: a sale on it is inside, the day after is outside", () => {
  /* Bought 10 March 2025: the period ends at the end of 10 March 2026 (§188 Abs. 2 BGB). */
  assert.equal(inPrivateSalePeriod("2025-03-10", "2026-03-09"), true);
  assert.equal(inPrivateSalePeriod("2025-03-10", "2026-03-10"), true);
  assert.equal(inPrivateSalePeriod("2025-03-10", "2026-03-11"), false);
  assert.equal(inPrivateSalePeriod("2025-03-10", "2025-03-10"), true);
});

test("a purchase on 29 February ends on the last day of February, as the statute counts a missing day", () => {
  assert.equal(inPrivateSalePeriod("2024-02-29", "2025-02-28"), true);
  assert.equal(inPrivateSalePeriod("2024-02-29", "2025-03-01"), false);
});

test("THE EXEMPTION LIMIT IS A DATED FIGURE, and a year with none declared has none", () => {
  assert.deepEqual(freigrenzeFor(2025), { amount: 1000, authority: "§23 Abs. 3 Satz 5 EStG" });
  assert.equal(freigrenzeFor(2018), null);
});
/* --- end #49 --- */
