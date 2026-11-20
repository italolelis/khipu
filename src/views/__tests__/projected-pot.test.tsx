import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, mockNavigation, render, text } from "./render";

mockNavigation("/goals/retirement");

const { ProjectedPot } = await import("@/components/goals/ProjectedPot");
import type { ProvisionItem } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   "Save as my plan" on the projected pot (khipu-private#434, ADR-0033).

   THE CARD IS WHERE THE FIVE ASSUMPTIONS ARE SAVED, so what the markup must say
   is when it offers to: only when what the reader tried differs from what is
   saved. A Save that is always there cannot be told from one that did something,
   and a Reset that is always there is a button with nothing to go back to.

   `tried` is the card's seam for "the reader has already typed": server-rendered
   markup has no keystrokes, so without it the changed state could not be drawn.
--------------------------------------------------------------------------- */

const item: ProvisionItem = {
  id: "p1", name: "Employer scheme", basis: "reported", provider: "private", value: 18_000,
  valueDate: "2026-03-31", marketValue: null, unpriced: [], withheld: null,
};

const saved = { realReturn: 3, monthlyFunding: 200, retirementDate: "2055-06-30" };
const savedTarget = { targetMonthlyIncome: 2000, withdrawalRate: 4 };

const draw = (tried?: React.ComponentProps<typeof ProjectedPot>["tried"]) =>
  text(render(
    <ProjectedPot
      provision={[item]} defaults={saved} shortfallDefaults={savedTarget}
      today="2026-01-01" currency="EUR" tried={tried}
    />,
  ));

test("WITH NOTHING TRIED THE CARD OFFERS NEITHER SAVE NOR RESET", () => {
  const out = draw();
  assert.doesNotMatch(out, /Save as my plan/);
  assert.doesNotMatch(out, /Reset/);
});

test("A TRIED VALUE THAT DIFFERS FROM THE SAVED PLAN OFFERS SAVE AND RESET", () => {
  const out = draw({ rate: "5" });
  assert.match(out, /Save as my plan/);
  assert.match(out, /Reset to my saved plan/);
});

test("TRYING THE SAVED VALUES AGAIN IS NOT A DIFFERENCE", () => {
  assert.doesNotMatch(draw({ rate: "3", funding: "200", withdrawal: "4" }), /Save as my plan/);
});

test("THE SAME NUMBER TYPED ANOTHER WAY IS NOT A DIFFERENCE", () => {
  assert.doesNotMatch(draw({ rate: "3.00", funding: "200.0", withdrawal: "4.0" }), /Save as my plan/);
});

test("NO PLACEHOLDER REACHES THE SCREEN, SAVED OR TRIED", () => {
  for (const out of [draw(), draw({ rate: "5", date: "" })]) {
    assert.doesNotMatch(out, FORBIDDEN);
  }
});
