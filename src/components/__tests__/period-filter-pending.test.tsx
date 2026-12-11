import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PeriodFilter } from "@/components/PeriodFilter";
import type { MonthRef } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   Switching month is a NAVIGATION, so it takes as long as the page takes.

   WHAT THIS IS FOR. `Cashflow`'s month lives in `?month=`, deliberately — it
   survives a reload and the back button goes back a month. The cost is that a
   click is a server round trip, and until now nothing said so: the arrow did
   not move, the figures did not change, and the month eventually switched. A
   reader cannot tell that from a dead button, so they click it again.

   THE STATE IS A PROP AND NOT A HOOK, which is what makes it testable at all.
   `useTransition` lives in `Cashflow`, where the navigation is; this component
   is handed the answer. Under `renderToStaticMarkup` a hook's pending state is
   always false — a transition cannot be in flight on a server render — so a
   component that owned the hook could only ever be tested in its resting
   state, which is the state that was already fine.

   WHY `disabled` AND NOT ONLY A SPINNER. Both were asked for and they solve
   different halves: the spinner tells the reader the wait is real, and the
   disabled control stops a second click queueing a second navigation to a month
   they have already left.
--------------------------------------------------------------------------- */

const MONTHS: MonthRef[] = [
  { id: "2026-03", label: "March 2026", coverage: "full", derived: false },
  { id: "2026-02", label: "February 2026", coverage: "full", derived: false },
  { id: "2026-01", label: "January 2026", coverage: "partial", derived: false },
];

const draw = (pending: boolean) => renderToStaticMarkup(
  <PeriodFilter periods={MONTHS} value="2026-02" closedThrough="2026-03" onChange={() => {}} pending={pending} />,
);

/** Every `<button>` in the markup, with its attributes, so `disabled` is checkable. */
const buttons = (html: string) => html.match(/<button[^>]*>/g) ?? [];

/**
 * The one arrow whose `aria-label` starts with `direction`.
 *
 * BY LABEL AND NOT BY COUNT, which review caught. The first version asserted
 * that at least two buttons were enabled -- and at rest there are three (both
 * arrows and the menu trigger), so disabling an arrow left the count at two and
 * the test green. That is exactly the failure its own comment claimed to guard,
 * which is the tell for a test asserting a proxy for its property.
 */
const arrow = (html: string, direction: "Previous" | "Next") =>
  buttons(html).find((b) => b.includes(`aria-label="${direction} month`));

test("AT REST, BOTH ARROWS WORK \u2014 which is the state that must not regress", () => {
  const html = draw(false);
  /* The fixture has a month either side of the value on purpose: an arrow is
     also disabled at the ends of the history, and a test that could not tell
     those two reasons apart would pass on a permanently disabled control. */
  for (const direction of ["Previous", "Next"] as const) {
    const button = arrow(html, direction);
    assert.ok(button, `no ${direction} arrow rendered, so this test asserts nothing about it`);
    assert.ok(
      !button.includes("disabled"),
      `the ${direction} arrow is disabled at rest with a month available in that direction`,
    );
  }
  assert.doesNotMatch(html, /aria-busy/, "nothing is loading, so nothing should claim to be");
  assert.doesNotMatch(html, /animate-spin/, "no spinner at rest");
});

test("WHILE THE MONTH IS LOADING, THE CONTROLS SAY SO AND REFUSE A SECOND CLICK", () => {
  const html = draw(true);

  /* EVERY button, not just the arrows: the two arrows and the trigger are all
     rendered here, and the trigger matters most -- a menu that still opened
     while the answer was on its way would offer twelve more ways to ask for a
     different month. The menu's own cells are absent from this markup because a
     closed menu renders none; they carry `disabled={pending}` as belt and
     braces, for the reason given where they are defined. An earlier version of
     this comment said they "cannot be chosen", which was not then true. */
  const clickable = buttons(html).filter((b) => !b.includes("disabled"));
  assert.equal(
    clickable.length, 0,
    `${clickable.length} control(s) were still clickable while loading: ${clickable.join(" ")}`,
  );

  /* THE REASON, NOT ONLY THE DISABLED STATE. A disabled control with no
     explanation reads as broken \u2014 which is the complaint this started from,
     one step further on. `aria-busy` is what a screen reader gets, and
     `(dashboard)/loading.tsx` already uses it for the same purpose. */
  assert.match(html, /aria-busy/, "a busy control must announce it, not just refuse clicks");
  /* A NAME, NOT ONLY THE FLAG, which review caught. Every control inside is
     disabled while busy, so focus drops to the body -- and `aria-busy` on an
     unnamed, role-less div announces nothing at all. `(dashboard)/loading.tsx`
     pairs the two for the same reason. */
  assert.match(html, /aria-label="Loading month"/,
    "aria-busy on an unnamed element announces nothing; it needs a name");
  assert.match(html, /animate-spin/, "a visible indication that the wait is real");
});

test("AND THE MONTH ON SCREEN IS STILL NAMED, because it is still the month on screen", () => {
  /* The figures behind this are last month's until the navigation lands.
     Replacing the label with a spinner would claim the reader had already
     arrived somewhere, and they have not. */
  assert.match(draw(true), /February 2026/);
});
