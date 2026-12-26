/* ---------------------------------------------------------------------------
   Which routes lead with a page title instead of a hero card.

   THE EXEMPTION EXISTED AND WAS NOT A LIST, which is how it came to be read
   wrong. `docs/concepts/design.md` § "The two exceptions" has granted Settings NO FIGURE
   since the page contract was written — it reports nothing, it changes
   configuration — and that was quietly implemented as an EMPTY CARD: a bordered
   box most of a phone wide whose entire contents were the word already printed
   in the sidebar and again in the app bar. The card exists so a caveat cannot be
   scrolled away from the figure it qualifies. With no figure there is nothing to
   bind, so the first thing on that route was the only thing on it the reader had
   already been told twice.

   SO THE SHELL GAINS A SECOND LEGAL SHAPE, and the shape needs a register. A
   contract with two branches and no record of who may take the second one is a
   habit, and this repository has measured what habits cost: `Hero`, `Stat`,
   `Section` and `Callout` were all written, all good and all documented, and
   seven screens still opened seven different ways because nothing said what
   order to compose them in. "A configuration route may skip the card" is exactly
   that shape of rule — locally defensible on every page that invokes it, wrong
   only when you look across the app.

   A LIST, AND NOT A HEURISTIC, because nothing in the markup can tell a
   configuration route from a route whose figure was forgotten: both render a
   heading and no number. The answer cannot be derived, so it is declared — and
   declaring it here means the next route that wants the shape has to add a line
   to this file, which a reviewer reads in a diff beside the reason for it.
   `design-system.test.ts` asserts that the routes which actually render a title
   EQUAL this list, in both directions: a route that helps itself to the shape
   fails the build, and a route named here that does not exist or leads with a
   figure fails it too. A list nobody checks is a comment.

   ITS OWN MODULE, BECAUSE THREE UNRELATED PLACES NEED IT: the shell in
   `components/ui/page.tsx`, the source guard in
   `lib/__tests__/design-system.test.ts`, and the browser route loop in
   `tests/smoke.spec.ts` — which is Playwright, imports by relative path, and
   cannot pull a React component in to read a constant off it. Hence plain data:
   no JSX, no React, no database, no `server-only`.
--------------------------------------------------------------------------- */

/**
 * The routes allowed to lead with a `PageTitle` and no hero card.
 *
 * FIVE ROUTES AND THEIR TABS. `/login` and `/signup` (khipu-private#306) are the front door: they report nothing, they
 * ask for an email, and they sit outside the dashboard frame like `/privacy`.
 *
 * `/privacy` (khipu-private#308) is a document, not a configuration route, and is on the
 * list for the same underlying reason: it states what Khipu keeps and reports
 * nothing about anyone's money, so there is no figure for a card to hold. It is
 * public and outside the dashboard frame, and is not in the smoke suite's
 * signed-in route walk.
 *
 * THE FIRST TWO, AND BOTH FOR THE SAME REASON: they change configuration and report
 * nothing, so there is no claim for a card to hold together. `/account` is the
 * sign-in reading, which leaves the Settings rail for the avatar menu where
 * `docs/concepts/design.md` § 4 already says it belongs — a second door onto the same kind of
 * surface, and it would have drifted into this shape unlisted if the list had
 * arrived one issue later.
 *
 * A THIRD ENTRY IS A QUESTION, NOT A FORMALITY: does this route report a figure
 * it could defend? If it does, it leads with one. Every screen in this app that
 * says anything about somebody's money has a number to open with.
 */
export const TITLE_ROUTES = [
  "/settings", "/account", "/privacy", "/login", "/signup",
  /* THE TABS OF THE TWO SECTIONS ON THE LIST (ADR-0030, khipu-private#413). A tab is a route and
     the exemption is per route, so each of Settings' other two panels and Account's
     other two readings is named. Same reason as their first tabs: they change
     configuration and report nothing. `/settings/rules` left this list when the page
     became a Transactions tab (ADR-0038): a Rule is how a queue gets emptied, not
     configuration, and the tab leads with the count of them. */
  "/settings/situation", "/settings/preferences",
  "/account/security", "/account/tokens",
  /* Account's fourth tab (#172): a list of wrapped years, which reports nothing about
     money itself; each year's figures are on its own story's cards. */
  "/account/wrapped",
] as const;

export type TitleRoute = (typeof TITLE_ROUTES)[number];

/**
 * Whether `href` is one of them.
 *
 * THE PATHNAME ONLY, AND THE QUERY IS CUT ON PURPOSE. A reading is not a route
 * here — `/equity?view=grants` and `/settings#preferences` are surfaces of the
 * route they hang off, and the route loop in `smoke.spec.ts` walks both — so a
 * caller asking about a reading is asking about the route that serves it.
 */
export function leadsWithTitle(href: string): boolean {
  const path = href.split(/[?#]/)[0] ?? href;
  return (TITLE_ROUTES as readonly string[]).includes(path);
}

/**
 * The routes allowed a GREETING above their hero card.
 *
 * ONE, AND IT IS THE OWNER'S DECISION, NOT A DRIFT. The contract says nothing may
 * render above the figure, and docs/concepts/design.md refused MyCFO's "Welcome back" on that
 * rule. The owner then asked for it by name ("I like the greetings thing"), with
 * the timeframe beside it, because a header that greets you and names the months
 * the page is about "makes it easier to resonate and identify". So the overview
 * leads with a greeting row, and the hero card is the shell's SECOND child there.
 *
 * A LIST, FOR THE REASON `TITLE_ROUTES` IS ONE: nothing in the markup tells an
 * allowed greeting from a banner that slid above a figure, so who may do it is
 * declared. `design-system.test.ts` asserts the routes whose shell passes a
 * greeting EQUAL this list, and the browser loop measures the greeting as the
 * route's lead. A second entry is a question for the owner, not a formality.
 */
export const GREETING_ROUTES = ["/"] as const;

/** Whether `href` leads with a greeting. The pathname only, as `leadsWithTitle`. */
export function leadsWithGreeting(href: string): boolean {
  const path = href.split(/[?#]/)[0] ?? href;
  return (GREETING_ROUTES as readonly string[]).includes(path);
}

/**
 * The routes drawn OUTSIDE the dashboard frame with no `Page` shell at all.
 *
 * NOT AN EXEMPTION FROM THE CONTRACT SO MUCH AS A SECOND KIND OF SURFACE. The
 * contract is about how a dashboard screen opens; these are not dashboard screens,
 * and each fills the window with something that is not a page of the app.
 *
 * `/tax/[year]/print` (#51) is a sheet of paper: the frame's rail and bar would
 * have to be hidden from every printed page, and a hero card is not how a tax
 * office reads a form.
 *
 * `/account/wrapped/[year]` (#152) is a story, one full-screen card at a time,
 * each card its own figure. It was `/insights/wrapped/[year]` until Insights left
 * core and Wrapped became Account's fourth tab (#172); the route sits beside
 * `(dashboard)` so no frame is drawn around it.
 *
 * A LIST FOR THE REASON `TITLE_ROUTES` IS ONE. A route outside the frame that
 * renders no `Page` looks, in the source, exactly like a screen that forgot its
 * shell. `design-system.test.ts` asserts the routes outside `(dashboard)` that
 * render no `Page` EQUAL this list, in both directions. Both are dynamic, so the
 * smoke suite's route walk, which visits static routes, never reaches them; their
 * render tests are `TaxPrint`'s and `Wrapped`'s view tests.
 */
export const FRAMELESS_ROUTES = ["/tax/[year]/print", "/account/wrapped/[year]"] as const;
