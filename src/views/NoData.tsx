import type { ReactNode } from "react";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Section } from "@/components/ui/section";

/* ---------------------------------------------------------------------------
   A view that is built, and has nothing to read yet.

   THE PAGE CONTRACT WAS ONLY EVER APPLIED TO THE POPULATED STATE, and that is
   the bug this file exists to close. Measured on an empty database: Cashflow,
   Net worth, Portfolio and the overview rendered NO `h1` and no hero at all,
   while the other eight routes put theirs at y=102. Each of the four
   early-returned a bare `Empty` before reaching `Page` — locally reasonable,
   and collectively the exact "seven screens looked like seven products" failure
   docs/concepts/design.md § The page contract was written to stop, reappearing in the one
   state nothing was checking.

   NOTHING CAUGHT IT BECAUSE OF WHAT THE SUITE RUNS AGAINST. `smoke.spec.ts`
   loops every route asserting one `h1` and a hero above y=160, but locally it
   runs against the real database — deliberately, and it has earned that — which
   is never empty; and in CI the data-dependent assertions skip themselves. The
   contract was enforced on every page and on only one of its two states.

   THE FIGURE IS ZERO AND THAT IS THE HONEST ONE. Exactly `Stub`'s argument, and
   for the same reason: nothing here is unknown, the answer is none, and "0" is
   a true statement about it. A dash is the mark for a figure that CANNOT be
   computed and would be a lie here; a currency total of €0 would be worse
   still, because it reads as "we looked at your money and it came to nothing".

   SEPARATE FROM `Stub`, which says "not built yet" — a different claim about a
   different situation, and collapsing the two would tell a reader with no
   transactions that Cashflow does not exist.
--------------------------------------------------------------------------- */

export function NoData({
  label, unit, children, assist,
}: {
  /** The page's name. Becomes the `h1`, because `Hero` renders its label as one. */
  label: string;
  /** What is being counted, plural — "months", "accounts", "holdings". */
  unit: string;
  /** What the reader can do about it. Concrete, and never a fixture instruction. */
  children: ReactNode;
  /** An `Assist`, for a page whose first Goal is what the model would propose. */
  assist?: ReactNode;
}) {
  return (
    <Page
      hero={<Hero label={label} value="0" note={`${unit} recorded yet`} />}
      assist={assist}
    >
      <Section title={`What ${label} needs`}>
        {/* A MARKER, BECAUSE THE BROWSER SUITE HAS TO TELL THE TWO STATES APART.
            Several tests are about behaviour that only exists once there is data
            — stepping between months, opening a record — and on an empty database
            they were failing rather than skipping, which reads as a broken feature
            instead of an untested one. Matching on copy would tie a test to a
            sentence; this is the same `data-slot` seam the rest of the suite
            already navigates by. */}
        <div
          data-slot="no-data"
          className="flex flex-col gap-2.5 text-[12.5px] leading-relaxed text-muted-foreground"
        >
          {children}
        </div>
      </Section>
    </Page>
  );
}
