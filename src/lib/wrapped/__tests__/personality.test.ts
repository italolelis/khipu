import assert from "node:assert/strict";
import { test } from "node:test";
import { spendChangeOf, TOO_FEW_CHANGES } from "@/lib/wrapped/personality";

/* ---------------------------------------------------------------------------
   THE EGG'S REASON SAYS WHAT THE CHECK CHECKS (review of #158).

   It said "fewer than four whole months of spending in a row", but the check
   counts month-to-month CHANGES: a whole month compared with the whole month
   before it, when that one had spending. Four months in a row with an empty
   February are two changes, and were withheld under a reason that was false;
   three pairs scattered over the year are three changes, and are measured.
--------------------------------------------------------------------------- */

const months = (spent: Record<string, number>) => Object.entries(spent).map(([month, s]) => ({ month, spent: s }));

test("four whole months in a row with one of them empty are too few changes, and the reason does not say otherwise", () => {
  const f = spendChangeOf(months({ "2026-01": 1000, "2026-02": 0, "2026-03": 1000, "2026-04": 1100 }));
  assert.deepEqual(f, { kind: "withheld", reason: TOO_FEW_CHANGES });
  assert.doesNotMatch(TOO_FEW_CHANGES, /in a row|four/);
  assert.match(TOO_FEW_CHANGES, /fewer than three/);
});

test("three changes are enough wherever they fall in the year, with no four months in a row", () => {
  const f = spendChangeOf(months({ "2026-01": 1000, "2026-02": 1200, "2026-04": 1000, "2026-05": 1000, "2026-07": 1000, "2026-08": 1100 }));
  assert.deepEqual(f, { kind: "known", value: 10 });
});

test("the story fixtures obey the rules: each animal is what its figures make, and the money card shows the rate the animal was read from", async () => {
  /* Review of #158: the share and summary fixtures drew a Beaver (a Keeper, 20% or
     more) beside "You saved 18%", so a test could pass on a story Khipu cannot tell. */
  const { personalityOf } = await import("@/lib/wrapped/personality");
  const f = await import("@/views/__tests__/wrapped-fixture");
  for (const p of [f.BEAVER, f.OTTER, f.CAMEL, f.EGG, f.SQUIRREL, f.OWL, f.BEE, f.FOX, f.DOLPHIN]) {
    assert.deepEqual(personalityOf(p.savingsRate, p.spendChange, p.investedShare), p);
    assert.deepEqual(f.wrapped({ personality: p }).facts.money.savingsRate, p.savingsRate);
  }
});
