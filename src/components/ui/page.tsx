import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   What order the parts of a page go in.

   THE DESIGN SYSTEM EXISTED AT EVERY LEVEL EXCEPT THIS ONE. `Hero`, `Stat`,
   `Section` and `Callout` were all written, all good, and all documented — and
   seven screens still looked like seven products, because nothing said what
   order to put them in. Each view opened differently:

     Overview      an onboarding card, then the figure
     Portfolio     a hand-rolled warning div, pushing the figure to y=350
     Cashflow      a committed-spend card, then a period picker, then the figure
     Budget        the figure, two screens down inside another component
     Subscriptions a hand-rolled 26px number with no label at all
     Transactions  no figure; its identity was in the app bar instead

   A reader moving between them has to re-learn where to look every time, which
   is the whole complaint: the parts were consistent and the composition was not.

   So the composition becomes a component. The slots are named, the order is
   fixed, and a page cannot put its caveat above its figure because there is no
   prop that would let it.

   THE ORDER, AND WHY EACH ONE IS WHERE IT IS

   1. HERO — the figure the page exists to answer, first, always. Not a card, not
      a warning, not a filter. docs/concepts/design.md's Wallet-tier test: the primary field is
      "the most important information people need", and nothing outranks it.
      Portfolio's caveat cost 130px above the number; Net worth put its number at
      y=222 and Portfolio the same kind of number at y=350.

   2. NOTICES — the caveats that qualify that figure, immediately under it,
      because a qualification separated from what it qualifies is not a
      qualification. Under, never over: the reader came for the number.

   3. STATS — one row, at most four. Not two here and three after a chart. The
      hero already won the hierarchy argument; these are the questions it cannot
      answer, and a fifth means the page has not decided.

   4. SECTIONS — everything else, in cards.

   THERE WAS AN ASSIST SLOT BETWEEN 3 AND 4, the page's one AI affordance, below the
   numbers and never above them. Khipu calls no model since #180 (ADR-0043), so the
   slot and the `Assist` component went; a reader who wants a model's help points
   their own agent at the API.

   AND ONE SLOT BETWEEN 1 AND 2: the VERDICT, a sentence stating what is true about
   the figure above it. It is not a notice — a notice qualifies the number and a
   verdict is a second claim about the same money — and it is not a section, because
   a claim that needs scrolling to is a claim the reader forms for themselves first.

   TWO LEGAL SHAPES, AND THE PROPS ARE THE DISCRIMINANT. A route leads with a
   HERO CARD — the figure and everything that qualifies it — or with a TITLE and
   no card at all, which is what a route that reports nothing looks like. The
   second branch is not an introspection of what was passed: `hero` and `title`
   are alternatives in the type, so a page that leads with a title has no
   `verdict`, `notices`, `stats` or `figure` prop to pass. The type refuses them
   — a caveat that qualifies nothing is not a caveat, and there is no figure for
   the card to hold it against. Which routes may take the second branch is
   `TITLE_ROUTES` in `lib/page-contract.ts`, asserted against the source by
   `design-system.test.ts`: the type says the shape is legal, the list says who
   is allowed it.

   NOT A LAYOUT COMPONENT. It sets no width, no padding and no background; the
   route group's layout owns those. This owns sequence and the gaps between the
   parts, and nothing else.
--------------------------------------------------------------------------- */

/**
 * A route that reports a figure: the hero card, and everything that qualifies it.
 */
type WithHero = {
  /**
   * The figure the page is about. Always a `Hero`.
   *
   * REQUIRED, and it is required on purpose. Two pages shipped without one —
   * Subscriptions hand-rolled a 26px unlabelled number, Transactions put its
   * counts in the app bar — and both read as a different app.
   */
  hero: ReactNode;
  /**
   * A greeting above the hero card — on the routes in `GREETING_ROUTES` only.
   *
   * THE ONE THING ALLOWED ABOVE THE FIGURE, AND ONLY BY NAME. The overview's owner
   * asked for MyCFO's "Welcome back" with the timeframe beside it; the register in
   * `lib/page-contract.ts` says which routes may, and three guards check it. It
   * renders as the shell's first child, so the hero card is the second there.
   */
  greeting?: ReactNode;
  /**
   * One sentence stating what is true, directly under the figure.
   *
   * A NEW SLOT RATHER THAN A CALLOUT, because it is neither. A `Callout` qualifies
   * the figure above it — "this is cost basis, not market value" — and a verdict
   * does not qualify anything: it is a second, independent claim about the same
   * money, ranked from the deterministic findings. Putting it in `notices` would
   * make every reader who folds a caveat fold the claim with it.
   *
   * BETWEEN THE FIGURE AND ITS CAVEATS, and the order is the argument. The number
   * is what the page opens with; the sentence says whether it needs attention; the
   * caveats say what the number does not cover. Only the overview passes one today
   * and the slot exists for the shape rather than for the caller — a page that
   * grows a second verdict has a place to put it that is already the right place.
   */
  verdict?: ReactNode;
  /** `Callout`s that qualify the hero. Rendered under it, never above. */
  notices?: ReactNode;
  /** `Stat`s. Pass them bare; the grid is supplied. At most four. */
  stats?: ReactNode;
  /**
   * What is read BESIDE the figure on a wide screen, and straight after it on a
   * narrow one: the overview's score, a month among its eleven neighbours.
   *
   * A SLOT OF ITS OWN, because a figure is narrow by nature and the page is not. The
   * figure is still the card's first child, so nothing is above it.
   */
  aside?: ReactNode;
  /** `aside` is a drawing that needs two thirds of the width, not a list that needs one. */
  asideWide?: boolean;
  /**
   * A drawing of the same figure the hero states, inside the hero card.
   *
   * IT IS THE FIGURE, NOT A SECTION ABOUT IT. A chart of what the hero already
   * says belongs beside it — putting it in a card further down makes the reader
   * scroll away from the number to see its shape, and then the card needs its own
   * title and blurb restating what the hero said. Equity's all-grants curve was
   * exactly that, and the owner's reaction on seeing it moved was that it "is
   * much more beautiful there".
   *
   * BELOW THE STATS, WHICH IS NOT NEGOTIABLE. The page contract puts the figure
   * first and the tiles under it; a chart above either would be generated content
   * over the numbers, which is the one arrangement docs/concepts/design.md rules out.
   */
  figure?: ReactNode;
  title?: never;
};

/**
 * A route that reports nothing, and therefore draws no card.
 *
 * THE CARD GOES, NOT MERELY THE FIGURE. Settings' exemption licensed no figure,
 * and when the claim and its caveats moved into one card that was read as an
 * EMPTY card: a bordered box most of a phone wide, containing the word already
 * printed in the sidebar and again in the app bar. The card's job is to make a
 * caveat unscrollable from its claim, so with no claim it is a border around a
 * repetition.
 *
 * AND THE OTHER FOUR SLOTS ARE `never` RATHER THAN OPTIONAL. A `notices` on a
 * page with no figure qualifies nothing, and `verdict`, `stats` and `figure` are
 * all statements about a number this route does not report — so this branch does
 * not have them to pass, which is the same argument the slot order makes one
 * level up: the shape is enforced by there being no prop for the alternative.
 */
type WithTitle = {
  /** The heading. Always a `PageTitle`. */
  title: ReactNode;
  hero?: never;
  greeting?: never;
  aside?: never;
  asideWide?: never;
  verdict?: never;
  notices?: never;
  stats?: never;
  figure?: never;
};

type PageProps = (WithHero | WithTitle) & {
  /** `Section`s and cards. */
  children?: ReactNode;
  className?: string;
};

export function Page(props: PageProps) {
  return (
    <div className={cn("flex flex-col gap-10 sm:gap-16", props.className)} data-slot="page">
      {props.greeting && <div data-slot="page-greeting">{props.greeting}</div>}
      {props.title !== undefined ? (
        /* NO CARD, AND THAT IS THE WHOLE POINT OF THIS BRANCH. The heading is the
           shell's first child with nothing wrapped around it — `page-title`
           rather than `hero-card`, so a test can name which of the two shapes a
           route took, and `pageContract` refuses a page that renders both.

           WHICH ROUTES MAY BE HERE IS A NAMED LIST, `TITLE_ROUTES` in
           `lib/page-contract.ts`, because the markup cannot tell a configuration
           route from a route whose figure was forgotten. */
        <div data-slot="page-title">{props.title}</div>
      ) : (
        /* ONE CARD FOR THE CLAIM AND EVERYTHING THAT QUALIFIES IT.

           The figure, the caveats and the supporting tiles were three siblings with
           page-sized gaps between them, which meant the qualification could be
           scrolled away from the thing it qualifies — on a phone the Portfolio
           notice and the figure it disclaims did not share a screen. A card is the
           structural version of "a caveat separated from its claim is not a caveat":
           there is no scroll position that shows one without the other.

           DENSER THAN THE PAGE, and deliberately: 24px inside against 64px between, so
           the parts read as one statement rather than three sections that happen to be
           adjacent. That space is what separates one question from the next now that no
           section draws a box.

           THE CONTRACT IS UNCHANGED AND ONE LEVEL DEEPER. Nothing may render above
           the figure, which used to mean "the hero is the shell's first child" and
           now means "the hero card is the shell's first child and the hero is its".
           `smoke.spec.ts` asserts both, because the second alone would let a notice
           slide above the figure inside the card — mutation-tested by doing exactly
           that, which turns six tests red. */
        <div
          data-slot="hero-card"
          className={cn(
            /* ON THE PAGE'S OWN GROUND (ADR-0048). It was an ink band, the one dark mass
               on a paper page, so that the figure would be the first thing read. At 64px
               on plain white it is anyway, and the band had a cost: everything inside had
               to be re-coloured for a dark surface, and a caveat set on it was the
               loudest thing on the screen after the number. The slot keeps its name, and
               its job: one element that holds a claim and what qualifies it. */
            "flex flex-col gap-6",
            /* BESIDE: a grid on a wide screen, figure first. Everything else spans it. */
            props.aside && "lg:grid lg:items-start lg:gap-x-16 lg:[&>*]:col-span-2",
            props.aside && (props.asideWide
              ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" : "lg:grid-cols-[minmax(0,1fr)_336px]"),
          )}
        >
          <div data-slot="page-hero" className={cn("min-w-0", props.aside && "lg:col-span-1!")}>{props.hero}</div>

          {props.aside && <div data-slot="page-aside" className={cn("min-w-0 lg:col-span-1!",
            /* A list beside the figure is a second reading of it, so on one column it waits
               for the drawing. A drawing beside the figure IS its drawing, and does not. */
            !props.asideWide && "max-lg:order-last")}>{props.aside}</div>}

          {props.verdict}

          {/* NAMED SLOTS, so `pageContract` reads the order hero → notices → stats off
              the markup rather than off a class name (#180). */}
          {childCount(props.notices) > 0 && <div data-slot="page-notices" className="flex flex-col gap-3">{props.notices}</div>}

          {props.stats && <StatRow slot="page-stats">{props.stats}</StatRow>}

          {props.figure && <div data-slot="page-figure">{props.figure}</div>}
        </div>
      )}

      {props.children}
    </div>
  );
}

/**
 * How many children are actually in there: tiles for the stat row's columns, notices for
 * whether their slot renders at all. A `notices={<>{flash && …}</>}` with nothing to say is
 * a truthy fragment, and its empty box left the page a double gap under the figure.
 *
 * `toArray` and not `count`, because `count` counts a `{cond && <Stat/>}` that
 * rendered nothing — every conditional tile would widen the grid it is absent
 * from.
 *
 * AND IT LOOKS THROUGH A FRAGMENT, which is the whole reason this is a function
 * rather than one call. `stats={<><Stat/><Stat/></>}` is the natural way to
 * write two tiles and it is a SINGLE child: the fragment. Counting that gives
 * one, and Portfolio shipped with its two tiles stacked full width while
 * Performance's three — passed directly, not wrapped — gridded correctly three
 * across on the same screen. It was found by looking at a screenshot, not by
 * the type checker, the build, or any assertion.
 */
function childCount(children: ReactNode): number {
  const top = Children.toArray(children);
  if (top.length === 1 && isValidElement(top[0]) && top[0].type === Fragment) {
    return Children.toArray((top[0].props as { children?: ReactNode }).children).length;
  }
  return top.length;
}

/**
 * The header for a page that has no figure. Passed as `Page`'s `title`.
 *
 * WHO MAY USE IT IS A NAMED LIST — `TITLE_ROUTES` in `lib/page-contract.ts`,
 * two routes today — and it is a list rather than a habit because the markup
 * cannot tell a route that reports nothing from a route whose figure was
 * forgotten: both are a heading and no number. The exemption is earned the same
 * way for every entry on it, which is the only argument that has ever justified
 * one: the route changes configuration and reports nothing, so it has no figure
 * to defend. Every screen that says anything about money uses `Hero`.
 *
 * It exists as a named variant rather than as a bare `<h1>` in the settings
 * page for the same reason all of this exists: the last time a page needed
 * something slightly different it hand-rolled it, and that is how the app ended
 * up with a 26px unlabelled headline on one screen and a 46px labelled one on
 * the next. A second figureless page adds a line to the list and uses this.
 */
export function PageTitle({ children, description }: { children: ReactNode; description?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-semibold">{children}</h1>
      {description && <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">{description}</p>}
    </div>
  );
}

/**
 * The stat row.
 *
 * COLUMNS ARE DERIVED, NEVER PASSED. Every caller used to choose, and the
 * choices did not match the content: `StatGrid` defaulted to three, so pages
 * with two tiles drew two wide slabs and a hole, and Net worth's five drew
 * three-then-two — which reads as two grids that failed to line up rather than
 * one row of five.
 *
 * Four is the cap, and it is the Wallet-tier test from docs/concepts/design.md applied to
 * tiles: only the primary and secondary tiers are allowed at this scale. A
 * fifth tile is not a layout problem to solve with a smaller breakpoint, it is
 * a page that has not decided what matters. In development that is said out
 * loud rather than quietly wrapped.
 *
 * FOUR IS TWO BY TWO ON A PHONE, not four slabs down the screen. Found when the
 * overview's money-flow tiles arrived (October 2026): stacked one per row they
 * put the page at 3.81 phone screens against its 3.75 line, and four full-width
 * tiles of one row read as a list rather than as one figure each. Two pairs keep
 * them a row — the same move the overview's gauges were laid out with before.
 *
 * TWO OR THREE ARE A LIST ON A PHONE, one line each. Stacked as tiles they were
 * three 110px slabs, and on /budget the figure, its three terms and one notice
 * filled the whole first screen of a 390px phone before the table the route is
 * named for began. Each tile becomes label and note on the left, figure on the
 * right (`Stat` reads `data-phone`), which keeps every word and halves the height.
 */
export function StatRow({ children, slot }: {
  children: ReactNode;
  /** `page-stats` when `Page` draws it, so the page contract can read the card's order. */
  slot?: string;
}) {
  const n = childCount(children);

  if (process.env.NODE_ENV !== "production" && n > 4) {
    console.warn(
      `[khipu] A stat row has ${n} tiles. Four is the cap — see the page contract `
      + "in docs/concepts/design.md. Decide which two matter, or move the rest into a section.",
    );
  }

  return (
    <div data-slot={slot} data-phone={n === 2 || n === 3 ? "list" : undefined} className={cn(
      "group/stats grid gap-x-6 gap-y-4",
      (n === 2 || n === 3) && "max-sm:gap-y-0",
      n <= 1 ? "grid-cols-1"
        : n === 2 ? "sm:grid-cols-2"
        : n === 3 ? "sm:grid-cols-2 lg:grid-cols-3"
        : "grid-cols-2 lg:grid-cols-4",
    )}>
      {children}
    </div>
  );
}
