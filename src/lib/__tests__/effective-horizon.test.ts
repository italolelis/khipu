import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PREFERENCES, effectiveHorizon, yearsUntil } from "@/lib/preferences";
import { profileBrief } from "@/lib/profile";
import type { Profile } from "@/lib/profile";

/* The horizon is mostly the years until retirement, so a saved date wins over a typed
   figure; the typed one is the fallback. These pin the derivation at its edges. */
const TODAY = "2026-06-15";

test("no date, a malformed date and a past date derive nothing", () => {
  assert.equal(yearsUntil("", TODAY), undefined);
  assert.equal(yearsUntil("soon", TODAY), undefined);
  assert.equal(yearsUntil("2020-01-01", TODAY), undefined);
});

test("today is not in the future, so it derives nothing", () => {
  assert.equal(yearsUntil(TODAY, TODAY), undefined);
});

test("whole years count only when completed", () => {
  assert.equal(yearsUntil("2036-06-15", TODAY), 10);
  assert.equal(yearsUntil("2036-06-14", TODAY), 9);
  assert.equal(yearsUntil("2036-12-31", TODAY), 10);
});

test("a date under a year away is one year, never zero", () => {
  assert.equal(yearsUntil("2026-06-16", TODAY), 1);
  assert.equal(yearsUntil("2027-06-14", TODAY), 1);
});

test("effectiveHorizon prefers the saved date and says which it used", () => {
  const withDate = { ...DEFAULT_PREFERENCES, horizonYears: 15, retirementDate: "2036-06-15" };
  assert.deepEqual(effectiveHorizon(withDate, TODAY), { years: 10, basis: "retirement-date" });
  assert.deepEqual(effectiveHorizon(DEFAULT_PREFERENCES, TODAY), { years: 15, basis: "typed" });
  const past = { ...DEFAULT_PREFERENCES, retirementDate: "2020-01-01" };
  assert.deepEqual(effectiveHorizon(past, TODAY), { years: 15, basis: "typed" });
});

test("profileBrief reads the derived horizon, not the typed one", () => {
  const future = `${new Date().getFullYear() + 20}-12-31`;
  const p = {
    currency: "EUR", marginalRate: null, taxNotes: "",
    preferences: { ...DEFAULT_PREFERENCES, horizonYears: 3, retirementDate: future },
  } as unknown as Profile;
  assert.match(profileBrief(p), /about (19|20) years/);
  const typed = { ...p, preferences: { ...p.preferences, retirementDate: "" } } as Profile;
  assert.match(profileBrief(typed), /about 3 years/);
});
