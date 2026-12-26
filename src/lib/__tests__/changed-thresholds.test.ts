import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import { changedThresholds, THRESHOLD_FIELDS, type ThresholdsState } from "@/lib/profile-cards";

/* khipu-private#437: which Thresholds the reader has moved off their defaults. Expected values are
   literals from DEFAULT_PREFERENCES' documented defaults, not recomputed. */

test("NONE CHANGED: THE LIST IS EMPTY", () => {
  assert.deepEqual(changedThresholds({ ...DEFAULT_PREFERENCES }), []);
});

test("ONE CHANGED: ONLY THAT ONE, WITH ITS DEFAULT BESIDE IT", () => {
  const out = changedThresholds({ ...DEFAULT_PREFERENCES, concentrationWarn: 40 });
  assert.equal(out.length, 1);
  assert.equal(out[0].key, "concentrationWarn");
  assert.equal(out[0].value, 40);
  assert.equal(out[0].defaultValue, 25);
});

test("ALL CHANGED: ALL THREE, IN FIELD ORDER", () => {
  const out = changedThresholds({
    ...DEFAULT_PREFERENCES,
    idleCashRate: 2, cashBenchmarkRate: 3, concentrationWarn: 30,
  });
  assert.deepEqual(out.map((c) => c.key), THRESHOLD_FIELDS.map((f) => f.key));
  assert.equal(out.length, 3);
});

test("THE HIGH-INTEREST DEBT RATE IS NOT A THRESHOLD THE CARD OFFERS", () => {
  // Nothing reads it since Goals left (ADR-0044): a moved value is stored, not listed.
  assert.ok(!THRESHOLD_FIELDS.some((f) => (f.key as string) === "highInterestRate"));
  assert.deepEqual(changedThresholds({ ...DEFAULT_PREFERENCES, highInterestRate: 9 } as ThresholdsState), []);
});

test("A VALUE PUT BACK TO ITS DEFAULT LEAVES THE LIST", () => {
  const moved = { ...DEFAULT_PREFERENCES, idleCashRate: 2 };
  assert.equal(changedThresholds(moved).length, 1);
  assert.deepEqual(changedThresholds({ ...moved, idleCashRate: 1 }), []);
});
