import { Hero } from "@/components/ui/hero";
import { Stat } from "@/components/ui/stat";

/* ---------------------------------------------------------------------------
   THE GUARD THAT CANNOT BE A RUNTIME TEST — for both figure primitives.

   `Stat`'s promise is that a withheld figure is UNREPRESENTABLE without a reason
   — a type, not a convention, because a convention is what produced the tile
   this work exists to fix: a dash under a caption describing the figure that was
   not there. Nothing at runtime can assert "this does not compile", so the
   assertions live here and the compiler runs them.

   NOT A `.test.ts`, DELIBERATELY. `npm run test:unit` globs `*.test.ts` and Node
   would import a React component for a file with nothing to execute; the check
   that matters is `npx tsc --noEmit`, which CI runs as its own step before the
   tests. Every `@ts-expect-error` below asserts in BOTH directions — tsc fails if
   the expected error stops happening, so relaxing the union turns the build red.

   AND THE ASSERTIONS ARE JSX RATHER THAN A PROPS OBJECT. Written first against
   `ComponentProps<typeof Stat>`, which resolves the component's generic to its
   default and so accepted the empty reason the generic exists to refuse — the
   test would have passed while the guarantee was gone. The call site is where the
   type is enforced, so the call site is what is asserted.

   THE DIRECTIVES ARE SINGLE-LINE AND THAT IS NOT A STYLE CHOICE. As two-line
   BLOCK comments they suppressed nothing: every case reported a real error and
   tsc was red whatever the union said, which is a gate that fails identically
   whether or not the thing it guards is intact.
--------------------------------------------------------------------------- */

/* A figure. The ordinary case, and every existing call site. */
export const figure = <Stat label="Time-weighted return" value="12.4%" />;

/* A withheld figure, with the reason that is the entire point. */
export const withheld = (
  <Stat
    label="Your return (money-weighted)"
    withheld="needs money in and money out — these flows all run one way"
  />
);

/* A tile with neither a figure nor a reason: the silent blank this type forbids. */
// @ts-expect-error neither a value nor a withheld reason
export const silent = <Stat label="Your return (money-weighted)" />;

/* An empty reason satisfies "a string" and says nothing — the silent tile wearing
   the type's own clothes. Refused at the call site, which is why these assertions
   are JSX. */
// @ts-expect-error a reason has to say something
export const blank = <Stat label="Gain" withheld="" />;

/* The mark and a number in one tile would be two answers to one question. */
// @ts-expect-error a withheld figure cannot also carry a value
export const both = <Stat label="Gain" value="€12" withheld="not yet" />;

/* `note` describes a figure, so it has no meaning beside a withheld one — and a
   caption in that slot is precisely the defect being fixed, where a description of
   the missing figure stood in for the reason it was missing. */
// @ts-expect-error a withheld figure takes no caption
export const captioned = <Stat label="Gain" withheld="not yet" note="annualised" />;

/* A delta is a movement of a figure that exists. */
// @ts-expect-error a withheld figure has nothing to move
export const moved = <Stat label="Gain" withheld="not yet" delta={{ amount: 1, currency: "EUR" }} />;

/* `withheld: true` is how this would have been written as a boolean, which says
   nothing — the reason is the requirement, so the type refuses a flag. */
// @ts-expect-error the reason is a sentence, not a flag
export const flagged = <Stat label="Gain" withheld />;

/* ---------------------------------------------------------------------------
   AND THE SAME UNION ON `Hero`, which carries the page's biggest figure and had
   three ways to go quiet: an empty inventory, a count of nothing, and a total in a
   currency it could not convert. All three were spelled with a dash by whoever
   wrote the call site.
--------------------------------------------------------------------------- */

/* A headline figure. */
export const heroFigure = <Hero label="Net worth" value="€1,000" />;

/* A withheld headline, with its reason. */
export const heroWithheld = (
  <Hero label="Property" withheld="nothing recorded yet — add a property to see a total" />
);

/* A figure whose MOVEMENT is withheld: the value is fine, the delta is not. */
export const heroDeltaWithheld = (
  <Hero label="Portfolio" value="€1,000" deltaWithheld="gain needs every position priced · 99% are" />
);

/* A headline with neither. */
// @ts-expect-error neither a value nor a withheld reason
export const heroSilent = <Hero label="Property" />;

/* An empty reason says nothing, which is the silence it replaces. */
// @ts-expect-error a reason has to say something
export const heroBlank = <Hero label="Property" withheld="" />;

/* A note under a withheld headline is a caption for a figure that is not there —
   "Nothing recorded yet" under a dash, which is what two call sites did. */
// @ts-expect-error a withheld headline takes no caption
export const heroCaptioned = <Hero label="Property" withheld="nothing yet" note="at cost" />;

/* A movement cannot be both shown and withheld.
   ON ONE LINE, DELIBERATELY: for multi-line JSX the compiler reports the error on
   the offending PROP, not on the element's first line, so a directive above the
   element suppresses nothing and the case passes while asserting nothing. The
   third time this file has been wrong about where its own assertions apply. */
// @ts-expect-error a delta and a withheld delta are two answers to one question
export const heroBothDeltas = <Hero label="P" value="€1" delta={{ amount: 1, currency: "EUR", of: "past year" }} deltaWithheld="not yet" />;
