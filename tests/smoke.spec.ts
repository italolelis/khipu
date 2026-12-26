import { expect, test, type Page } from "@playwright/test";
import { ACCOUNT_NAV, EQUITY_NAV, FRAME, GOALS_NAV, INSIGHTS, NAV_GROUPS, OVERVIEW, PORTFOLIO_NAV, PROPERTY_NAV, SETTINGS_NAV, SOURCES_NAV, SUB_NAVS, TAX_NAV, subHref } from "../src/lib/navigation";
import { leadsWithGreeting, leadsWithTitle, TITLE_ROUTES } from "../src/lib/page-contract";
import { PRIVACY_EXEMPT } from "../src/lib/privacy-exempt";
import { amountPattern } from "../src/lib/format";

/* ---------------------------------------------------------------------------
   Does it load, lay out, and survive being clicked?

   Assertions here deliberately avoid exact figures. The database is the user's
   real one and it changes on every sync, so a test asserting "net worth is
   EUR 100,000" fails tomorrow for a reason that is not a bug.

   WHAT IS LEFT HERE IS WHAT NEEDS A BROWSER, and that is the whole of khipu-private#80. This
   file was 187 tests and eleven minutes a run, and most of what it asserted was
   markup: exactly one `h1`, the hero first, no figure printed as a bare "€0", a
   withheld figure carrying its reason, an empty section saying so. Playwright was
   paying for a production build, a server and a real Chromium to read a string —
   against 24ms for one full client view rendered in `node:test`.

   Those claims are now `src/views/__tests__/*.test.tsx`, one file per view,
   sharing `pageContract` in `render.ts`. THE FIXTURES ARE THE LARGER HALF OF THE
   WIN: a render test chooses its props, so the empty case stops being a database
   state nobody can arrange and becomes one line — and on CI, which builds an
   empty database on purpose, the tests that assumed rows no longer skip
   themselves into green.

   THE BOUNDARY, because a test that drifts across it should move rather than be
   weakened. A render test produces server-rendered HTML: it cannot say a figure
   landed at y=102, that a page is 2.8 screens long, that a rail collapsed at a
   measured width, or that a click went anywhere. It also cannot see what is NOT
   in the markup — a collapsed `Callout` renders no body and a collapsed `Section`
   no rows, so anything behind a disclosure is a browser's question. Everything
   still in this file is one of those, or is named `@mutates` because it writes a
   setting through the app's own form.

   MEASURED, both against a production build on this laptop, both including it:

     before      185 tests, 8 skipped     2.0 min of tests, 118s all in
     after       114 tests, 7 skipped     1.6 min of tests,  96s all in
     and         146 render tests                             9s, no build

   THE SAVING IS SUBLINEAR AND THAT IS THE EXPECTED SHAPE: what left was 71 cheap
   tests — a page load each to read a string — while the ones that remain are the
   measurements, the click-throughs and the two `@slow` pollers. The win is not the
   24 seconds. It is that the claims which left now run in nine seconds against
   fixtures they choose, so the empty database CI builds on purpose is asserted
   rather than skipped.
--------------------------------------------------------------------------- */


/**
 * Wait until the page has ANSWERED, whichever answer it has.
 *
 * THE PROBLEM THIS SOLVES IS A SKIP THAT LIES. Data-dependent tests here guard
 * themselves with `test.skip` — the local database is a developer's real one and
 * CI's is an empty throwaway — and the natural way to write that guard is
 * `isVisible({ timeout })` on the very thing being asserted. That conflates two
 * different facts: "this database has nothing to show" and "the page has not
 * finished rendering". Under parallel workers against a dynamic route the
 * second one wins often enough that a portfolio test with 23 holdings and a
 * chart it was about to draw skipped itself in the full suite and passed when
 * run alone.
 *
 * So `marker` matches EVERY outcome the page can legitimately reach — the
 * figures AND the stated absence of them. Once one of them is on screen the
 * render is done, and only then may the caller ask which one it got. Resolves
 * rather than throwing on timeout: a page that reaches no outcome at all should
 * fail on the caller's real assertion, with its message, not here.
 */
async function settled(
  page: import("@playwright/test").Page, marker: RegExp, timeout = 10_000,
) {
  await page.getByText(marker).first()
    .waitFor({ state: "visible", timeout }).catch(() => {});
}

/**
 * Whether a route is in its "nothing recorded" state, asked structurally.
 *
 * THE GUARDS USED TO MATCH PROSE, AND THE PROSE MOVED. Four routes hand-rolled
 * their own empty states until `NoData` replaced them — "0 holdings recorded yet"
 * where the copy had said "No holdings yet" — so every `test.skip` looking for
 * the old sentence stopped firing, and its test ran against an empty page and
 * failed. That is fourteen red checks on CI, which builds an empty database on
 * purpose, and all of them one defect IN THE TESTS rather than in the app.
 *
 * `data-slot="no-data"` is the marker `NoData` renders FOR EXACTLY THIS, and it
 * says so at the call site: "the browser suite has to tell the two states apart …
 * matching on copy would tie a test to a sentence". A marker cannot drift the way
 * a sentence does.
 *
 * IT IS OR-ED WITH THE PER-READING EMPTY STATES RATHER THAN REPLACING THEM. A
 * database with holdings and no coins renders the Crypto reading's own empty card
 * and not this, so both questions have to be asked: "this route has nothing" and
 * "this reading of it has nothing".
 */
const nothingRecorded = (page: Page) =>
  page.locator('[data-slot="no-data"]').count().then((n) => n > 0);

/**
 * The one navigation, and every test that walks the app goes through it.
 *
 * `getByRole("navigation")` rather than a CSS selector, because what is being
 * claimed is that these are reachable — a rail nobody can address by role is a rail
 * a screen reader cannot use either.
 */
const rail = (page: Page) => page.getByRole("navigation", { name: "Sections" });

/**
 * THE PHONE'S NAVIGATION (#110): a bottom bar of Overview, one button per group, and
 * Insights, each group opening a sheet of its sections. Below `sm` the sidebar is
 * `display: none`, so `rail(page)` finds nothing there and this finds the one that is
 * in the accessibility tree.
 */
const destinations = (page: Page) => page.getByRole("navigation", { name: "Destinations" });

/** The viewport is the phone's, by the one number the frame itself uses. */
const onPhone = (page: Page) => (page.viewportSize()?.width ?? Infinity) <= FRAME.phone;

/**
 * The link to a section, on whichever navigation this viewport has: a row in the sidebar,
 * or a row in its group's sheet (opened here if it is not), or a bar cell for Overview and
 * Insights. THE ONE PLACE a test learns that a phone takes two taps.
 */
async function reach(page: Page, label: string) {
  if (!onPhone(page)) return rail(page).getByRole("link", { name: label, exact: true });
  const group = NAV_GROUPS.find((g) => g.items.some((i) => i.label === label));
  if (!group) return destinations(page).getByRole("link", { name: label, exact: true });
  const trigger = destinations(page).getByRole("button", { name: group.label, exact: true });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  return destinations(page).getByRole("group", { name: `${group.label} sections` })
    .getByRole("link", { name: label, exact: true });
}

/**
 * OPEN A LEGACY `#hash` LINK THE WAY A BOOKMARK IS OPENED: AS A NEW DOCUMENT.
 *
 * `goto("/equity#employers")` from a page already at `/equity` is a same-document
 * fragment navigation, not a load. If that page has not hydrated yet (`goto`
 * resolves at DOMContentLoaded, and under load hydration lags it by a second or
 * more) two things can happen to the fragment before the tab strip's effect has
 * looked at it: its `hashchange` listener is not attached to hear the change, and
 * Next's own history write, which carries the URL it rendered with, puts the
 * address back without the fragment. The redirect then never fires and the page
 * sits at `/equity`: the "an old #hash link lands on its route" flake. That is a
 * property of the test's route there, not of a bookmark, so the test arrives from
 * another document and the hash is read by the first mount, which is the case
 * that exists. The wait afterwards is for the navigation itself (`waitForURL`),
 * never a longer timeout.
 */
async function gotoBookmark(page: Page, url: string) {
  await page.goto("about:blank");
  await page.goto(url);
}

/* ---------------------------------------------------------------------------
   HOW LONG A PAGE IS ALLOWED TO BE, and it is a ceiling rather than the budget.

   docs/concepts/design.md sets 2.5 screens from NN/g's eye-tracking — 81% of viewing time is in
   the first three screenfuls and "people rarely go beyond the third" — and tested
   it on the overview alone. So two paged tables sat at 3.6 and 3.8 screens for as
   long as the default page was fifty rows, and nothing said so.

   2.5 STAYS THE TARGET AND THIS IS THE REGRESSION LINE, deliberately loose: a
   guard set at the current maximum goes red when an instrument name wraps a table
   row, which teaches everyone to raise it. 40% over the budget is far enough to
   survive that and near enough to have caught both of the pages that were over.

   PER DEVICE, because a screenful is per device — the same page is more screenfuls
   on a phone, and that is a fact about the phone rather than about the page.
   Measured at 1440×900 and on a Pixel 7, against the real database:

     desktop   longest 2.8 (Realised) · then 2.8 Subscriptions, 2.7 Budget
     mobile    longest 4.5 (Realised) · then 3.8 Returns, 3.5 Budget
--------------------------------------------------------------------------- */
/**
 * Wait for layout to settle before measuring how tall a page is.
 *
 * CHARTS SIZE THEMSELVES FROM MEASURED WIDTH ON FIRST PAINT — `screens.spec.ts`
 * waits 400ms before capturing for the same reason — so a height read the moment a
 * marker becomes visible is a height taken before the SVGs have any. That
 * under-measures precisely the chart-carrying readings the ceiling exists to guard,
 * which is the worst way for a budget to be wrong: quietly generous.
 *
 * Two frames rather than a fixed sleep: the chart measures its container in an
 * effect, so one commit and one paint is the whole of what has to happen.
 */
const settleLayout = (page: Page) => page.evaluate(
  () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
);

/* ---------------------------------------------------------------------------
   HOW FAR DOWN THE FIGURE MAY LAND, per device and for one structural reason.

   docs/concepts/design.md's measurement is 46px at y=109±4, taken at 1440×900. On a phone the
   navigation rail was a horizontal strip IN THE FLOW above `main` — it cost height
   rather than width, measured — so every figure on every page started about 44px
   lower there. That strip is the bottom bar now (#110), `position: fixed` at the foot,
   so the phone no longer pays it; the ceiling is left where it was measured and is a
   ceiling, not a target. Re-measure before lowering it.

   Measured after the hero card landed: 125 on desktop, 168 on the phone. 160 was
   the original ceiling and it was tuned before the strip existed.
--------------------------------------------------------------------------- */
const HERO_TOP_CEILING = { desktop: 160, mobile: 210 } as const;

const SCROLL_CEILING = { desktop: 3.5, mobile: 5.5 } as const;

/* ---------------------------------------------------------------------------
   HOW MANY WORDS MAY BE ABOVE THE FOLD, and it is now one number for every route.

   docs/concepts/design.md opens by explaining that the overview was rebuilt because it "carried
   240 words above the fold before a single figure about the reader's own money",
   and NN/g puts 65% of above-fold attention in the top half of the first viewport.
   160 was the answer, and for a year it was tested on `/` alone.

   SO SETTINGS SAT AT 236 AND BROKE NOTHING. Measured at 1440×900 against the real
   database, the reading its rail lands on by default put 236 words above the fold
   — four short of the number that document exists to condemn — because the only
   word budget in the repo was scoped to one path. That is the same shape of
   failure this file already records for the HEIGHT rule: "for a year it was tested
   on this page only, which is how two paged tables came to sit at 3.6 and 3.8
   screens with nothing saying so."

   ONE NUMBER, NO PER-SURFACE EXCEPTIONS, and that is deliberate even though two
   readers are now named. Connections and Import are beginner-first and the five
   configuration readings are owner-first; naming two voices in one product means
   they can drift, and a single budget is the mitigation — drift surfaces as a
   failing test on whichever surface grew. Only the old Sources reading exceeded it
   on the day this landed, so extending the rule costs one reading and guards every
   other one from here on.

   NOT PER DEVICE, unlike the height ceiling and the hero's y-position. A screenful
   is per device, so those two have to be; a word is a word, and a phone showing
   fewer of them at once is a reason for the budget rather than an exemption from
   it.
--------------------------------------------------------------------------- */
const WORD_BUDGET = 160;

/* ---------------------------------------------------------------------------
   THE TWO ROUTES THAT CANNOT MEET IT, named with their measurement.

   Extending the budget from `/` to every route was expected to cost one reading —
   the old Sources panel — and it cost three. The two beyond this effort's scope
   are here, because the alternative was either a red build or a number loose
   enough to mean nothing on the twelve routes that do comply.

   `/budget` IS OVER BUDGET BECAUSE OF RULES IN THE SAME DOCUMENT. Of its 219
   words above the fold, 87 are copy other rules require or protect: 23 are the
   `Assist` promise, which docs/concepts/design.md makes mandatory — "a suggestion whose
   consequences are unstated is one the reader has to press to find out about" —
   and 64 are caveats qualifying figures, in two callouts and a hero note. Cutting
   its 59-word section description outright lands it at exactly 160, which is not
   under. So this is not a page that has been careless; it is two rules meeting,
   and the honest record of that is a line here rather than a caveat deleted off
   somebody's money.

   `/equity` IS OVER BY ONE, AND BY A CAVEAT. 47 of its 161 words name the two
   grants missing from its chart and why. That is the single most protected kind of
   sentence in this codebase — a total that quietly left something out is as wrong
   as one that counted it at par — and it is data-dependent: on a database with no
   excluded grants the route is comfortably under.

   A CEILING, NOT A LICENCE. Each number is what the route measured at 1440×900
   against the real database in August 2026, plus the width of ONE more named
   record — and that margin is the whole of the slack, stated rather than
   generous. `SCROLL_CEILING` above argues the same point from experience: "a guard
   set at the current maximum goes red when an instrument name wraps a table row,
   which teaches everyone to raise it." Pinned at the measurement exactly, `/equity`
   read 161 on one run and 162 on the next, because the sentence that pushes it over
   is a caveat that NAMES the grants missing from its chart — so its length is a
   fact about the data, and one more excluded grant is about six words.

   So the line catches a route that grows by a paragraph and ignores a route that
   grows by a name. What it cannot do is notice that a route has come under on its
   own, for the same reason: this suite runs against one person's real finances,
   which the header of this file argues for at length and which is exactly the
   weakness that shows up here. Deleting a line is a human's job, and the
   measurements are recorded beside each one so they can check.

   THE KEYS ARE CHECKED, so a renamed or removed route cannot leave a silent
   allowance behind — see the test below the loop.
--------------------------------------------------------------------------- */
const OVER_BUDGET: Record<string, number> = {
  /* RAISED ONCE, FROM 225, AND THE REASON IS WORTH MORE THAN THE NUMBER. It grew
     to 243 between two runs on the same code, because the owner added four
     categories and one of them created a sub-limit inconsistency — so a new
     34-word callout appeared naming it: "Insurance is budgeted 80 a month and its
     subcategories are budgeted 180 between them (Car Insurance 180)".

     THAT IS THE MOST PROTECTED KIND OF SENTENCE IN THIS CODEBASE and it is
     conditional, so this route's count is a function of how many budget
     inconsistencies the reader has. 118 of its 243 words were callouts of exactly
     that kind, 23 more are the `Assist` promise docs/concepts/design.md makes mandatory, and its
     own copy — the only part anybody can cut — is now under 30. It was cut in the
     same change: 18 words explaining the rollup in the abstract went, because the
     callout above states the same rule concretely for the reader's own categories.

     SO THE MARGIN HERE IS ONE MORE CALLOUT OF THAT SIZE, not a round number. A
     third raise should not be another line in this file: either this route gets a
     ticket of its own, or the budget stops counting caveats — and the second is a
     change to what the number means on every surface. */
  /* `/insights` IS THE ROUTE WHOSE CONTENT IS THE PROSE, and it is the case
     this map has not had before. The other two are over because of copy other
     rules require — caveats, and the `Assist` promise. This one is over because
     of the reader's own findings: of its 172 words above the fold, about 130
     are five ranked claims, each a sentence stating what is true with the
     figure in it. That is not chrome around the content; on this route it IS
     the content, and the budget was derived against the opposite case — the old
     overview "carried 240 words above the fold BEFORE a single figure about the
     reader's own money". Here the figure is at y=106 and every word after it
     was asked for.

     CUTTING IT MEANS CUTTING FINDINGS, WHICH WAS TRIED. Hiding each row's
     sentence behind its chevron measured 67 words and produced rows reading
     "Cash earning nothing" — a label, not a finding, and the specific failure
     the route was rebuilt to fix. The chrome has already gone: the group
     headings are a word and a count, the totals are printed once instead of
     three times, and the plan is one sentence shut.

     THE MARGIN IS ONE MORE FINDING, not a round number — the same rule the two
     entries below follow. A claim runs about eighteen words, so 190 is 172 plus
     one, and a route that grows by a paragraph still fails. If this needs
     raising again the answer is not a bigger number here: it is that the
     budget counts the reader's own findings, and that is a change to what the
     number means on every surface. */
  "/insights": 190,        // measured 172 at 1440x900, September 2026
  "/budget": 250,          // measured 225 after the cut, from 243
  "/equity": 170,          // measured 161–162 across runs
  /* A DOCUMENT, NOT A SCREEN (khipu-private#308). The privacy page's content IS its prose — what
     is stored, where, and who can read it — so its first viewport fills with words
     by design, and cutting them to fit would cut the honesty the page exists for.
     It leads with a title and no figure, as `TITLE_ROUTES` allows. */
  "/privacy": 280,         // measured 251 at 1440x900, October 2026
};

/**
 * What this route may carry, and it THROWS on nothing — the shape `ceilingFor`
 * already uses, for the reason recorded there: a silent fallback is how a guard
 * comes to look enforced and mean nothing.
 */
function wordsAllowedOn(path: string): number {
  const allowance = OVER_BUDGET[path];
  return allowance === undefined ? WORD_BUDGET - 1 : allowance;
}

/**
 * The prose a reader meets on arrival, and how many screenfuls there are of it.
 *
 * LEAF NODES ONLY, so a word is not counted once per ancestor that contains it,
 * and INTERSECTING the first viewport rather than contained by it — an element
 * straddling the fold is text the reader can see.
 *
 * ONE HELPER RATHER THAN A COPY PER CALLER. This was inline in the overview's own
 * test, which is exactly how it came to measure one route of fourteen: a
 * measurement nobody can reuse is a measurement that stays where it was written.
 *
 * THE PAGE'S OWN PROSE, WHICH IS NARROWER THAN "EVERYTHING ON SCREEN", and the
 * four exclusions were each found by extending the rule and reading what it then
 * counted. All four were measured, so the numbers are here rather than the
 * reasoning being taken on trust.
 *
 *   THE RAIL AND THE APP BAR — 34 words at 1440×900, identical on every route.
 *   Counting them makes the budget partly a measure of how many sections the app
 *   has: adding `/import` and `/accounts` to the navigation raised every route's
 *   count by two, which is not a page getting wordier. They are labels a reader
 *   scans for a destination, not prose they read, and docs/concepts/design.md's 160 was derived
 *   against 240 words of PAGE content on the old overview.
 *
 *   THE LEGAL FOOTER — 28 words at the very bottom of `main`, so it is above the
 *   fold only when the page is SHORT. That inverts the rule: it charged the
 *   concise readings 28 words and the long ones nothing. The Preferences reading
 *   paid for it and the Connections reading it was measured beside did not.
 *
 *   TEXT HIDDEN FROM THE EYE — `Info`'s shut state is `sr-only`, which keeps the
 *   explanation in the DOM for a screen reader and gives it a 1px box. That is the
 *   pattern this app chose for long hints, so counting it would make the fix for
 *   too much prose read as more prose. Worth 0 to 1 words today, and excluded on
 *   principle rather than for the saving: the alternative is a budget that
 *   rewards deleting text a screen reader needs.
 *
 *   A RECORD — anything marked `data-record`, which is one row per thing the
 *   READER has rather than copy the app wrote. Settings → Connections measured
 *   176 on a real database and about 40 of those were the reading's own
 *   prose: the rest was three connection cards at ~45 words each, so the count
 *   was a function of how many banks were connected and went red on a fourth
 *   (khipu-private#226). A budget the reader can break by adding a bank measures their data,
 *   not the page. The marker is for records only; the reader's own FINDINGS on
 *   `/insights` are the content and stay counted — see its `OVER_BUDGET` entry.
 *
 * AND IT COUNTS THE PAGE THAT ARRIVED, NOT THE ONE STILL ARRIVING. Providers
 * failed at random with 180: its instrument table is fetched after mount, and
 * until it lands the AI card below it sits above the fold. So the count was a
 * race between the fetch and the measurement. Anything still loading says so
 * with `aria-busy`, and this waits until nothing in `main` does.
 */
const aboveFold = async (page: Page) => {
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 10_000 });
  return measureAboveFold(page);
};

const measureAboveFold = (page: Page) => page.evaluate(() => {
  const vh = window.innerHeight;
  const root = document.querySelector("main")!;
  const leaves = [...root.querySelectorAll("*")].filter((e) =>
    e.children.length === 0 && (e.textContent || "").trim()
    && !e.closest("footer") && !e.closest("[data-record]"));
  const above = leaves.filter((e) => {
    const r = e.getBoundingClientRect();
    // A 1px box is `sr-only`, not something a reader met.
    if (r.width <= 1 || r.height <= 1) return false;
    return r.top < vh && r.bottom > 0;
  });
  const words = above.map((e) => e.textContent).join(" ").trim().split(/\s+/).filter(Boolean);
  return { words: words.length, screens: document.body.scrollHeight / vh };
});

/**
 * The ceiling for a project, and it THROWS on one it does not know.
 *
 * A `?? 3.5` fallback was the first version, and it is the wrong shape twice over:
 * it repeats the desktop number as a literal, and it silently applies a desktop
 * ceiling to a device nobody measured — which is how a third project would get a
 * guard that looks enforced and means nothing.
 */
function heroTopFor(project: string): number {
  const ceiling = HERO_TOP_CEILING[project as keyof typeof HERO_TOP_CEILING];
  if (ceiling === undefined) throw new Error(`no hero-top ceiling measured for "${project}"`);
  return ceiling;
}

function ceilingFor(project: string): number {
  const ceiling = SCROLL_CEILING[project as keyof typeof SCROLL_CEILING];
  if (ceiling === undefined) {
    throw new Error(
      `no scroll ceiling measured for the "${project}" project — measure its longest `
      + "page before adding it, because a screenful is per device",
    );
  }
  return ceiling;
}

/**
 * Point the profile at a date format for the duration of a test.
 *
 * Written through the app's own settings form rather than the database, because
 * a test that writes SQLite directly proves the formatter works and says nothing
 * about whether the setting is reachable.
 */
async function setDateFormat(
  page: import("@playwright/test").Page, format: string,
): Promise<string> {
  /* PREFERENCES IS A ROUTE (khipu-private#413), so it is opened by address, not by a click. */
  await page.goto("/settings/preferences");
  await page.waitForLoadState("domcontentloaded");
  const select = page.locator("select").filter({ hasText: /Day first|Year first/ }).first();
  await select.waitFor({ state: "visible", timeout: 15000 });
  const before = await select.inputValue();
  /* THE PAGE SAVES ON CHANGE, so the write is the select's own; wait for it,
     and for the page to say it landed, rather than a fixed pause. */
  if (before !== format) {
    const saved = page.waitForResponse((r) => r.request().method() === "POST");
    await select.selectOption(format);
    await saved;
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  }
  return before;
}

test.describe("routes", () => {
  test("dashboard loads and lands on the overview @responsive", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Khipu/);
    await expect(page.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  });

  test("settings loads", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  });

  /* ---------------------------------------------------------------------
     WHY A NAVIGATION IS EXPENSIVE HERE, stated once. Everything below that
     starts on an odd page or waits in an odd way points back at this.

     MEASURED against a production build, not assumed: `/` costs 769ms to
     render and every other route costs 11 to 127ms, because the overview is
     where the analyses live. The server is single threaded and serialises
     perfectly — one concurrent request to `/` takes 849ms, two take 1596ms,
     four take 3069ms, eight take 6117ms — so with N parallel workers ONE
     navigation costs N × 769ms.

     Two consequences, and both were producing flakes about once in three runs:

     THE APP BAR IS ON EVERY PAGE, SO A MENU TEST STARTS ON A CHEAP ONE. It is
     mounted in `app/(dashboard)/layout.tsx` from the profile alone, with
     nothing route-derived, so all eleven routes carry the same one. A test
     whose subject is the MENU was paying 769ms of server CPU for chrome that
     is identical everywhere. The rule is the cheapest route that carries it
     and is not the destination — which is why these do not all start in the
     same place.

     A MENU CLICK IS A REAL NAVIGATION, SO IT IS WAITED FOR AS ONE.
     `expect(...).toBeVisible()` and `toHaveURL` poll on the EXPECT budget —
     four seconds, meant for an element appearing on a page that has already
     arrived. That is less than one contended navigation, so the assertion
     failed on a page that was merely still coming. `page.waitForURL` spends
     `navigationTimeout` instead, which is the budget the wait belongs to. Same
     race "portfolio shows returns" documents below, arriving through the menu
     rather than through a goto.
     --------------------------------------------------------------------- */
  test("transactions is reachable by clicking, not just by URL", async ({ page }) => {
    /* ONE CLICK NOW, not two. Every section is a row in the rail rather than an item
       behind a group's dropdown — so there is no menu to open first, which is most of
       what moving to a rail bought. */
    await page.goto("/insurance");
    await rail(page).getByRole("link", { name: "Transactions", exact: true }).click();
    await page.waitForURL(/\/transactions$/);
    await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();
  });

  test("the add-transaction dialog opens, and guards the sign", async ({ page }) => {
    await page.goto("/transactions");
    await page.getByRole("button", { name: "Add transaction" }).click();

    const dialog = page.getByRole("dialog", { name: "Add a transaction" });
    await expect(dialog).toBeVisible();

    // Money out is the default, and it must be, because the sign is the one
    // thing a typo here inverts silently.
    await expect(dialog.getByRole("button", { name: "Money out" })).toBeVisible();

    // Nothing is submittable until it says what it is and how much.
    await expect(dialog.getByRole("button", { name: "Add", exact: true })).toBeDisabled();
  });

  test("a token is created on /account, shown once, listed, and revoked @mutates", async ({ page }) => {
    /* ADR-0010. Runs with auth off (the preview env), which is the mode where
       /account is reachable without a sign-in and a token can still be minted.
       The secret must be on screen right after creation and nowhere after a reload. */
    await page.goto("/account");
    await page.getByRole("button", { name: "Create a token" }).click();
    await page.getByLabel("Token name").fill("smoke token");
    await page.getByRole("button", { name: "Create token" }).click();

    const secret = page.getByTestId("new-token-secret");
    await expect(secret).toHaveText(/^khipu_pat_[A-Za-z0-9_-]{43}$/);
    const shown = (await secret.textContent()) ?? "";

    await page.reload();
    await expect(page.getByTestId("new-token-secret")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(shown);
    const row = page.getByTestId("token-smoke token").first();
    await expect(row).toContainText("active");
    await expect(row).toContainText("never");

    await row.getByRole("button", { name: /Revoke smoke token/ }).click();
    await expect(page.getByTestId("token-smoke token").first()).toContainText("revoked");
  });

  test("sources list names the bank and how each account arrives", async ({ page }) => {
    /* A ROUTE, NOT A CONFIGURATION READING. This table reports what is at the other
       end of each Connection and configures nothing, so it left Settings for its own
       row above the groups (#103, ADR-0038) — and being filed under Settings is also
       why nothing ever measured it: eight of the nine readings behind that rail were
       invisible to every length check in this file. It was `/accounts`, and that
       address redirects here. */
    await page.goto("/sources");
    /* The button is the part that must be there on ANY database — it is how a
       fresh install creates its first account, so asserting it before the
       skip is deliberate. */
    await expect(page.getByRole("button", { name: /Add an account by hand/ })).toBeVisible();

    const grouped = await page.getByText("ING (DE)", { exact: true })
      .isVisible().catch(() => false);
    test.skip(!grouped, "no imported accounts in this database");

    // Grouped by institution, using the adapter's display name — the accounts
    // table stores `ing`, which is right for matching and wrong for reading.
    await expect(page.getByText("ING (DE)", { exact: true })).toBeVisible();
    // The Route is on every row, because it decides what is safe to change.
    await expect(page.getByText("file", { exact: true }).first()).toBeVisible();
  });

  test("the old /accounts address redirects to /sources and keeps its query", async ({ request }) => {
    /* A config redirect (`MOVED_ROUTES`), answered before any page renders: 308 so a
       bookmark is rewritten, and Next carries the query string across. */
    const res = await request.get("/accounts?filter=x", { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(res.headers()["location"] ?? "").toMatch(/\/sources\?filter=x$/);
  });

  test("the old /import and /settings/providers addresses redirect and keep their query (#116)", async ({ request }) => {
    /* Import became Sources' second tab, and Providers took the bare `/settings`
       when Connections left (`MOVED_ROUTES`). `/settings` itself is not a moved
       route and answers 200: a bookmark to it lands on Providers, not a 404. */
    const imp = await request.get("/import?x=1", { maxRedirects: 0 });
    expect(imp.status()).toBe(308);
    expect(imp.headers()["location"] ?? "").toMatch(/\/sources\/import\?x=1$/);
    const providers = await request.get("/settings/providers?x=1", { maxRedirects: 0 });
    expect(providers.status()).toBe(308);
    expect(providers.headers()["location"] ?? "").toMatch(/\/settings\?x=1$/);
  });

  test("an old Connections bookmark, /settings with the consent result, lands on Connections and a bare /settings stays (#116)", async ({ request }) => {
    /* The callback used to land on `/settings?bank=...&reason=...&source=...`. That path has a page
       (Providers), so only a request carrying `bank` moves, and the rest of the query comes along. */
    const old = await request.get("/settings?bank=connected&reason=connected&source=s1", { maxRedirects: 0 });
    expect(old.status()).toBe(308);
    expect(old.headers()["location"] ?? "").toMatch(/\/sources\/connections\?.*bank=connected.*source=s1/);
    const bare = await request.get("/settings", { maxRedirects: 0 });
    expect(bare.status(), "a bare /settings is a page, Providers").toBe(200);
  });

  test("every old /insights/wrapped address redirects to the same path under /account/wrapped (#172)", async ({ request }) => {
    /* A subtree move in `MOVED_ROUTES`: the list, a year's story and its share image each
       land on the same path under Account, 308 so a bookmark is rewritten, query kept. */
    for (const [from, to] of [
      ["/insights/wrapped", /\/account\/wrapped$/],
      ["/insights/wrapped/2026", /\/account\/wrapped\/2026$/],
      ["/insights/wrapped/2026/share?card=money&size=square", /\/account\/wrapped\/2026\/share\?card=money&size=square$/],
    ] as const) {
      const res = await request.get(from, { maxRedirects: 0 });
      expect(res.status(), from).toBe(308);
      expect(res.headers()["location"] ?? "", from).toMatch(to);
    }
  });

  test("Sources' tabs are routes: Accounts, Import and Connections, in the strip under the title (#116)", async ({ page }) => {
    await page.goto("/sources");
    const tabs = page.getByRole("navigation", { name: "Sources readings" });
    await expect(tabs.getByRole("link")).toHaveText(SOURCES_NAV.items.map((i) => i.label));
    await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
    await tabs.getByRole("link", { name: "Connections", exact: true }).click();
    await page.waitForURL(/\/sources\/connections$/);
    await expect(tabs.getByRole("link", { name: "Connections", exact: true })).toHaveAttribute("aria-current", "page");
    // The rail keeps ONE row, marked, whichever tab is open: a tab is not a rail row.
    await expect(rail(page).getByRole("link", { name: "Sources", exact: true })).toHaveAttribute("aria-current", "page");
  });

  /* SETTINGS USED TO BE A DEAD END. The app bar's middle slot held either the
     section menu or the page title, never both, so /settings and
     /transactions showed a name where the navigation should have been — you
     could get in and not back out to a section without going home first. */
  /* ONE TEST PER STARTING PAGE, and the reason is measured rather than stylistic.
     Rendering `/` costs about 800ms of CPU and this server is single-threaded,
     so N parallel workers make one navigation take N × 800ms — 3s at the
     default worker count, 6s at eight. A test that navigates four times is
     therefore not four times as likely to be slow, it is four times as long,
     and it loses the race against a 15-second budget while testing nothing
     about duration. Same fix as the three sweeps further down this file:
     the cost becomes one navigation and the name becomes the page. */
  for (const path of ["/settings", "/transactions"]) {
    test(`the rail is on ${path}, not only the dashboard`, async ({ page }) => {
      await page.goto(path);
      const net = rail(page).getByRole("link", { name: "Net worth", exact: true });
      await expect(net).toBeVisible();
      await net.click();
      /* Left the page entirely, and landed on the section that was asked for.
         `waitForURL`, not `toHaveURL`: the second polls on the four-second
         expect budget, and one navigation under parallel load measures longer
         than that. See the note above `transactions is reachable`. */
      await page.waitForURL(/\/networth$/);
      // The section itself is marked now, not the group it lives in — there is
      // nothing collapsed for a group mark to stand in for.
      await expect(rail(page).getByRole("link", { name: "Net worth", exact: true }))
        .toHaveAttribute("aria-current", "page");
    });
  }

  test("a section is addressable, so deep links and the back button work", async ({ page }) => {
    /* The section was component state, then a hash, and is a route now — each
       step because the previous one could not answer a question. State had no
       address; a hash had an address the SERVER could not see, so every section's
       data loaded on every visit. */
    await page.goto("/budget");
    await expect(rail(page).getByRole("link", { name: "Budget", exact: true }))
      .toHaveAttribute("aria-current", "page");
    await expect(page.getByText("Category by category")).toBeVisible();
  });

  /* The sections were `/#budget` for months, so those URLs are in history and
     in notes. Landing on the overview instead would look like the section had
     been removed.

     ONE TEST PER LINK, AND THIS WAS THE SLOWEST THING IN THE SUITE — 8 to 10
     seconds of a 15-second budget, for two assertions. The cost is not the
     assertions: a hash is resolved by the CLIENT, so each of these renders the
     overview in full, redirects, and renders the destination. Two links was
     four page loads of the app's most expensive route, in one test, against a
     server that renders them one at a time. */
  for (const [hash, landing] of [["subscriptions", /\/subscriptions$/], ["portfolio", /\/portfolio$/]] as const) {
    test(`the old hash link /#${hash} still works, because it is in people's bookmarks`, async ({ page }) => {
      await page.goto(`/#${hash}`);
      /* `waitForURL`, NOT `toHaveURL`, and this is the test that most needed it.
         The redirect is a `useEffect` calling `router.replace`, so the URL only
         commits once the DESTINATION's payload has arrived — a second contended
         render, after the full overview this hash was served by. Polling that
         on the four-second expect budget is how the slowest test in the suite
         came to fail on the slowest thing it does. */
      await page.waitForURL(landing);
    });
  }

  test("settings is reachable by clicking, not just by URL", async ({ page }) => {
    // See the note above `transactions is reachable`: the account menu is
    // chrome, so the cheapest page that carries it is the honest place to click.
    // It is the avatar at the foot of the rail (#102), and Settings is behind it.
    await page.goto("/transactions");
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    // Waited as a navigation; see the note above `transactions is reachable`.
    await page.waitForURL(/\/settings$/);
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  });

  /* THESE TESTS ASSERT AGAINST WHATEVER IS IN data/khipu.db, which is one
     person's real bank history. That is a genuine weakness — the suite is only
     as meaningful as the data behind it, and it went red the day that database
     was emptied, saying nothing about the code. Skipping on an empty database
     keeps the signal honest rather than deleting the assertion; the real fix
     is a checked-in fixture database (ROADMAP §4). */
  test("transactions loads", async ({ page }) => {
    await page.goto("/transactions");
    /* Wait for EITHER outcome before asking which. `isVisible()` does not wait,
       so on an empty database it was asked before the empty state streamed in,
       answered no, and the test then waited for a table that would never come. */
    const emptyState = page.getByText("No transactions yet");
    await expect(emptyState.or(page.locator("table").first())).toBeVisible();
    const empty = await emptyState.isVisible();
    test.skip(empty, "no transactions imported — nothing to render");
    await expect(page.locator("table").first()).toBeVisible();
  });

  /* THE TRANSACTION DRAWER (khipu-private#419), READ-ONLY: it opens from a row, holds focus,
     and gives it back on Escape. Nothing is saved, so it needs no `@mutates`. */
  test("a transaction opens a drawer that traps focus and closes on Escape", async ({ page }) => {
    await page.goto("/transactions");
    const emptyState = page.getByText("No transactions yet");
    await expect(emptyState.or(page.locator("table").first())).toBeVisible();
    test.skip(await emptyState.isVisible(), "no transactions imported — nothing to open");

    const opener = page.locator("tbody button[aria-haspopup=dialog]").first();
    await opener.click();
    const drawer = page.getByRole("dialog", { name: "Transaction details" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText("How it is filed")).toBeVisible();
    // The per-row icon actions are gone: everything is in the drawer.
    await expect(page.locator("tbody").getByTitle("Create a rule from this merchant")).toHaveCount(0);

    // Tab many times: focus must never leave the drawer.
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  /* PER ROUTE, for the reason given above the hash links: three navigations in
     one test made this the joint-slowest in the suite at 9.6s, and a console
     error on `/transactions` reported itself as "no console errors on any
     route" — a name that says which route is the whole point of the check. */
  for (const path of ["/", "/settings", "/transactions"]) {
    test(`no console errors on ${path}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(e.message));

      await page.goto(path);
      // The app is server-rendered; once the DOM is there the page is real.
      // networkidle waits an extra 500ms of silence for nothing.
      await page.waitForLoadState("domcontentloaded");

      /* AND THEN LEAVE, which the one-test-per-route split would otherwise have
         dropped. The sweep this replaced walked three routes in one context, so
         it also watched each page being torn down — where a timer that outlives
         its component or an effect cleanup that throws actually shows up, and
         that failure class is the reason `background work` below exists. The
         destination is the cheapest route there is; the point is the departure,
         not the arrival. */
      await page.goto(path === "/insurance" ? "/goals" : "/insurance");
      await page.waitForLoadState("domcontentloaded");

      const real = errors.filter((e) => !/hydrat|Warning:/i.test(e));
      expect(real, `console errors on ${path} (and on leaving it):\n${real.join("\n")}`)
        .toHaveLength(0);
    });
  }
});

test.describe("overview", () => {
  /* EVERY TEST BELOW ASSERTS ON FIGURES, and with no transactions imported the
     overview is deliberately not figures at all — it is the getting-started
     card, because a dashboard of zeroes invites a reader to believe the app
     looked and found nothing rather than that it has nothing to look at.

     Skipping is the honest response: these tests say nothing about the code
     when there is no data behind them. Guarded once here rather than five
     times below, so a new overview test inherits it. The standing fix is a
     checked-in fixture database — ROADMAP §4. */
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    /* SETTLE BEFORE DECIDING (see `settled`): `isVisible` answers for the instant it
       is asked, and at DOMContentLoaded the route is still streaming behind its
       loading shell. Asked then, an EMPTY database answered "not empty", the guard
       let the test run, and "the tiles beside the score" failed on a page that has
       no tiles: reliably on the phone project, whose first paint is later. Wait for
       either outcome, the empty card or the score's own label, and only then ask. */
    await settled(page, /Nothing here yet|Financial health/);
    const empty = await page.getByText("Nothing here yet").isVisible().catch(() => false);
    test.skip(empty, "no transactions imported — the overview shows getting-started");
  });

  test("the first screen is figures, not prose @responsive", async ({ page }, testInfo) => {
    /* The measured regression this guards: 240 words above the fold before a
       single figure about the reader's own money. NN/g puts 65% of above-fold
       attention in the top half of the first viewport.

       THE WORD COUNT IS NOT THE POINT OF THIS TEST ANY MORE, and that is the whole
       improvement: it is measured on every route by the page-contract loop, from one
       helper, against one number. For a year it lived here and only here, which is
       how a nine-panel Settings page reached 236 words above the fold without
       failing anything. It stays asserted here as well because this is the route the
       number was derived on and the one that can skip itself when the database is
       empty — a duplicate assertion is cheap and this one has history.

       WHAT ONLY THIS TEST CAN SAY is the 2.5-screen budget. Every other route is
       held to the 3.5-screen regression line, deliberately loose; the overview is
       held to the budget itself. */
    const m = await aboveFold(page);
    expect(m.words, `the overview has ${m.words} words above the fold`)
      .toBeLessThanOrEqual(wordsAllowedOn("/"));
    /* A PHONE GETS 2.75, AND THE COCKPIT IS WHY — a deliberate exception the
       owner agreed to. Four gauges with a status each, and the findings beside
       them, are what this page is for; on a phone they stack under the hero.
       Measured October 2026 against the real database: 2.04 screens before the
       cockpit, 3.2 with it as first built, 2.62 after laying the gauges two by
       two, dropping the sparkline below tablet width and a card that repeated
       the notice. The desktop budget did not move. */
    /* AND 3.75 SINCE THE OWNER ASKED FOR MORE CHARTS ON IT (October 2026):
       the score's breakdown moved into a modal and four charts arrived — the
       last twelve months, what you own, day-to-day by category, and the
       committed year ahead — which stack one per row on a phone. Measured
       3.58 screens on the real database; desktop is 1.88 and keeps 2.5. Every
       other route's phone ceiling is 5.5. */
    /* AND THE MONEY-FLOW TILES AND THE TIMEFRAME (October 2026, after MyCFO):
       four tiles under a timeframe picker and a banner across the page, in place
       of the income meters and the findings card. Stacked one per row the tiles
       measured 3.81, so four now lay out two by two on a phone (`StatRow`), with a
       small icon in the label row. 3.74 on a copy of a large database against
       3.56 for `main` on the same copy, with a bank out of sync — which hides the
       month-so-far card; when it shows, the page is about a fifth of a screen
       longer, on `main` as here. Desktop 2.07. `/` measured 115 words above the
       fold on `main` and 143 here — under the budget itself — so its stale
       `OVER_BUDGET` line was deleted. */
    /* AND 4.0 SINCE THE OWNER ASKED FOR A GREETING AND CARDS (October 2026): a
       "Welcome back" row with the timeframe above the score card, and the verdict
       and the sync notice moved out of the card into the banner as cards. Measured
       3.75 on the copy — at the old line exactly, with no margin at all — and the
       month-so-far card adds about a fifth of a screen whenever every bank is in
       sync, which already put `main` over 3.75. 4.0 holds both. With the tiles
       then moved beside the score it measures 3.62; desktop is 1.86 and keeps
       2.5, and every other route's phone ceiling is 5.5. */
    /* AND #105 RE-LAID THE TOP ON LEFT OVER: a Left over hero with the score beside
       it, three terms under, and net worth moved into the "What you own" card.
       The line is unchanged. Not yet measured: the redesign's browser run happens
       once, on the integration branch, and the number goes here when it does. */
    const ceiling = testInfo.project.name === "mobile" ? 4.0 : 2.5;
    expect(m.screens, "the overview should not need three screens").toBeLessThan(ceiling);
  });

  test("a timeframe asks for its window alone, never the page, and the link keeps it", async ({ page }) => {
    /* READ-ONLY: a pick reads one window from `/internal/overview/flow` and writes
       nothing. The picker is a popover, so this is the only place its opening, a
       preset and an applied range are exercised. */
    /* A ROUND TRIP IS AN RSC FETCH, NOT A PAGE LOAD: `router.replace` asks the
       server for the route's payload with an `RSC` header and never loads a new
       document, so counting documents alone could not fail. Both are counted —
       except PREFETCHES, which Next fires for every link that scrolls into view
       (the tiles are links) and which change nothing on the page. */
    let trips = 0;
    let windows = 0;
    page.on("request", (r) => {
      const h = r.headers();
      if (r.url().includes("/internal/overview/flow")) { windows++; return; }
      if (h["next-router-prefetch"] === "1") return;
      if (r.resourceType() === "document" || h["rsc"] === "1" || r.url().includes("_rsc=")) trips++;
    });
    const flow = page.locator('[data-slot="hero-card"]');
    const picker = page.locator('[data-slot="range-picker"]');
    await expect(picker).toBeVisible();

    await picker.click();
    await page.getByRole("button", { name: /^Last 3 months/ }).click();
    await expect(page).toHaveURL(/[?&]period=3m/);
    await expect(picker).toContainText("Last 3 months");

    /* A range of the first two months the grid offers — whichever this
       database has closed — applied, and carried in the link. */
    await picker.click();
    const months = page.locator('[data-slot="range-panel"] [role="group"] button:not([disabled])');
    await months.first().click();
    await months.nth(1).click();
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/[?&]from=\d{4}-\d{2}&to=\d{4}-\d{2}/);
    await expect(flow.locator('[data-slot="flow-term"][aria-busy="true"]')).toHaveCount(0);
    await expect(flow.locator('[data-slot="stat"]').first()).toBeVisible();
    expect(trips, "a timeframe re-rendered the whole page instead of asking for its window").toBe(0);
    expect(windows, "each pick asks for exactly one window").toBe(2);

    /* The score does not follow the timeframe. (The hero figure is Left over now,
       which does; the score has its own slot.) */
    const score = await page.locator('[data-slot="score-value"]').innerText();
    await page.reload();
    await expect(page.locator('[data-slot="score-value"]')).toHaveText(score);
  });

  test("the tiles beside the score are one height in each row, whatever their notes @responsive", async ({ page }) => {
    /* A TILE'S NOTE MAY RUN TO ONE LINE OR TWO, and the row must not show it: the
       first version left a one-line tile shorter than its neighbour, and the owner
       saw it on screen before anything here did. Rows are found by their top edge,
       so this holds two by two beside the score and in one row of four alike. */
    const tiles = page.locator('[data-slot="hero-card"] [data-slot="flow-term"]');
    await expect(tiles.first()).toBeVisible();
    const boxes = await tiles.evaluateAll((els) => els.map((e) => {
      const r = e.querySelector('[data-slot="stat"]')!.getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height) };
    }));
    test.skip(boxes.length < 2, "the money flow is withheld in this data");
    const rows = Map.groupBy(boxes, (b) => b.top);
    for (const [top, row] of rows) {
      expect(new Set(row.map((b) => b.height)).size, `the tiles in the row at y=${top} differ in height`).toBe(1);
    }
  });

  test("a signal expands to show its action and provenance", async ({ page }) => {
    // Any signal will do. Naming one is brittle: findings the model's plan
    // already covers are deliberately collapsed out of these lists.
    // The ranked lists are collapsed by default now, so open one first.
    /* Both lists are data-dependent — with everything reconciled and nothing
       idle there are no findings to rank, which is a good state to be in and
       says nothing about this code. */
    /* SETTLE BEFORE DECIDING. The ranked lists are client components, so at
       `domcontentloaded` the buttons do not exist yet and an immediate
       `isVisible()` returns false on a database that has plenty of signals —
       measured directly: false at once, true three seconds later. This test
       skipped itself in some runs and passed in others for that reason alone.
       A shorter wait than the default because the honest no-signals case is a
       real one here and should not cost ten seconds to reach. */
    await settled(page, /Worth a look|Also worth doing/, 4_000);
    const list = page.getByRole("button", { name: /Worth a look|Also worth doing/ }).first();
    test.skip(!(await list.isVisible().catch(() => false)), "no ranked signals in this data");
    await list.click();
    const rows = page.getByTestId("signal-row");
    expect(await rows.count()).toBeGreaterThan(0);
    await rows.first().getByRole("button").first().click();
    await expect(page.getByText(/^Based on:/).first()).toBeVisible();
  });

  test("worth-doing signals are ranked by value, descending", async ({ page }) => {
    /* THIS DID NOT OPEN THE SECTION, AND THE SECTION IS COLLAPSED BY DEFAULT. So
       the rows it ranks were never in the DOM: `values` came back empty and
       `expect([]).toEqual([])` passed on every run since the lists were folded.
       Found by porting the sibling claims, not by failing — a check that cannot
       fail is worse than none, because the page looks guarded.

       AND OPENING IT IS WHY THIS STAYS IN A BROWSER. The rows are behind a click,
       so a server-rendered string does not contain them; the ranking itself is
       `signals.ts`'s to get right and this is the only thing asserting the screen
       shows that order. */
    await settled(page, /Also worth doing/, 4_000);
    const list = page.getByRole("button", { name: /Also worth doing/ }).first();
    test.skip(!(await list.isVisible().catch(() => false)),
      "no findings with an annual value in this data — nothing to rank");
    await list.click();

    const values = await page.getByText(/\/yr$/).allInnerTexts();
    expect(values.length, "the section opened and has no valued rows in it")
      .toBeGreaterThan(0);
    const nums = values.map((v) => Number(v.replace(/[^\d.]/g, "")));
    expect(nums).toEqual([...nums].sort((a, b) => b - a));
  });

  test("a recommendation navigates to the tab that answers it", async ({ page }) => {
    const rows = page.getByTestId("signal-row");
    const count = await rows.count();
    for (let i = 0; i < count; i++) {
      await rows.nth(i).getByRole("button").first().click();
      const go = page.getByRole("button", { name: /Take me there/ });
      if (await go.count() > 0) {
        await go.first().click();
        // A signal points either at another tab or at another route — data
        // problems link to Settings. Both are "took me somewhere useful";
        // asserting only the tab case fails on whichever happens to be first.
        await page.waitForLoadState("domcontentloaded");
        const url = new URL(page.url());
        const movedRoute = url.pathname !== "/";
        const activeTab = await page.locator('[role="tab"][data-state="active"]').count();
        if (movedRoute) {
          expect(url.pathname).not.toBe("/");
        } else {
          expect(activeTab).toBeGreaterThan(0);
          await expect(page.locator('[role="tab"][data-state="active"]')).not.toHaveText("Overview");
        }
        return;
      }
    }
    test.skip();
  });
});

test.describe("navigation", () => {
  /* The tab list is READ FROM THE PAGE, not written here. It used to be a
     hardcoded array, so adding the Budget tab left it untested — the test went
     on happily proving the six tabs that already worked. A list of things to
     check that does not come from the thing being checked will always lag it. */
  /* Walks the nav the way a person does: open each group, open each item in
     it. Driven from NAV_GROUPS rather than a list written here, so a section
     added to the menu is a section this test starts covering — the hardcoded
     version silently skipped the Budget tab for a whole session. */
  /* DRIVEN OFF `NAV_GROUPS`, so a section added to the menu is a section this
     test starts covering — the hardcoded version silently skipped the Budget
     tab for a whole session.

     Navigating by href rather than by clicking through the dropdown: every item
     is a real route now, so the href IS the thing under test, and the menu
     interaction is covered by "the section menu is on every page". On a phone
     the nav scrolls sideways and the dropdown closes behind a real navigation,
     so driving it by click tested the scroll behaviour of a menu rather than
     whether the sections load.

     ONE TEST PER SECTION. The third and last of the sweeps that were one test
     each: a nested walk of every group and every item, on both viewports, at
     10.3s of a 15-second budget. None of the three was failing on its subject
     — they were failing, or about to, on being a sum. A section that 500s now
     names itself instead of failing a test called "every section". */
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      test(`${item.label} opens without error @responsive`, async ({ page }) => {
        const response = await page.goto(item.href);
        expect(response?.status(), `${item.label} (${item.href})`).toBeLessThan(400);
        await expect(page.locator("body")).not.toContainText("Application error");
        await expect(page.getByRole("main")).toBeVisible();
        // The section itself is marked. It used to be the GROUP, because the group
        // was a dropdown and the section inside it was not on screen; every section
        // is a visible row now, so the mark goes on the row you are on.
        /* ON A PHONE THE ROW IS IN ITS GROUP'S SHEET (#110), so `reach` opens it. */
        await expect(await reach(page, item.label)).toHaveAttribute("aria-current", "page");
      });
    }
  }

  test("planned sections are listed and reachable, not greyed out", async ({ page }) => {
    /* Hiding them makes the app look smaller than it is; disabling them looks
       like a bug. They open a page that says what they will do. */
    // Cheapest page carrying the menu; see the note above `transactions is
    // reachable`. Not `/insurance` itself, which is where this one lands.
    await page.goto("/transactions");
    const insurance = rail(page).getByRole("link", { name: "Insurance", exact: true });
    // Listed, marked, and clickable — no group to open first.
    await expect(insurance).toContainText("Soon");
    await insurance.click();
    // Waited as a navigation; see the note above `transactions is reachable`.
    await page.waitForURL(/\/insurance$/);
    await expect(page.getByText("Insurance", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Not built yet")).toBeVisible();
  });

  test("portfolio shows returns and both charts", async ({ page }) => {
    /* Straight to the route. Clicking through the menu now performs a real
       navigation, and reading visibility immediately afterwards raced it — the
       test skipped itself because the page had not arrived yet, which is the
       worst kind of green.

       DEEP-LINKED TO THE VIEW, not to the route. The charts moved behind the
       Returns view when Portfolio was split in three; landing on Holdings and
       asserting they are visible would fail for a reason that is not a bug —
       and `?view=` exists precisely so a link can say which reading it means. */
    await page.goto("/portfolio/returns");
    await page.waitForLoadState("domcontentloaded");

    // Resolve first, then decide whether to skip — see `settled`. This test
    // used to skip itself in the full parallel suite and pass when run alone.
    await settled(page, /Time-weighted return|No return history yet|No holdings yet/);
    const bare = !(await page.getByText("Time-weighted return").isVisible());
    test.skip(bare, "no trade history imported — nothing to chart");
    await expect(page.getByText("Time-weighted return")).toBeVisible();
    await expect(page.getByText("Value and money paid in")).toBeVisible();
    await expect(page.getByText("Growth, rebased to 100")).toBeVisible();
    expect(await page.locator("svg path[stroke-width='2']").count()).toBeGreaterThan(1);
  });

  test("the monthly matrix agrees with itself, and leaves blanks blank @responsive", async ({ page }) => {
    /* -----------------------------------------------------------------------
       THE MATRIX SHOWS THE SAME INDEX AS THE TILE, EIGHTY TIMES.

       That multiplication is the reason for the assertions below rather than a
       screenshot. Two of the three ways this table can be wrong produce a page
       that looks entirely correct:

       1. A CELL THAT SHOULD BE BLANK CARRIES A NUMBER. Months before the first
          trade and the month in progress have no measurement. Printed as 0.0
          they are indistinguishable from a month that was measured and did not
          move, and the reader concludes the portfolio was flat through years it
          did not exist for. Asserted as the shape of the newest row: figures,
          then nothing, and never a figure after a blank.
       2. THE YEAR COLUMN AND THE CUMULATIVE COLUMN DISAGREE. They are two
          readings of one index — cumulative is where it stood at the end of
          each row, the year figure is how far it moved during that row — so
          each row's cumulative must be the row above it compounded with this
          row's year. Both derive from the same array, so a wiring error that
          swapped, mis-scaled or dropped either column breaks the chain while
          leaving a table full of plausible percentages.

       AN EARLIER VERSION OF THIS TEST COMPARED THE NEWEST CUMULATIVE AGAINST
       THE TIME-WEIGHTED RETURN TILE, and it was wrong in the way this file has
       been wrong before. The tile is the index at TODAY; the newest row's
       cumulative is the index at the last FINISHED month, deliberately, because
       the current month is blank. They agree only in the days before a new
       month accrues anything — it passed on 1 August by 0.000 and, replayed
       against the same real series truncated mid-month, missed by up to 15
       points. A test that goes red for a CORRECT implementation on most days of
       any month is worse than no test. The chain below uses only figures that
       are on the screen together and share one scope.

       The arithmetic itself is covered against literal arrays in
       `src/lib/__tests__/monthly-returns.test.ts`. What only a browser can
       check is that the wiring reaches the screen intact.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/months");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Monthly returns|No return history yet|No holdings yet/);

    const matrix = page.locator('[data-slot="card"]').filter({ hasText: "Monthly returns" });
    test.skip(!(await matrix.first().isVisible()), "no trade history imported — no months to show");

    /* SCOPE, ON THE TABLE, IN WORDS — and it matters MORE now that the table has a
       screen of its own, not less. The two scopes used to share one view: the charts
       were moved by a chart range and this was not, so the table had to say which
       it was. On its own screen a reader arrives with no range control in sight and could
       reasonably assume the last one they touched still applies. It says so either
       way, which is why this assertion stayed here while the two below it moved to
       the Returns view where their subjects now live. */
    await expect(matrix).toContainText("since inception");
    /* NOT `toContainText("not")`, which was the first version of this line and
       proved nothing — a substring match that "cannot" and "nothing" both satisfy.
       The claim is that the table disclaims a control on ANOTHER screen, so the
       assertion has to be the disclaimer. */
    await expect(matrix, "the table no longer disclaims the Returns chart range")
      .toContainText(/not.{0,20}moved by that view/s);

    const rows = matrix.locator("tbody tr");
    expect(await rows.count(), "no year rows").toBeGreaterThan(0);

    const newest = rows.first();
    const cells = await newest.locator("td").allInnerTexts();
    // Twelve months, then the year and the cumulative.
    expect(cells.length).toBe(14);

    const months = cells.slice(0, 12).map((t) => t.trim());
    const filled = months.filter((t) => t !== "");
    expect(filled.length, "the newest year has no finished month").toBeGreaterThan(0);
    // Every figure comes before every blank: a gap in the middle of the newest
    // year would mean months are being dropped rather than not yet measured.
    expect(months.slice(0, filled.length).every((t) => t !== ""),
      `months out of order in the newest row: ${JSON.stringify(months)}`).toBe(true);
    for (const t of filled) {
      expect(t, `a month cell reads "${t}"`).toMatch(/^[+-]?\d+\.\d(\s*◦)?$/);
    }

    /* THE CHAIN. Rows are newest first, so walk them backwards from inception:
       the oldest row's cumulative is its own year figure (the index starts at
       the base), and every row after it is the one before compounded with its
       own year. Tolerance is a tenth of a point per link, because each figure
       on screen is rounded to one decimal and the error accumulates. */
    const table = await rows.evaluateAll((trs) => trs.map((tr) => {
      const tds = [...tr.querySelectorAll("td")].map((td) => td.textContent!.trim());
      return { year: tr.querySelector("th")!.textContent!.trim(), tds };
    }));
    /* Strip everything that is not the number. A cell carries a leading `+`, a
       coverage glyph, or both — `Number("+16.9◦")` is NaN, which compares false
       against every bound and would have made this whole chain vacuous had it
       not been written to report the value it read. */
    const asNum = (s: string) => {
      const n = Number(s.replace("−", "-").replace(/[^\d.\-]/g, ""));
      expect(Number.isFinite(n), `cannot read a figure from "${s}"`).toBe(true);
      return n;
    };

    let compounded = 1;
    for (const r of [...table].reverse()) {
      const yearPct = asNum(r.tds[12]!);
      const cumPct = asNum(r.tds[13]!);
      compounded *= 1 + yearPct / 100;
      const expected = (compounded - 1) * 100;
      expect(Math.abs(expected - cumPct),
        `${r.year}: the year column compounds to ${expected.toFixed(2)}% but the `
        + `cumulative column says ${cumPct}%`).toBeLessThanOrEqual(0.1 * table.length);
    }

    /* FOURTEEN COLUMNS ON A 412px SCREEN, which is why this test is
       `@responsive`. Sideways scroll is the honest answer for a wide table; a
       sideways scroll that carries the year label off the left edge is not,
       because the row then says nothing about which year it describes — the
       failure the spec names. Scroll it to the far end and the label must still
       be there. */
    const scroller = matrix.locator("div.overflow-x-auto").first();
    const scrolled = await scroller.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      return el.scrollLeft;
    });
    const label = newest.locator("th").first();
    const pinned = await label.evaluate((el) => {
      const own = el.getBoundingClientRect();
      const box = el.closest("div.overflow-x-auto")!.getBoundingClientRect();
      return { offset: Math.round(own.left - box.left), width: Math.round(own.width) };
    });

    if (scrolled === 0) {
      // Desktop: all fourteen columns fit, so there is nothing to scroll and
      // nothing to pin. Skipping the check here rather than asserting a
      // tautology — the mobile project is where this claim has teeth.
      expect(pinned.offset, "an unscrolled table still starts at its left edge").toBe(0);
    } else {
      /* `Math.abs`, and the reason is worth recording: written as
         `offset <= 1` this assertion passed with the pinning REMOVED, because a
         label scrolled 300px off the left edge has an offset of −300, which is
         comfortably less than one. A one-sided bound on a two-sided quantity is
         how a test comes to assert nothing at all. */
      expect(Math.abs(pinned.offset),
        `the year label sat ${pinned.offset}px from the edge after scrolling ${scrolled}px`)
        .toBeLessThanOrEqual(1);
      expect(pinned.width, "the year label collapsed").toBeGreaterThan(20);
    }
  });

  test("the risk tiles compare against the benchmark over one window", async ({ page }) => {
    /* -----------------------------------------------------------------------
       A VOLATILITY FIGURE ON ITS OWN IS NOT A FACT ANYONE CAN USE. The chart
       has drawn a benchmark beside the portfolio for months while these two
       tiles reported risk against nothing at all.

       What a browser can check that the unit tests cannot is that BOTH figures
       reach the screen from the same window. The arithmetic is covered in
       `src/lib/__tests__/risk-comparison.test.ts`, including the intersection
       rule the whole ticket exists for. The failure mode here is a layout one:
       print the benchmark's figure and not the portfolio's, and the reader
       compares it against the big number above — which is measured over the
       portfolio's own day set, over its whole history. That reintroduces the
       exact mistake at the last possible moment, and it looks fine.

       So: every comparison line carries a day count, both sides, and the same
       count as its neighbour. And best/worst day stays off the benchmark —
       nobody holds an index, so its worst day did not happen to anyone.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/returns");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Max drawdown|No return history yet|No holdings yet/);

    const tiles = page.locator('[data-slot="stat"]');
    const risk = tiles.filter({ hasText: /Max drawdown|Volatility/ });
    test.skip(!(await risk.first().isVisible()), "no trade history imported — no risk to report");
    await expect(risk).toHaveCount(2);

    /* THE TWO SCOPES ON THIS SCREEN, and these assertions moved here from the matrix
       test when the matrix moved to its own reading. The tiles beside the chart say
       the chart range does not move them; the one figure it DOES move — the benchmark
       badge — names the window it used. Both are statements about THIS view, and
       asserting them from a test whose subject is a table on another screen was only
       ever an accident of them having shared one. */
    await expect(page.getByText(/chart range reshapes the curve/)).toBeVisible();
    await expect(page.getByText(/(ahead of|behind).*over the whole history/)).toBeVisible();

    const lines = await risk.allInnerTexts();
    let label = "";
    for (const text of lines) {
      /* Either a comparison or a stated reason there is none. Silence is the
         one outcome that is not allowed: three benchmark candidates are
         configured and one has no prices, so "nothing to compare" is a state a
         real reader reaches and an empty tile reads as a broken feature. */
      const compared = /([\d,]+) shared days/.exec(text);
      if (!compared) {
        expect(text, `a risk tile shows neither a comparison nor a reason:\n${text}`)
          .toMatch(/Too little overlap|No benchmark resolved/);
        continue;
      }
      /* Both sides, in the same line, so neither can be read against the
         headline above it by mistake: the headline covers the portfolio's whole
         history on its own day set, the comparison covers the shared window. */
      const figures = text.match(/-?\d+\.\d%/g) ?? [];
      expect(figures.length,
        `a comparison line should carry the portfolio's figure and the benchmark's:\n${text}`)
        .toBeGreaterThanOrEqual(3);
      expect(text).toMatch(/you\s+-?\d+\.\d%/);

      /* The benchmark is NAMED. A line of two bare percentages would satisfy
         every count above and tell the reader nothing about what the second
         figure is. */
      const named = /shared days — you\s+-?\d+\.\d%,\s+(.+?)\s+-?\d+\.\d%/.exec(
        text.replace(/\s+/g, " "));
      expect(named, `the comparison does not name what it compares against:\n${text}`)
        .not.toBeNull();
      label = named![1]!;

      /* NO ASSERTION HERE THAT THE TWO TILES SHARE A DAY COUNT. An earlier
         version had one and it could not fail: both tiles render `risk.days`
         off the same object, so no code path produces two counts. The claim
         worth testing is that the count is a real window rather than a
         placeholder, and that the arithmetic behind it obeys the intersection
         rule — which is what the unit tests are for. */
      expect(Number(compared[1]!.replace(/,/g, "")),
        "the comparison window is too short to be one").toBeGreaterThan(30);
    }

    /* Best and worst day are the portfolio's alone, deliberately: nobody holds
       an index, so its single worst day did not happen to anyone.

       SCOPED TO THE LINE, and the first attempt was not. `getByText(/Worst
       day.*FTSE/)` with a newline-crossing wildcard matches every ANCESTOR
       containing both strings — the card, main, body — so it reported a hit on
       a page where the two are screens apart. Read the one element and check
       what it actually says.

       AND IT IS NOT WRAPPED IN `if (visible)`. An assertion that passes by not
       running is the failure this repo keeps rediscovering; the skip above
       already established there is trade history, and with trade history there
       is a worst day. If that stops being true the right outcome is a red test
       asking why, not a silent pass. */
    const worst = page.getByText(/Worst day/).first();
    await expect(worst).toBeVisible();
    const line = await worst.evaluate((el) => el.closest("div")!.textContent ?? "");
    // Against the label the comparison actually used, not a list of index names
    // this test would have to be edited to keep current.
    expect(label, "no benchmark label was captured above").not.toBe("");
    expect(line, "best/worst day was extended to the benchmark").not.toContain(label);
  });

  /* -------------------------------------------------------------------------
     THREE VIEWS, ONE HERO.

     Portfolio was one scroll answering three unrelated questions. Splitting it
     had one hard requirement — that the split cost nothing a reader could see
     going wrong — and two of the three ways it could go wrong are invisible to
     a type or a build:

     1. THE HERO DRIFTS. Every view has a different amount of content, and the
        figure is supposed to be the fixed point a reader returns to. The page
        contract already pins it under y=160 on arrival; nothing pinned it
        across a view change, and a hero that moves by 40px between tabs is
        exactly the "re-find the figure every time" complaint that produced the
        contract in the first place.
     2. A VIEW IS MOUNTED BUT EMPTY. Returns with no trade history and Income
        with no payers both used to be sections that simply did not render — an
        absence nobody noticed on a long page. As a tab the reader just clicked,
        the same absence reads as a broken app, so each view owes an answer.

     And the reload is the acceptance criterion verbatim: the choice is in the
     URL, so it survives one. It is written client-side with `history.pushState`
     rather than a router navigation, which is the part that could plausibly not
     work — a URL that changes but is not honoured on reload would look correct
     in every screenshot.
  ------------------------------------------------------------------------- */
  test("Portfolio is eight readings at their own routes, four tabs and four behind More, each with its own hero @responsive", async ({ page }, testInfo) => {
    await page.goto("/portfolio");
    await page.waitForLoadState("domcontentloaded");

    /* THE SWITCHER IS THE FRAME'S SECTION RAIL. It was a segmented control inside
       the content column, and Settings had grown a second, differently-drawn one
       a level up; both moved into the rail. What is under test here did not
       change — one hero, the choice in the URL — only where the reader presses.

       EIGHT, WITH TODAY; SEVEN BEFORE IT, AND FIVE BEFORE THAT. Holdings became Allocation and Positions and Returns
       became Returns and By month, because two of the five were still several
       questions on one scroll — the defect the route itself had before it was split,
       one level down. The count is read from `SUB_NAVS`, so this test grows with the
       list rather than lagging it. */
    await settled(page, /Where the money is|No holdings yet/);
    test.skip(!(await page.locator('[data-slot="view-blurb"]').isVisible()),
      "no holdings imported — the route is its empty state");

    /* THE HERO'S TOP AND THE BLURB'S TOP, because only the pair can fail. (khipu-private#410:
       each tab is its own render now, so what the pair catches is a tab that
       renders a notice or a stat row the others do not.) The
       hero is `Page`'s first child and so is nearly pinned by construction; the
       blurb is the last thing ABOVE the view body, so its y-position is a running
       total of the hero, the priced-coverage notice, the stat row and the assist.
       Render any one of those per view — the exact regression this split invites —
       and the blurb moves while the hero does not. Every view added to this route
       re-runs that risk, which is why the check loops the list rather than naming
       three.

       IT USED TO MEASURE THE SWITCHER, which sat in the same place. The switcher
       is in the rail now, where its y says nothing about the page, so the
       measurement moved to the element that still occupies the boundary. */
    const bandTops = () => page.evaluate(() => {
      const top = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : -1;
      };
      return [
        top('[data-slot="page-hero"]'),
        top('[data-slot="view-blurb"]'),
      ].join("/");
    });

    /* Each view is identified by something only it renders, and by the answer
       it gives when it has nothing — never by a chart, which is absent for a
       legitimate reason on a database with no trades. */
    /* Read, not assumed: the assist only exists when an OpenRouter key is
       configured. What must hold either way is that the count is the same on
       every view and never more than one. */
    const assists = await page.locator('[data-slot="assist"]').count();
    expect(assists, "at most one AI assist per page").toBeLessThanOrEqual(1);

    /* THE KEY IS NOT THE LABEL LOWERCASED, and assuming it was is how this test
       first failed: "By month" is carried in the URL as `months`. They are different
       strings for different readers — one is what a person reads, the other is what
       a link has to survive being typed — so both are named. */
    const VIEWS = [
      { label: "Allocation", key: "allocation", marker: /Where the money is/ },
      { label: "Positions", key: "positions", marker: /Click a market value to edit it/ },
      /* The heading's own sentence, which renders before any price has arrived
         and whether or not the feed answers — never a figure, which depends on
         the market being open. */
      { label: "Today", key: "today", marker: /Each price names\s+the time of its trade/ },
      { label: "Returns", key: "returns", marker: /Time-weighted return|No return history yet/ },
      /* The matrix's own empty answer is a THIRD one, and it is not the curve's: a
         portfolio with trades but no finished month has a return index and nothing
         to decompose yet, which is a different sentence from having no index. */
      { label: "By month", key: "months", marker: /Monthly returns|No finished month yet|No return history yet/ },
      { label: "Income", key: "income", marker: /Expected over the next 12 months|No dividends recorded/ },
      /* Both empty answers are markers too, and they are different answers: a
         reader holding no coins and a reader who has never imported any get the
         same empty table and need different sentences. */
      { label: "Crypto", key: "crypto", marker: /Quantities are in coin units|No coins held|No crypto imported yet/ },
      /* Same pair of empty answers, for the same reason: nothing sold and
         nothing imported are different facts about a reader. */
      { label: "Realised", key: "realised", marker: /A sale consumes lots|Nothing sold yet|No trade history imported/ },
    ];

    /* READ FROM THE LIST, NOT WRITTEN HERE. A reading added to `SUB_NAVS` without a
       marker below is one this test would otherwise walk past in silence, leaving a
       reading with no assertion that it renders anything at all — and a title with a
       count in it that quietly stops being true. */
    const listed = SUB_NAVS.find((n) => n.section === "portfolio")!.items;
    expect(VIEWS.map((v) => v.label)).toEqual(listed.map((i) => i.label));
    expect(VIEWS.map((v) => v.key)).toEqual(listed.map((i) => i.key));

    const strip = page.getByRole("navigation", { name: "Portfolio readings" });
    await expect(strip).toBeVisible();
    const bands: string[] = [];
    /* FOUR TABS AND FOUR BEHIND MORE (ADR-0038), READ FROM THE TABLE. Which reading is
       which is `SubSection.overflow`, so this loop follows the table rather than
       naming the four. A tab is a link in the strip; an overflow reading is a menu
       item reached through the trigger, and while one is active the trigger is the
       current tab and names it ("More: Crypto"). */
    const behind = new Set(listed.filter((i) => i.overflow).map((i) => i.key));
    expect([...behind], "the four readings behind More").toEqual(["today", "months", "crypto", "realised"]);
    expect(await strip.getByRole("link").allTextContents(), "the strip's four tabs")
      .toEqual(["Allocation", "Positions", "Returns", "Income"]);
    for (const v of VIEWS) {
      const more = behind.has(v.key);
      if (more) {
        await strip.getByRole("button", { name: /^More/ }).click();
        await page.getByRole("menuitem", { name: v.label, exact: true }).click();
      } else {
        await strip.getByRole("link", { name: v.label, exact: true }).click();
      }
      await expect(page).toHaveURL(new RegExp(v.key === "allocation" ? "/portfolio$" : `/portfolio/${v.key}$`));
      await expect(page.getByText(v.marker).first()).toBeVisible();
      await expect(more
        ? strip.getByRole("button", { name: `More: ${v.label}` })
        : strip.getByRole("link", { name: v.label, exact: true }))
        .toHaveAttribute("aria-current", "page");
      await expect(strip.locator('[aria-current="page"]')).toHaveCount(1);
      // No submenu in the rail: the readings are the strip's.
      await expect(rail(page).getByRole("link", { name: v.label, exact: true })).toHaveCount(0);

      // One figure, one rail, one blurb, at most one assist — on every view. The
      // whole point of keeping them outside the view body is not being multiplied
      // by the number of views.
      await expect(page.locator('[data-slot="page-hero"]')).toHaveCount(1);
      await expect(strip).toHaveCount(1);
      await expect(page.locator('[data-slot="view-blurb"]')).toHaveCount(1);
      await expect(page.locator('[data-slot="assist"]')).toHaveCount(assists);
      await expect(page.locator("h1")).toHaveCount(1);

      /* AND NO READING IS ABSURDLY LONG. This is why the split happened: with five
         readings the longest was 3.8 screens and the next two 2.8. See
         `SCROLL_CEILING` for the number and its measurement.

         ASSERTED WHERE THE NAVIGATION IS ALREADY PAID FOR. A sweep of its own would
         be seven more loads of the app's most expensive route to measure something
         this loop already has the page in front of it for. */
      await settleLayout(page);
      const screens = await page.evaluate(() => document.body.scrollHeight / window.innerHeight);
      expect(screens, `${v.label} is ${screens.toFixed(1)} screens long`)
        .toBeLessThan(ceilingFor(testInfo.project.name));

      bands.push(await bandTops());
    }

    /* CRYPTO IS AN EXCEPTION, AND ONLY TO THE BAND BELOW THE HERO. It leads
       with its own figure — the coins at live prices — instead of the portfolio
       total and its concentration pair, which describe the funds and cost a
       screen of scroll above the one figure the reading exists for. So its blurb
       sits higher than the others'. Its HERO does not move: same slot, same top,
       still the only one and still the page's `h1`, all asserted in the loop
       above. `Crypto.tsx` § THE READING'S OWN PAGE has the argument. */
    /* TODAY IS THE SECOND, for the same reason: its figure is the live total,
       and the portfolio's last-close total above it was two values for one
       holding. `Today.tsx` § ITS OWN HERO. */
    /* INCOME AND REALISED LEAD WITH THEIR OWN FIGURE TOO (khipu-private#410), and carry no
       concentration tiles, so the band under their hero differs for the same
       reason. */
    const own = ["crypto", "today", "income", "realised"].map((k) => VIEWS.findIndex((v) => v.key === k));
    const shared = bands.filter((_, i) => !own.includes(i));
    /* TWO FAMILIES SHARE A BAND: the readings about what is held carry the
       concentration tiles, Returns and By month do not. Each family must agree
       with itself, and every hero must sit at the same top. */
    const keyed = (keys: string[]) => keys.map((k) => bands[VIEWS.findIndex((v) => v.key === k)]!);
    for (const family of [["allocation", "positions"], ["returns", "months"]]) {
      expect(new Set(keyed(family)).size,
        `everything above the view body must be identical on ${family.join(" and ")}; tops were ${keyed(family).join(" ")}`)
        .toBe(1);
    }
    for (const i of own) {
      expect(bands[i]!.split("/")[0], `${VIEWS[i]!.label}'s own hero must sit where every other reading's does`)
        .toBe(shared[0]!.split("/")[0]);
    }
    expect(new Set(bands.map((b) => b.split("/")[0])).size, "a hero moved between tabs").toBe(1);

    // Still on the last tab. A reload must land back here, not on Allocation.
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByText(VIEWS.at(-1)!.marker).first()).toBeVisible();
    await expect(page.getByText(VIEWS[0]!.marker)).toHaveCount(0);

    // The back button steps between tabs, because each is a route.
    await page.goBack();
    await expect(page).toHaveURL(/\/portfolio\/crypto$/);

    /* A LEGACY ?view= LINK LANDS ON ITS ROUTE (ADR-0030); an unknown one is no
       redirect and the bare route's first tab, rather than a page with no body. */
    await page.goto("/portfolio?view=crypto");
    await expect(page).toHaveURL(/\/portfolio\/crypto$/);
    await page.goto("/portfolio?view=dividends-by-payer");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByText(VIEWS[0]!.marker).first()).toBeVisible();
  });

  test("Portfolio's strip fits on one line without scrolling, with four tabs and More, and the rail has no Portfolio submenu @responsive", async ({ page }) => {
    /* FOUR TABS AND A MENU REPLACED EIGHT SCROLLING TABS (ADR-0038): the strip fits
       a 412px phone, so it neither wraps nor needs `overflow-x` to reach a reading.
       `evaluateAll` does not wait, hence the visibility check first. */
    await page.goto("/portfolio");
    await page.waitForLoadState("domcontentloaded");
    const strip = page.getByRole("navigation", { name: "Portfolio readings" });
    await expect(strip).toBeVisible();
    const more = strip.getByRole("button", { name: "More" });
    await expect(more).toBeVisible();
    const tops = await strip.locator("a, button").evaluateAll(
      (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(tops.length, "four tabs and the trigger").toBe(5);
    expect(new Set(tops).size, "the tabs wrapped onto a second line").toBe(1);
    const spill = await strip.evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(spill, "the strip still needs to scroll sideways to show every tab").toBeLessThanOrEqual(1);
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(wide, "the strip made the document scroll sideways").toBe(false);

    /* THE MENU IS KEYBOARD-REACHABLE: Enter opens it, the arrow keys move through
       the four, Escape closes it and focus returns to the trigger. */
    await more.focus();
    await page.keyboard.press("Enter");
    const items = page.getByRole("menuitem");
    await expect(items).toHaveText(["Today", "By month", "Crypto", "Realised"]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(items).toHaveCount(0);
    await expect(more).toBeFocused();

    await expect(rail(page).getByRole("button", { name: /Portfolio's readings/ })).toHaveCount(0);
  });

  test("Today offers Day, Week, Month and Year and draws each without NaN", async ({ page }) => {
    /* STRUCTURE, NEVER FIGURES: the prices are live and the database is the
       owner's. What is asserted is that the control reads the four words in
       order, that every option gets an answer for ITS range (`data-range`
       echoes the answer, so a stale line under a new label cannot pass), and
       that nothing unprintable reached the page. */
    test.setTimeout(45_000);
    await page.goto("/portfolio/today");
    await page.waitForLoadState("domcontentloaded");
    const group = page.locator('[data-slot="view-switch"][aria-label="Chart range"]');
    await group.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    test.skip(!(await group.isVisible().catch(() => false)),
      "no securities in this database — Today has no chart to range over");

    const buttons = group.getByRole("button");
    const words = (await buttons.allTextContents()).map((t) => t.trim());
    expect(words).toEqual(["Day", "Week", "Month", "Year"]);
    await expect(buttons.first()).toHaveAttribute("aria-pressed", "true");

    const status = page.locator("[data-testid=today-status]");
    for (const [i, key] of (["day", "week", "month", "year"] as const).entries()) {
      const word = words[i]!;
      await buttons.nth(i).click();
      await expect(status).toHaveAttribute("data-range", key);
      /* TEN SECONDS, NOT THE DEFAULT FOUR. On a cold server the first answer
         waits on one quote-currency lookup per holding, four at a time, and
         read 'loading' past four seconds on a real database. */
      await expect(status).not.toHaveAttribute("data-status", "loading", { timeout: 10_000 });
      const state = await status.getAttribute("data-status");
      test.skip(state === "empty", `no security has a price for ${key} — nothing to draw`);
      expect(state, `the ${key} answer`).not.toBe("error");
      const text = await page.locator("main").innerText();
      expect(text, `${key}: unprintable value on screen`).not.toMatch(/NaN|undefined|Infinity/);
      /* React prints an undefined child as nothing, so a missing wording reads
         "Week · since " and the check above cannot see it. */
      expect(text, `${key}: the change label names what it is measured from`)
        .toMatch(new RegExp(`${word} · since \\S`));
    }
  });

  test("Today's Week claims neither an open nor a closed market", async ({ page }) => {
    /* A Week answer's session is the range's FIRST, days old. Reading it against
       now said "Markets closed" about a session nobody asked about; the pill
       shows the latest trade instead and `data-status` is `settled`. */
    test.setTimeout(30_000);
    await page.goto("/portfolio/today");
    await page.waitForLoadState("domcontentloaded");
    const group = page.locator('[data-slot="view-switch"][aria-label="Chart range"]');
    await group.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    test.skip(!(await group.isVisible().catch(() => false)),
      "no securities in this database — Today has no range to select");
    await group.getByRole("button", { name: "Week" }).click();
    const status = page.locator("[data-testid=today-status]");
    await expect(status).toHaveAttribute("data-range", "week");
    await expect(status).not.toHaveAttribute("data-status", "loading", { timeout: 10_000 });
    const state = await status.getAttribute("data-status");
    test.skip(state === "empty", "no security has a price for the week — no status to read");
    expect(state, "the week answer").not.toBe("error");
    expect(state).not.toBe("open");
    expect(state).not.toBe("closed");
    expect(await status.innerText()).not.toMatch(/Market open|Markets closed/);
  });

  test("Crypto offers Day, Week, Month and Year on the shared control and answers each without NaN", async ({ page }) => {
    /* STRUCTURE, NEVER FIGURES: the prices are live and the database is the
       owner's. `data-range` on the chart's root echoes the range it drew, so a
       stale line under a new label cannot pass, and `data-settled` lands in the
       same render, so this waits on markup rather than on time. */
    test.setTimeout(45_000);
    await page.goto("/portfolio/crypto");
    await page.waitForLoadState("domcontentloaded");
    const group = page.locator('[data-slot="view-switch"][aria-label="Chart range"]');
    await group.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    test.skip(!(await group.isVisible().catch(() => false)),
      "no crypto pairs in this database — Crypto has no chart to range over");

    const buttons = group.getByRole("button");
    expect((await buttons.allTextContents()).map((t) => t.trim())).toEqual(["Day", "Week", "Month", "Year"]);
    await expect(buttons.first()).toHaveAttribute("aria-pressed", "true");

    for (const [i, key] of (["day", "week", "month", "year"] as const).entries()) {
      await buttons.nth(i).click();
      const chart = page.locator(`[data-range="${key}"][data-settled]`);
      await expect(chart).toBeVisible({ timeout: 10_000 });
      /* `data-settled` lands with `data-range`, before a range's bars arrive, so
         the line is waited for on its own. Only when none draws is a stated
         reason accepted. */
      const drawn = await chart.locator(".recharts-surface").waitFor({ state: "visible", timeout: 10_000 })
        .then(() => true, () => false);
      if (!drawn) {
        await expect(chart.getByText(/No line yet|waiting for/i).first(), `${key}: neither a line nor a reason`)
          .toBeVisible();
      }
      const text = await page.locator("main").innerText();
      expect(text, `${key}: unprintable value on screen`).not.toMatch(/NaN|undefined|Infinity/);
      /* React prints an undefined tick as nothing, so the scan above cannot see
         a missing axis wording. A drawn line must label its time axis. */
      if (await chart.locator(".recharts-surface").count() > 0) {
        const tick = chart.locator(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value");
        await expect(tick.first(), `${key}: the time axis has ticks`).toBeVisible();
        const ticks = (await tick.allTextContents()).map((t) => t.trim());
        expect(ticks.filter((t) => t === ""), `${key}: blank axis ticks`).toEqual([]);
      }
    }
  });

  test("Returns offers Day, Week, Month, Year and All and answers each without NaN", async ({ page }) => {
    /* STRUCTURE, NEVER FIGURES: the history is the owner's. React prints an
       undefined label as nothing, so the NaN scan alone cannot see a missing
       legend name; a drawn chart must therefore NAME both of its lines, and a
       short window with too little history must say so instead. */
    test.setTimeout(45_000);
    await page.goto("/portfolio/returns");
    await page.waitForLoadState("domcontentloaded");
    const group = page.locator('[data-slot="view-switch"][aria-label="Chart range"]');
    await group.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
    test.skip(!(await group.isVisible().catch(() => false)),
      "no trade history in this database — Returns has no chart to range over");

    const buttons = group.getByRole("button");
    expect((await buttons.allTextContents()).map((t) => t.trim()))
      .toEqual(["Day", "Week", "Month", "Year", "All"]);
    await expect(buttons.last()).toHaveAttribute("aria-pressed", "true");

    const reason = page.getByText(/Not enough days of history/);
    for (const [i, name] of ["Day", "Week", "Month", "Year", "All"].entries()) {
      await buttons.nth(i).click();
      await expect(buttons.nth(i), `${name}: pressed`).toHaveAttribute("aria-pressed", "true");
      const chart = page.locator("main .recharts-surface");
      await expect(chart.or(reason).first(), `${name}: neither a chart nor a reason`).toBeVisible();
      if (await reason.count() === 0) {
        await expect(page.getByText("Portfolio value").first(), `${name}: value legend`).toBeVisible();
        await expect(page.getByText("Portfolio (time-weighted)").first(), `${name}: growth legend`).toBeVisible();
      }
      const text = await page.locator("main").innerText();
      expect(text, `${name}: unprintable value on screen`).not.toMatch(/NaN|undefined|Infinity/);
      expect(text, "the headline figures stay since inception").toMatch(/since inception/);
    }
  });

  test("a coin's lots say when each was bought and how long it has been held @responsive", async ({ page }) => {
    /* -----------------------------------------------------------------------
       A DATE AND AN ELAPSED TIME, AND NOTHING ELSE. A holding period is the
       point after which disposal is treated differently; saying when that point
       is or was is a fact, and saying what it would be worth is not. So this
       asserts the facts are present AND that no rate follows them — the failure
       worth guarding is not an absent date, it is a helpful percentage appearing
       beside one.

       SKIPS OUT LOUD rather than folding the check into an `if (count)`, which is
       the shape that reports a pass when the table it checks was never rendered.
       A visible skip says "not checked here"; a conditional inside a passing test
       says "checked", and only one of those is true.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/crypto");
    await page.waitForLoadState("domcontentloaded");

    const empty = page.getByText(/No coins held|No open coin position|No crypto imported yet/);
    test.skip(await empty.count() > 0 || await nothingRecorded(page),
      "no coins in this database — no lots to report on");

    // The order a sale consumes lots in, named where it is used. The previous
    // ticket built the ledger and left this unsaid because nothing showed a lot.
    await expect(page.getByText(/first-in, first-out/)).toBeVisible();

    const row = page.locator('[data-testid^="coin-lots-"]').first();
    await expect(row).toBeVisible();
    await row.getByRole("button").first().click();

    /* An acquisition date, and an elapsed time in words. Matched loosely on
       purpose — the shape is the claim, and pinning the exact figure would fail
       tomorrow for a reason that is not a bug.

       ONE LINE PER LOT, AND A COIN MAY HAVE SEVERAL. The first version asserted
       exactly one, which held on CI's empty store and broke on the owner's
       second purchase of the same coin (khipu-private#226). Every line has to be visible. */
    const held = row.getByText(/held \d+ (day|days|month|months|year|years)|held \d+y/);
    await expect(held.first()).toBeVisible();
    for (const line of await held.all()) await expect(line).toBeVisible();

    /* Either it has passed or it says when it will, and never neither. A lot in
       a jurisdiction this app has no rule for shows neither, which is correct —
       so the assertion is conditional on the rule being on screen at all. */
    const rule = page.getByText(/§23 EStG|IRC §1222/);
    if (await rule.count()) {
      await expect(row.getByText(/past .+|passes /).first()).toBeVisible();
    }

    /* ONE ROW PER SECURITY. A Holding is per ACCOUNT, so the same coin held at
       two custody accounts is two Positions — while a lot belongs to the
       instrument. Mapping positions straight through rendered the coin twice,
       both rows sharing a React key and toggling together. */
    const ids = await page.locator('[data-testid^="coin-lots-"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(new Set(ids).size, `duplicate lot rows: ${ids.join(", ")}`).toBe(ids.length);

    /* NO TAX FIGURE ANYWHERE IN THE LOTS REGION, which is stricter than prose.
       The first version matched only phrases like "tax due" and would have
       passed with a bare "28%" beside a passed period — which is exactly the
       shape that reads as "what you would keep". No percentage belongs on a lot
       line at all: the gain percentages live in the table above. */
    const lotText = await row.innerText();
    expect(lotText, "a percentage on a lot line reads as a tax rate").not.toMatch(/%/);
    const body = (await page.getByRole("main").innerText()).toLowerCase();
    expect(body).not.toMatch(/tax (due|owed|payable|saving)|would owe|net of tax/);
  });

  test("a sale says what it made, and the record's own count is what is printed @responsive", async ({ page }) => {
    /* -----------------------------------------------------------------------
       THE FIGURE THE APP HAS ALWAYS KNOWN AND NEVER SAID. `buildLots` has
       produced a disposal per sale since per-lot cost basis arrived, and
       `.disposals` reached no screen at all. What belongs in a browser is what a
       reader would see and could be wrong about: that a sale's gain is a
       subtraction of two figures both on the row, that no tax figure is dressed
       around it, and that the quantity is not under a heading saying "Shares".

       SKIPS OUT LOUD ON A DATABASE WITH NO SALES. This suite runs read-only
       against whatever is local, so an empty record is an ordinary case — and an
       `if` inside a passing test reports "checked" when nothing was, which is the
       mistake this repo has corrected twice.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/realised");
    await page.waitForLoadState("domcontentloaded");

    const empty = page.getByText(/Nothing sold yet|No trade history imported/);
    test.skip(await empty.count() > 0 || await nothingRecorded(page), "nothing has been sold in this database — no disposals to report");

    /* The card holding the table, so the tax assertion below cannot be satisfied
       or broken by the AI assist's own disclaimer, which says the word.
       AND THE SALES TABLE BY NAME, because the per-year breakdown is a second
       table in the same card — "the table here" stopped being a thing that
       identifies anything the moment it arrived. */
    const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole("table") }).first();
    const table = card.getByTestId("realised-sales").getByRole("table");

    // A sale, what it fetched, what it cost, and the difference. All four, or the
    // gain is a figure the reader has to take on trust.
    for (const name of ["Sold", "Instrument", "Proceeds", "Cost basis", "Realised"]) {
      await expect(table.getByRole("columnheader", { name, exact: true })).toBeVisible();
    }
    /* NOT "SHARES" — the reading failure the Crypto view exists for, arriving on
       a table that mixes funds with coins. */
    await expect(table.getByRole("columnheader", { name: /shares/i })).toHaveCount(0);

    // The order a sale consumes lots in, stated where it changes a figure.
    await expect(card.getByText(/first-in, first-out/)).toBeVisible();

    /* WHAT THIS FIGURE IS NOT, on the screen that prints it. Both mistakes are
       available to anyone reading it beside the hero's unrealised gain. */
    const prose = (await card.innerText()).toLowerCase();
    expect(prose, "the two tenses must be kept apart in words").toContain("not added to the unrealised");
    expect(prose, "a run of realised gains is not a return").toMatch(/not a return/);

    /* NO TAX FIGURE AND NO TAX YEAR. Proceeds less cost is a fact; what is owed
       on it is not, and the packs compute no liability.
       THIS BANNED THE WORD OUTRIGHT AND THAT WAS WRONG, which the per-year work
       exposed: a column of years beside gains looks like a tax statement, so the
       view now says "calendar years, not tax years" — a refusal of the framing,
       which a word ban forbids as loudly as it forbids the framing itself. The
       claim is what must be absent, which is the shape the coin-lots test above
       already uses, and the refusal must be PRESENT rather than merely allowed. */
    expect(prose, "a realised gain is not a tax position")
      .not.toMatch(/tax (due|owed|payable|saving|year \d)|would owe|net of tax|taxable/);
    expect(prose, "a year column beside gains has to refuse the tax reading out loud")
      .toContain("calendar years, not tax years");

    /* A SALE OF A EUROCENT IS NOT A SALE OF NOTHING, and this fails on the real
       history without the precision. A broker liquidating fractional shares
       sells 0.008 of a share for about a euro, so at the app's default whole
       euros a whole page of this table read `+€0` and `−€0` — the view whose one
       question is what a sale made, answering "nothing". `+€0.00` is allowed
       through deliberately: that is zero to the cent, which is as much as money
       carries, and the failure being guarded is the ROUNDING, not the zero. */
    const realised = await table.locator('tbody td[data-col="gain"]').allInnerTexts();
    expect(realised.length, "a realised table with no rows").toBeGreaterThan(0);
    for (const g of realised) {
      expect(g.trim(), "a sale's gain rounded away to whole euros").not.toMatch(/^[+−]€[\d,]+$/);
    }

    /* --- and now the claim that the count is the record's own. --- */
    const pager = card.getByText(/^\d+ \/ \d+$/).first();
    const pages = Number((await pager.count()) ? (await pager.innerText()).split("/")[1]!.trim() : 1);
    test.skip(pages < 2, `only one page of sales in this database (${pages}) — server paging not exercised`);

    /* THE NET AND THE COUNT DESCRIBE THE RECORD, SO THEY DO NOT MOVE WHEN THE
       PAGE DOES. This is the assertion the whole server-paging decision rests
       on: derive everything, slice one page, and report the server's own totals
       beside it. A net summed over the fifty rows in the browser — the shape
       `ui/data-table` refuses a footer for — changes here and fails. */
    const netOf = () => card.getByTestId("realised-net").innerText();
    const rowsOf = () => table.locator('tbody td[data-col="date"]').allInnerTexts();
    const netBefore = await netOf();
    const firstPage = await rowsOf();

    await card.getByRole("button", { name: "Next page" }).click();
    /* `waitForURL`, NOT `toHaveURL`, and this file argues for it twice already:
       Realised pages on the SERVER, so this is a real navigation, and `toHaveURL`
       polls on the four-second expect budget while one navigation under parallel
       load measures longer than that. It flaked as soon as the suite grew — six new
       tests is six more workers contending for a single-threaded server, which does
       not make a latent flake likelier so much as it makes it visible. */
    await page.waitForURL(/page=1/);
    /* WAITED FOR BY THE PAGER, NOT BY A LOAD EVENT. This is a soft navigation —
       `domcontentloaded` has already fired and returns immediately — so reading
       the rows straight after the click would read the page that is still on
       screen and compare it against itself. */
    await expect(card.getByText(/^2 \/ \d+$/)).toBeVisible();

    const secondPage = await rowsOf();
    expect(secondPage.join("|"), "the second page shows the same sales as the first")
      .not.toBe(firstPage.join("|"));
    expect(await netOf(), "the net moved when the page did, so it is a page total")
      .toBe(netBefore);

    /* A PAGE IS A LINK. It goes through the server — unlike the view, which is a
       reading of data the client already holds — so a reload has to land back on
       the page that was asked for rather than on the first one. */
    await page.reload();
    await expect(card.getByText(/^2 \/ \d+$/)).toBeVisible();
    expect((await rowsOf()).join("|")).toBe(secondPage.join("|"));

    /* A hand-edited page lands somewhere real. Clamped on the server, because a
       convincing empty table is worse than a corrected one. */
    await page.goto("/portfolio/realised?page=9999");
    await page.waitForLoadState("domcontentloaded");
    expect((await rowsOf()).length, "a page past the end rendered nothing").toBeGreaterThan(0);
  });

  test("a year of selling can be read on its own, and the years still sum to the whole @responsive", async ({ page }) => {
    /* -----------------------------------------------------------------------
       WAS A YEAR GOOD AT DISPOSING, or only good in aggregate — the question one
       net cannot answer. What belongs in a browser is the pair of claims a unit
       test cannot make: that picking a year narrows the FIGURES while leaving the
       years themselves on offer, and that the narrowing happens before the page
       is cut rather than after.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/realised");
    await page.waitForLoadState("domcontentloaded");

    const empty = page.getByText(/Nothing sold yet|No trade history imported/);
    test.skip(await empty.count() > 0 || await nothingRecorded(page), "nothing has been sold in this database — no years to break down");

    const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole("table") }).first();
    const years = card.getByTestId("realised-years");
    /* A RETRYING ASSERTION, NOT `count()`. The first version read the count
       straight after `domcontentloaded` and got zero: this view is a client
       component, so the rows exist a tick later, and `count()` — unlike
       `toHaveCount` — does not wait. It failed against a page that was correct,
       which is the worst kind of red. */
    await expect(years.locator("tbody tr"), "a breakdown with no years").not.toHaveCount(0);
    const yearsBefore = await years.locator("tbody tr").count();

    /* THE BREAKDOWN AGREES WITH THE FIGURE ABOVE IT. Read from the DOM rather
       than recomputed: the per-year nets are formatted money, so this parses them
       back and compares the sum against the headline the page prints. A breakdown
       built from the visible page instead of the record fails here, because the
       nets would cover fifty sales and the headline covers every one. */
    const euros = (s: string) => Number(s.replace(/[^\d.,−-]/g, "").replace(/,/g, "").replace("−", "-"));
    const netCells = await years.locator("tbody tr td:last-child").allInnerTexts();
    const summed = netCells.reduce((s, t) => s + euros(t), 0);
    const headline = euros(await card.getByTestId("realised-net").innerText());
    // Rounding: each cell is whole euros, so the sum can drift by one per year.
    expect(Math.abs(summed - headline), `years sum to ${summed}, headline says ${headline}`)
      .toBeLessThanOrEqual(netCells.length);

    /* --- and now picking one. ---
       The year comes from the breakdown and the tab is found by it. A tab's
       accessible name is its label AND its count — "2026 50" — so matching a bare
       four digits finds nothing, which is how this assertion first passed by
       skipping over a control it never clicked. */
    const year = (await years.locator("tbody tr td:first-child").first().innerText()).trim();
    expect(year, "a year label that is not a year").toMatch(/^\d{4}$/);
    /* A PREFIX MATCH, AND NO WORD BOUNDARY. A tab's accessible name is its label
       followed by its count with no whitespace between them — JSX strips it — so
       the name reads "202650" and `\b` cannot match between two digits. Only one
       tab can start with a given four-digit year, so the prefix is enough. */
    await card.getByRole("button", { name: new RegExp(`^${year}`) }).click();
    await expect(page).toHaveURL(new RegExp(`year=${year}`));
    await expect(card.getByText(new RegExp(`sales in ${year}|sale in ${year}`))).toBeVisible();

    /* THE CONTROL SURVIVES ITS OWN USE. The years are the way back, so a filter
       that collapsed the breakdown to the chosen year — or replaced the whole view
       with an empty state — would leave a reader stranded on 2019.
       COMPARED AGAINST THE COUNT BEFORE THE CLICK, because "more than zero" is
       true of a breakdown that collapsed to the single year just chosen — the
       assertion named the defect and could not detect it. */
    await expect(years.locator("tbody tr"), "picking a year changed the years on offer")
      .toHaveCount(yearsBefore);
    await expect(card.getByRole("button", { name: "All years" })).toBeVisible();

    // Every row on screen is from the year that was asked for: the filter ran
    // before the page was cut, not over the fifty rows the page happened to hold.
    const dates = await card.getByTestId("realised-sales")
      .locator('tbody td[data-col="date"]').allInnerTexts();
    for (const d of dates) {
      expect(d, `a sale from another year survived the ${year} filter`).toContain(year);
    }

    // And back to the record, by the tab that is a reading rather than a reset.
    await card.getByRole("button", { name: "All years" }).click();
    await expect(page).not.toHaveURL(/year=/);
  });

  test("a sale opens onto the lots it consumed, and an unexplained one is named @responsive", async ({ page }) => {
    /* -----------------------------------------------------------------------
       FIRST-IN-FIRST-OUT STOPS BEING AN ASSERTION. The order is named above the
       table, and a name is a claim — this is the disclosure that lets a reader
       check it: the lots behind one sale, each with its date, quantity and unit
       cost, adding up to the cost basis on the row.

       AND A SALE THE LOTS CANNOT EXPLAIN IS NAMED, not merely counted. The count
       says a figure is incomplete; the row says which instrument, when, and how
       much went unmatched, which is the difference between knowing something is
       wrong and being able to fix it.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio/realised");
    await page.waitForLoadState("domcontentloaded");

    const empty = page.getByText(/Nothing sold yet|No trade history imported/);
    test.skip(await empty.count() > 0 || await nothingRecorded(page), "nothing has been sold in this database — no lots to disclose");

    const card = page.locator('[data-slot="card"]').filter({ has: page.getByRole("table") }).first();
    const sales = card.getByTestId("realised-sales");
    await expect(sales.locator("tbody tr")).not.toHaveCount(0);

    /* The disclosure is a real button with a name that says what it opens — a
       chevron whose accessible name is "Expand" tells a screen reader nothing. */
    const opener = sales.getByRole("button", { name: /Show the lots consumed by/ }).first();
    await expect(opener).toBeVisible();
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "true");

    /* WHAT THE ROW OPENS ONTO: the count of lots, the order by name, and at least
       one purchase line with a date and a unit cost. Asserted as the shape rather
       than as figures — the figures are pinned in `realised.test.ts`, where the
       input is knowable, and an assertion here that named an amount would fail
       tomorrow for a reason that is not a bug. */
    const detail = sales.locator("tr", { has: page.getByText(/lots? consumed/) }).last();
    await expect(detail.getByText(/first-in, first-out/)).toBeVisible();
    await expect(detail.getByText(/bought /).first()).toBeVisible();
    await expect(detail.getByText(/^at €/).first()).toBeVisible();

    // Closing it again, because a disclosure that only opens is a one-way door.
    await opener.click();
    await expect(opener).toHaveAttribute("aria-expanded", "false");

    /* --- and the sales that could not be explained. --- */
    const refusals = card.getByTestId("realised-refusals");
    /* SKIPS OUT LOUD. A clean import has none of these, which is the good case and
       not a reason to report the claim as checked. */
    test.skip(await refusals.count() === 0, "every sale in this database is accounted for — nothing refused");

    await expect(refusals.getByText(/the lots could not account for/)).toBeVisible();
    const first = refusals.locator("div").filter({ hasText: /unmatched/ }).first();
    await expect(first).toBeVisible();
    // The unmatched quantity is the figure that makes it actionable, and the
    // reason travels from `buildLots` to the screen without being re-worded.
    await expect(first.getByText(/unmatched/)).toBeVisible();
    await expect(first.getByText(/more than|no rate for/)).toBeVisible();

    /* A YEAR CARRYING ONE SAYS SO BESIDE ITS OWN FIGURE, which is where a reader
       meets the year's net rather than the portfolio's.
       THE BREAKDOWN HAS TO ACCOUNT FOR EVERY REFUSAL THE HEADER COUNTS, which is
       the claim this used to make by accident: it passed only because this database
       happens to carry its refusals in years that also have matched sales. A year
       whose ONLY trade was refused had no row at all, so the header could count six
       while every row read clean. `realised.test.ts` pins the arithmetic; what
       belongs here is that the badge is on screen. */
    const yearCell = card.getByTestId("realised-years")
      .locator("td", { has: page.getByText(/unmatched/) }).first();
    await expect(yearCell).toBeVisible();
    /* AND THE YEAR IS STILL A YEAR IN THE TEXT, not run into the count beside it.
       JSX strips the whitespace between two expressions, so this cell read
       "202530 unmatched" — spaced by CSS for anyone looking and a single
       seven-digit number to anything reading. `/\d+ unmatched/` matched it
       happily, which is why the assertion is on the SHAPE of the whole cell. */
    expect((await yearCell.innerText()).trim())
      .toMatch(/^\d{4}\s+\d+ unmatched$/);
  });

  test("the allocation bar names its own provenance, one reading at a time", async ({ page }) => {
    /* -----------------------------------------------------------------------
       A GAP IN THE DATA IS NOT A GAP IN THE PORTFOLIO, and this card is the
       app's clearest case of the difference. Two of its three readings are
       GUESSES: not one holding carries a geography of its own and most carry no
       asset class, so both are inferred from instrument names — and a fund's
       name is a marketing decision rather than a statement of exposure. The
       third, broker, is the account the position actually arrived on.

       Three readings of one total inside one card is a shape that invites a
       single vague caveat covering all of them, which would be too weak for the
       guessed ones and false for the honest one. So each names its own, and
       what is asserted here is that the wording CHANGES with the tab — a static
       description would satisfy any check that only ever looked at one.

       THE PREDECESSOR OF THIS TEST SKIPPED ITSELF INTO GREEN. It guarded on a
       "By geography" card; that card was replaced by this one, and the guard
       turned into a silent skip rather than a failure. The only trace was the
       suite's skip count going from three to four. Hence the count assertion
       below before anything else is read.
    ----------------------------------------------------------------------- */
    await page.goto("/portfolio");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Where the money is|No holdings yet/);

    const card = page.locator('[data-slot="card"]').filter({ hasText: "Where the money is" });
    test.skip(!(await card.first().isVisible()), "no holdings imported — nothing to allocate");
    await expect(card).toHaveCount(1);

    const switcher = card.getByRole("group", { name: "Allocation view" });
    const notes: string[] = [];
    const legends: string[] = [];
    for (const [tab, must] of [
      ["Class", /Inferred from instrument names/],
      ["Region", /Inferred from instrument names/],
      ["Broker", /Recorded, not inferred/],
    ] as const) {
      await switcher.getByRole("button", { name: tab }).click();
      await expect(card, `the ${tab} reading does not say where its figures came from`)
        .toContainText(must);
      const text = await card.innerText();
      notes.push(text.split("\n").find((l) => /Inferred|Recorded/.test(l)) ?? "");
      // Figures, not a titled card with an empty body.
      await expect(card).toContainText(/[€$]/);

      /* WHAT IS IN THE CHART, not just that something is. Wiring a tab to the
         wrong array renders a plausible ring under a correct caveat, and an
         earlier version of this test passed with Broker showing the geography
         breakdown. The legend is the only place the difference is visible. */
      const parts = await card.locator('[data-slot="donut-legend"] button')
        .allInnerTexts();
      expect(parts.length, `the ${tab} reading has no parts`).toBeGreaterThan(0);
      legends.push(parts.map((t) => t.split("\n")[0]!.trim()).sort().join("|"));
    }

    /* The guessed readings and the recorded one must not be described the same
       way. One caveat shared across all three is the failure this guards. */
    expect(new Set(notes).size,
      `all three readings share one caveat: ${JSON.stringify(notes)}`).toBeGreaterThan(1);

    /* THREE READINGS, THREE DIFFERENT SETS OF PARTS. Asset class, region and
       broker slice one total three ways and no two of them can name the same
       things — if any pair matches, a tab is reading another tab's array. */
    expect(new Set(legends).size,
      `two readings show the same breakdown: ${JSON.stringify(legends)}`).toBe(3);
  });
});

test.describe("settings", () => {
  test("tax fields follow the selected jurisdiction", async ({ page }) => {
    // Its own route since khipu-private#413. The section is "situation" since
    // identity moved out to Account.
    await page.goto("/settings/situation");
    // The fields live in the "About you" card, which ships shut since the
    // profile became three read-first cards (khipu-private#436).
    await page.getByRole("button", { name: /About you/ }).click();
    const residence = page.getByLabel("Tax residence");

    // Match the field LABEL, not any prose that happens to mention church tax —
    // the caveat list under the estimate contains the phrase too.
    const churchField = page.getByText("Church tax (optional)");

    await residence.selectOption("DE");
    await expect(churchField).toBeVisible();
    await expect(page.getByText("Tax class (Steuerklasse) (optional)")).toBeVisible();

    await residence.selectOption("BR");
    await expect(churchField).toBeHidden();
    await expect(page.getByText("Declaration regime")).toBeVisible();

    await residence.selectOption("XX");
    await expect(page.getByText(/will not reason about tax at all/)).toBeVisible();
  });

  test("thresholds are collapsed until asked for", async ({ page }) => {
    // Since khipu-private#436 the profile is three cards that ship shut. The Thresholds are
    // "When to flag", and their fields wait behind "Adjust" even with the card
    // open (khipu-private#437): the card lists only what was changed.
    await page.goto("/settings/situation");
    const field = page.getByText("Flag a single position above (% of portfolio)");
    await expect(field).toBeHidden();
    await page.getByRole("button", { name: /When to flag/ }).click();
    await expect(field).toBeHidden();
    await page.getByRole("button", { name: "Adjust" }).click();
    await expect(field).toBeVisible();
  });

  test("the Providers reading carries both a price feed and a model", async ({ page }) => {
    /* TWO READINGS BECAME ONE, because they were the same shape of thing twice — a
       provider credential and a choice of model. Both halves are asserted, since
       "one reading" is only an improvement if neither half was dropped in the
       merge. */
    await page.goto("/settings");
    /* TWO FIGURES AND TWO WORDS, WHICH USED TO BE TWO FIGURES AND ONE. The
       reading's hint beside the heading counts instruments MATCHED to a listing
       — "123/125 matched · $0.80", which is how two readings' figures fit in one
       line — and the card's badge counts the ones that also hold closes. Both
       said "priced" and could differ by a few.

       AND THE SECOND ONE IS THE LOAD-BEARING ASSERTION NOW. The card fetches
       its rows from `/internal/securities` when it mounts, so a match on the hint
       alone would pass with the table never arriving — which is the half of
       issue 188's acceptance criterion that says Providers must still LIST
       securities. The badge is rendered from the fetched rows. */
    await expect(page.getByText(/\d+\/\d+ matched/)).toBeVisible();
    await expect(page.getByText(/\d+\/\d+ priced/)).toBeVisible();
    await expect(page.getByText(/OpenRouter/).first()).toBeVisible();
  });

  test("AN EXPENSIVE FIGURE IS ASKED FOR BY THE PANEL THAT SHOWS IT, and by no other", async ({ page }) => {
    /* `/settings` COST WHAT `/portfolio` COSTS — 350 ms against 6 ms for
       `/account` — and `ruleDrift` was 202 ms of it: 150 rules walked over
       10,000 transactions, in JavaScript, on every visit to a configuration
       page whichever panel the reader had open. The screen was already right,
       because `SettingsShell` mounts one panel; the page function had simply
       awaited all five panels' data before the browser said which (issue 188).

       WHAT IS ASSERTED IS THE REQUEST AND NOT A DURATION. A timing assertion
       against a shared laptop is a flake, and the property that matters is
       categorical: a reader on Preferences must not pay for rule drift at all.
       `settings-cost.test.ts` guards the other half, on the source, because a
       rendered page cannot show what it declined to compute. */
    const asked: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/internal/rules/drift")) asked.push(r.url());
    });

    await page.goto("/settings/preferences");
    await expect(page.getByText("Display", { exact: true })).toBeVisible();
    expect(asked, "Preferences paid for the ruleset's drift over every transaction")
      .toHaveLength(0);

    await page.goto("/transactions/rules");
    await expect(page.getByText("Categorisation rules")).toBeVisible();
    /* AND IT IS STILL ASKED FOR, which is the half that makes the deferral a
       deferral rather than a deletion — the acceptance criterion is that no
       panel silently loses what it used to show. */
    await expect.poll(() => asked.length, {
      message: "the rules panel never asked for the drift it exists to report",
    }).toBeGreaterThan(0);
  });

  test("panels are tabs at their own routes, and only the active one is mounted @responsive", async ({ page }) => {
    /* THE LIST OF PANELS IS A TAB STRIP UNDER THE TITLE (ADR-0030, khipu-private#413), one route
       each, so it is on screen at every width and there is no rail submenu to click.
       What is under test is unchanged: the first panel is the one people come for,
       only it is mounted, and the choice is in the URL. */
    await page.goto("/settings");
    await page.waitForLoadState("domcontentloaded");
    const tabs = page.getByRole("navigation", { name: "Settings readings" });
    await expect(tabs).toBeVisible();

    /* PROVIDERS IS THE BARE ROUTE AND THE FIRST TAB: Connections, which was both,
       left for Sources (#116, ADR-0038), and a bookmark to `/settings` must land on a
       page. Three tabs are left, and Connections is none of them. */
    await expect(tabs.getByRole("link")).toHaveText(["Providers", "Your situation", "Preferences"]);
    await expect(tabs.getByRole("link", { name: "Providers", exact: true }))
      .toHaveAttribute("aria-current", "page");
    await expect(page.getByText("OpenRouter").first()).toBeVisible();

    await tabs.getByRole("link", { name: "Your situation" }).click();
    await expect(page).toHaveURL(/\/settings\/situation$/);
    await expect(page.getByText("OpenRouter")).toBeHidden();
    // And the strip follows the URL, which is what makes the mark trustworthy.
    await expect(tabs.getByRole("link", { name: "Your situation" }))
      .toHaveAttribute("aria-current", "page");
    await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
    // Back returns to the first panel at the bare route.
    await page.goBack();
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("Settings and Account have no submenu in the rail", async ({ page }) => {
    for (const nav of [SETTINGS_NAV, ACCOUNT_NAV]) {
      await page.goto(nav.path);
      await page.waitForLoadState("domcontentloaded");
      await expect(rail(page).getByRole("button", { name: new RegExp(`${nav.label}'s readings`) }))
        .toHaveCount(0);
      for (const item of nav.items.slice(1)) {
        await expect(rail(page).getByRole("link", { name: item.label, exact: true })).toHaveCount(0);
      }
    }
  });

  test("an old Settings #hash link lands on its route", async ({ page }) => {
    /* A fragment never reaches the server, so the tab strip redirects in the
       browser. READ FROM `SETTINGS_NAV`, so a panel added later is covered. */
    for (const item of SETTINGS_NAV.items) {
      await gotoBookmark(page, `/settings#${item.key}`);
      /* POLLED, NOT `waitForURL`: the first panel's old hash redirects to the page it
         is already on, so the document reloads at an unchanged path and there is no
         navigation to wait for once it has happened. */
      await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).hash, {
        message: `#${item.key} did not land on ${subHref(SETTINGS_NAV, item.key)}`,
        timeout: 10_000,
      }).toBe(subHref(SETTINGS_NAV, item.key));
    }
  });

  test("a deep link opens the right section", async ({ page }) => {
    /* IT USED TO DEEP-LINK `#activity`, which is now a reading on `/sources/import`. The
       claim is that the address resolves to one mounted reading, so any reading
       proves it; this one is the last in the strip, so it also proves the fallback
       is not what answered. */
    await page.goto("/settings/preferences");
    await expect(page.getByText("Display", { exact: true })).toBeVisible();
    await expect(page.getByText("OpenRouter")).toBeHidden();
  });

  test("Settings' and Account's tab strips scroll rather than wrap @responsive", async ({ page }) => {
    for (const nav of [SETTINGS_NAV, ACCOUNT_NAV]) {
      await page.goto(nav.path);
      await page.waitForLoadState("domcontentloaded");
      const strip = page.getByRole("navigation", { name: `${nav.label} readings` });
      await expect(strip).toBeVisible();
      const tops = await strip.getByRole("link").evaluateAll(
        (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(new Set(tops).size, `${nav.label}'s tabs wrapped onto a second line`).toBe(1);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(wide, `${nav.label}'s strip made the document scroll sideways`).toBe(false);
    }
  });

  test("IMPORT HISTORY IS ON THE ROUTE THAT PRODUCES IT, not in the configuration rail", async ({ page }) => {
    /* The record and the act were two destinations, several clicks apart, and since
       import warnings became durable this is the only place the app admits that
       something looked wrong. A reader who has just accepted a Statement now sees
       what happened without navigating. */
    await page.goto("/sources/import");
    await expect(page.getByText("Import history")).toBeVisible();
    await expect(rail(page).getByRole("link", { name: "Activity", exact: true }))
      .toHaveCount(0);
  });
});

test.describe("background work", () => {
  /* ---------------------------------------------------------------------
     THE POLLER MUST NOT MULTIPLY, and this test exists because it did.

     The job-status poller scheduled its next tick from inside a `setJobs`
     updater. React StrictMode deliberately invokes updater functions twice to
     surface impurity, and arming a timer is an impurity — so every tick armed
     two timers, each of which armed two more. 2ⁿ. One session reached 3,254
     requests, the dev server never stopped compiling, and every click queued
     behind the storm.

     It hid from every measurement taken while chasing it, because an
     exponential and a linear curve are indistinguishable over the twenty-five
     seconds those tests ran. This one runs long enough to tell them apart:
     linear gives about three polls, doubling gives seven or more by the same
     point.

     Tagged @slow because it is inherently time-based — a storm is a shape over
     time, not a state — and time is the only way to see it. CI runs it.
  --------------------------------------------------------------------- */
  test("polling stays bounded and does not multiply @slow", async ({ page }) => {
    test.setTimeout(90_000);
    let polls = 0;
    page.on("request", (r) => { if (r.url().includes("/internal/jobs")) polls++; });

    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(40_000);

    /* The idle interval is 15s, so about three polls in forty seconds. Six is
       generous for scheduling jitter and a wake event; doubling would already
       be past it, and any interval scheduled inside a render or an updater
       would be far past it. */
    expect(polls, `${polls} polls in 40s — the poller is multiplying`).toBeLessThanOrEqual(6);
    expect(polls, "no polls at all — the poller is dead").toBeGreaterThan(0);
  });

  test("no request is issued more than a handful of times on an idle page @slow", async ({ page }) => {
    /* The general form of the same failure, so a NEW storm in some other
       component is caught by the same guard rather than needing its own test.
       Nothing on an idle dashboard has any business repeating twenty times. */
    test.setTimeout(90_000);
    const counts = new Map<string, number>();
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.origin !== new URL(page.url() || "http://localhost").origin) return;
      const key = `${r.method()} ${url.pathname}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });

    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(40_000);

    const noisy = [...counts.entries()].filter(([, n]) => n > 10);
    expect(noisy, `repeated requests on an idle page: ${JSON.stringify(noisy)}`).toHaveLength(0);

    /* THE PRICE REFRESH IS ASKED FOR ONCE PER LOAD AND NEVER AGAIN, and it gets
       its own bound rather than sharing the ten above. It is the only thing in
       the app that can start a pull against somebody else's rate-limited API
       without a person pressing anything, so "a handful" is not the standard it
       should be held to. Attaching it to a timer, or to an effect that re-runs,
       is the obvious way to break it and would not trip any other assertion
       here — the server would answer "cooling-off" every time and the storm
       would be invisible in the UI. */
    expect(counts.get("POST /internal/prices/refresh") ?? 0, "the price refresh was not asked exactly once").toBe(1);

    /* ADR-0017: A BANK SYNC IS THE READER'S ACT. Nothing on a page load asks for
       one, so an idle page makes no request that mentions a source sync. */
    const sourceSyncs = [...counts.keys()].filter((k) => k.includes("/internal/sources"));
    expect(sourceSyncs, "a page load asked the server to sync a Source").toHaveLength(0);
  });
});

test.describe("transactions tabs", () => {
  /* READ-ONLY: no group is settled here, because the only data is the reader's
     own and a settle writes. The write is proven on the throwaway store in
     `src/services/__tests__/review.test.ts`. */
  test("All and Review are tabs, the badge equals the Review hero, and 0 is a number", async ({ page }) => {
    await page.goto("/transactions");
    await page.waitForLoadState("domcontentloaded");
    const tabs = page.getByRole("navigation", { name: "Transactions readings" });
    await expect(tabs.getByRole("link", { name: /^All/ })).toHaveAttribute("aria-current", "page");
    const badge = (await tabs.locator('[data-slot="tab-count"]').textContent())?.trim();
    expect(badge, "the Review badge is a number, never blank").toMatch(/^[\d,.]+$/);

    await tabs.getByRole("link", { name: /^Review/ }).click();
    await expect(page).toHaveURL(/\/transactions\/review$/);
    await expect(page.locator('[data-slot="hero-value"]')).toHaveText(badge!);
  });

  test("an old uncategorised link is still the ledger with that filter", async ({ page }) => {
    await page.goto("/transactions?view=uncategorised");
    await expect(page).toHaveURL(/\/transactions\?view=uncategorised$/);
  });
});

test.describe("equity", () => {
  /* -------------------------------------------------------------------------
     EQUITY IS NAMED ON NET WORTH AND IS NOT IN IT.

     BOTH HALVES ARE THE TEST. Counting it is ruled out permanently — a figure
     resting on a price nobody can verify, added to one made of bank balances,
     gives a single number whose halves cannot be told apart, and it is the half
     that grows fastest. Saying nothing was the other failure: the assets card
     listed cash, investments and property and stopped, so silence read as
     completeness.

     THE ARITHMETIC IS WHAT IS ASSERTED, not the wording. A future change that
     helpfully folds equity into the total would leave every sentence on the page
     intact and be caught here, because the parts would stop summing.
  ------------------------------------------------------------------------- */
  test("employer equity is named on Net worth, and is in none of its figures", async ({ page }) => {
    await page.goto("/equity");
    const heroText = await page.locator('[data-slot="page-hero"]').innerText();
    const scenario = heroText.match(/€([\d,]+)/)?.[1]?.replace(/,/g, "");
    test.skip(!scenario || Number(scenario) < 1000, "no priced equity — nothing to exclude");

    await page.goto("/networth");
    await expect(page.locator("h1")).toHaveCount(1);

    const main = page.locator("main");
    await expect(main, "Net worth does not mention equity at all").toContainText(/Employer equity/i);
    await expect(main, "and does not say it is excluded").toContainText(/not counted above/i);
    /* THE REASON, because "not counted" on its own reads as an oversight somebody
       will one day helpfully fix. */
    await expect(main).toContainText(/no market|conditional on staying/i);

    /* AND THE FIGURE IS NOT IN THE TOTAL. The hero's own note states the sum it
       is made of, so the check is that the parts still reconcile without equity
       — the wording can change and this cannot. */
    const hero = await page.locator('[data-slot="page-hero"]').innerText();
    const [assets, owed] = [...hero.matchAll(/€([\d,]+)/g)].slice(1, 3)
      .map((m) => Number(m[1]!.replace(/,/g, "")));
    const total = Number(hero.match(/€([\d,]+)/)![1]!.replace(/,/g, ""));
    if (assets !== undefined && owed !== undefined) {
      expect(Math.abs(total - (assets - owed)), "net worth is not assets less debt")
        .toBeLessThanOrEqual(1);
      expect(total, "the Scenario value reached the net worth total")
        .toBeLessThan(assets + Number(scenario));
    }
  });

  /* -------------------------------------------------------------------------
     SCOPING THE PAGE TO ONE COMPANY, AND GETTING BACK OUT.

     THE WAY OUT IS THE PART WORTH A TEST. A filter whose only escape is the back
     button is a door that locks behind you, and it is the half nobody exercises
     by hand because they always arrive from the unfiltered page.

     AND THE HERO HAS TO FOLLOW. The whole risk of a filter that lives in the URL
     is a page that narrows its table and leaves the big figure describing
     everything — a reader arriving on a shared link has no memory of clicking
     anything, so a hero that did not change would simply be wrong.
  ------------------------------------------------------------------------- */
  test("a company card scopes the page, and says so", async ({ page }) => {
    await page.goto("/equity");
    const cards = page.locator('[data-slot="employer-cards"] a');
    test.skip(await cards.count() < 2, "fewer than two employers — nothing to filter between");

    const rowsAll = await page.locator('[data-slot="card"] table tbody tr').count();

    // The first card after "All of it" is a company.
    const company = cards.nth(1);
    /* FROM THE ELEMENT THAT HOLDS THE NAME, not from the card's text. Splitting
       `innerText` picked up the figure and the note as well, which made the
       assertion below search for "Example GmbH€1,000,0002 grants". */
    const name = (await company.locator("[title]").first().getAttribute("title"))!.trim();
    await company.click();

    await expect(page).toHaveURL(/employer=\d+/);
    await expect(page.locator("main"), "the page does not say it narrowed")
      .toContainText(new RegExp(`Showing ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} only`));

    /* THE TABLE IS ONE COMPANY'S. Asserting the hero's exact text was the first
       version and it was flaky under a parallel run — another test recording a
       grant changes a figure, and byte equality on a headline is a claim about
       the whole database rather than about this filter. The row set is the
       claim that is actually being made. */
    const employers = await page.locator('[data-slot="card"] table tbody tr').evaluateAll(
      (rows) => [...new Set(rows.map((r) => r.querySelector("a")?.textContent?.trim() ?? ""))],
    );
    expect(employers.filter(Boolean)).toEqual([name]);

    // The way back out.
    await page.locator('[data-slot="employer-cards"] a').first().click();
    await expect(page).not.toHaveURL(/employer=/);
    await expect(page.locator("main")).not.toContainText(/Showing .* only/);
    await expect(page.locator('[data-slot="card"] table tbody tr')).toHaveCount(rowsAll);
  });

  /* -------------------------------------------------------------------------
     THE STEPPED FORM CAN BE FINISHED, WHICH IS THE ONLY THING THAT MATTERS
     ABOUT IT.

     A wizard that cannot reach its last step is worse than the long form it
     replaced: the long form was ugly and worked. Splitting a form into three
     introduces exactly one new way to fail — a "next" that never enables,
     because the step's own validation disagrees with what the step renders —
     and it fails silently, as a button the reader keeps pressing.

     IT ALSO PINS THE GATE. Step one cannot be left without an employer and step
     two cannot be left without the two fields a grant record cannot exist
     without. Asserting the button is DISABLED first is what stops this becoming
     a test that would pass with no validation at all.
  ------------------------------------------------------------------------- */
  test("recording a grant is three steps, and the last one can be reached", async ({ page }) => {
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");

    /* THE GUARD HAS TO COME BEFORE THE CLICK, and it did not. With nothing
       recorded there is no "Record grant" button at all — the section's default
       reading says so and points at Employers, because with no employer there is
       nothing to record a grant against — so the click waited out its five
       seconds and failed before the skip below could be reached. A skip placed
       after the thing it is meant to guard is not a skip. */
    const open = page.getByRole("button", { name: /Record grant/i }).first();
    const offered = await open.waitFor({ state: "visible", timeout: 5_000 })
      .then(() => true).catch(() => false);
    test.skip(!offered, "no employer on file — the form cannot be started");
    await open.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const hasEmployer = await dialog.locator("select").first().locator("option").count() > 0;
    test.skip(!hasEmployer, "no employer on file — the form cannot be started");

    await expect(dialog.getByText(/Step 1 of 3/)).toBeVisible();

    const next = () => dialog.getByRole("button", { name: /^Next:/ });
    await next().click();
    await expect(dialog.getByText(/Step 2 of 3/)).toBeVisible();

    // THE GATE: units and a date are required, and the control says so by being
    // dead rather than by refusing after a press.
    await expect(next(), "step two let itself be left empty").toBeDisabled();

    await dialog.getByRole("textbox").first().fill("100");
    await dialog.locator('input[type="date"]').first().fill("2025-01-01");
    await expect(next()).toBeEnabled();
    await next().click();

    await expect(dialog.getByText(/Step 3 of 3/)).toBeVisible();
    // AND THE LAST STEP OFFERS THE SUBMIT, not another "next" into nothing.
    await expect(dialog.getByRole("button", { name: "Record grant" })).toBeVisible();
    // Vesting is optional, and the step says so rather than looking required.
    await expect(dialog.getByText(/Optional/)).toBeVisible();

    await dialog.getByRole("button", { name: /Back/ }).click();
    await expect(dialog.getByText(/Step 2 of 3/), "back does not go back").toBeVisible();
  });

  test("a grant record opens, and its figure lands where every other one does", async ({ page }, testInfo) => {
    /* A DYNAMIC ROUTE CANNOT JOIN `PAGES`, which is static routes only — so it is
       walked to, exactly as the property detail is, and skipped when there is
       nothing to walk to. The contract applied to every list in this section and
       quietly exempted the page a reader actually reads a grant on. */
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");
    const first = page.locator('a[href^="/equity/"]:not([href$="/employers"])').first();
    const has = await first.waitFor({ state: "visible", timeout: 5_000 })
      .then(() => true).catch(() => false);
    test.skip(!has, "no grants recorded — nothing to open");

    await first.click();
    await page.waitForLoadState("domcontentloaded");
    await expect(page).toHaveURL(/\/equity\/\d+/);
    /* ONE `h1` AND THE ORDER OF THE PARTS ARE `grantdetail.test.tsx` NOW, which
       renders the record from a grant and a price rather than finding one to
       click. What is left here is the walk and the two measurements. */

    const hero = page.locator('[data-slot="page-hero"]');
    await hero.waitFor({ state: "visible", timeout: 10_000 });
    const m = await page.evaluate(() => ({
      top: Math.round(document.querySelector('[data-slot="page-hero"]')!
        .getBoundingClientRect().top + window.scrollY),
      screens: document.body.scrollHeight / window.innerHeight,
    }));
    expect(m.top, "the record pushes its figure down the screen").toBeLessThan(160);
    /* AND IT IS NOT ABSURDLY LONG. The record keeps gaining cards — a timeline,
       a curve, a what-if — and `PAGES` is static routes only, so nothing was
       measuring the one surface actually growing. */
    expect(m.screens, `the grant record is ${m.screens.toFixed(1)} screens long`)
      .toBeLessThan(ceilingFor(testInfo.project.name));

    /* AND THE IDENTITY IS ON IT. The hero says "Scenario value" once there is a
       figure, so whose grant this is has to be beside it or the page is a number
       with no subject. */
    await expect(page.locator("main")).toContainText(/units/);
  });

  test("Equity is a section in the rail, and its readings are tabs at their own routes", async ({ page }) => {
    /* ADR-0030. The section link is checked from ANOTHER route, because "in the
       rail on every route" is the claim. The readings are a tab strip under the
       title: a navigation landmark, the current tab marked, one route each, and
       NO submenu in the rail. READ FROM `EQUITY_NAV` so a tab added later is
       covered the day it is added. */
    await page.goto("/networth");
    await page.waitForLoadState("domcontentloaded");
    const link = rail(page).getByRole("link", { name: "Equity", exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/equity");

    for (const item of EQUITY_NAV.items) {
      const href = subHref(EQUITY_NAV, item.key);
      await page.goto(href);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator("h1")).toHaveCount(1);
      const tabs = page.getByRole("navigation", { name: "Equity readings" });
      await expect(tabs).toBeVisible();
      await expect(tabs.getByRole("link", { name: item.label, exact: true }))
        .toHaveAttribute("aria-current", "page");
      await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
      // The rail has no submenu for Equity, on its own route or off it.
      await expect(rail(page).getByRole("button", { name: /Equity's readings/ })).toHaveCount(0);
      await expect(rail(page).getByRole("link", { name: item.label, exact: true })).toHaveCount(0);
    }
  });

  test("the back button moves between Equity's tabs, and the bare route is the first", async ({ page }) => {
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");
    const tabs = page.getByRole("navigation", { name: "Equity readings" });
    await expect(tabs.getByRole("link", { name: "Grants", exact: true }))
      .toHaveAttribute("aria-current", "page");

    await tabs.getByRole("link", { name: "Employers", exact: true }).click();
    await expect(page).toHaveURL(/\/equity\/employers$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/equity$/);
    await expect(tabs.getByRole("link", { name: "Grants", exact: true }))
      .toHaveAttribute("aria-current", "page");
  });

  test("an old Equity ?view= or #hash link lands on the matching route", async ({ page }) => {
    /* `?view=` is redirected by the server; a `#hash` never reaches it, so the
       tab strip redirects that one in the browser. Both are permanent bookmarks
       from before ADR-0030. */
    await page.goto("/equity?view=employers");
    await expect(page).toHaveURL(/\/equity\/employers$/);

    await page.goto("/equity?view=grants");
    await expect(page).toHaveURL(/\/equity$/);

    await gotoBookmark(page, "/equity#employers");
    await page.waitForURL(/\/equity\/employers$/);
  });

  test("Equity's tab strip scrolls rather than wraps @responsive", async ({ page }) => {
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");
    const strip = page.getByRole("navigation", { name: "Equity readings" });
    // `evaluateAll` does not wait, and the route streams behind `loading.tsx`.
    await expect(strip).toBeVisible();
    const tops = await strip.getByRole("link").evaluateAll(
      (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size, "the tabs wrapped onto a second line").toBe(1);
    const overflowX = await strip.evaluate((e) => getComputedStyle(e).overflowX);
    expect(overflowX).toBe("auto");
    // The page itself must not scroll sideways because of the strip.
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(wide, "the strip made the document scroll sideways").toBe(false);
  });

  test("the vesting TABLE is counts and dates, whatever the hero is doing", async ({ page }) => {
    /* THIS ASSERTION USED TO COVER THE WHOLE PAGE AND WAS WRONG TWICE OVER, and
       it passed for two tickets because the database had no equity in it. khipu-private#50
       made the hero a Scenario value on EVERY reading — one figure over the
       readings, like Portfolio — and khipu-private#51 put the unvested equivalent IN MONEY on
       this reading deliberately, because khipu-private#46 puts it here rather than beside the
       Scenario total. A test forbidding euros in `main` forbade both.

       WHAT IS ACTUALLY WORTH HOLDING is narrower and survives real data: the
       per-grant rows are counts and dates. A euro figure appearing in the table
       would put a conditional number in a column of facts with nothing saying
       which was which — and the hero above it is labelled "Scenario value",
       which is the whole point of the label. */
    /* THE READING BECAME A COLUMN SET. Grants, Vesting and Scenario were three
       tables of the same rows and are one table with a toggle, so the claim is
       now about which columns are showing rather than which page is open — and
       it is a stronger claim for it: the euros are one click away in the same
       table, so nothing but the toggle keeps them out of these rows. */
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("h1")).toHaveCount(1);

    const table = page.locator('[data-slot="card"] table').first();
    test.skip(!(await table.count()), "no grants recorded — no rows to check");

    await page.getByRole("button", { name: "Vesting", exact: true }).click();
    await expect(page.locator('[data-slot="view-switch"] [aria-pressed="true"]'))
      .toHaveText("Vesting");

    await expect(table, "a euro figure reached the vesting rows")
      .not.toContainText(/[€$£]\s*\d/);

    /* AND THE TOGGLE REALLY DOES CHANGE THEM. Without this the assertion above
       would pass just as happily on a table that ignored the click. */
    await page.getByRole("button", { name: "Scenario", exact: true }).click();
    await expect(table, "the scenario columns show no money at all")
      .toContainText(/[€$£]\s*\d|no price on file|converted into money/);
  });

});

/* ---------------------------------------------------------------------------
   THE PAGE CONTRACT, enforced on every page rather than described in a file.

   The rules themselves are argued in docs/concepts/design.md § The page contract; this is
   what stops them drifting. They drifted once already, and silently: `Hero`,
   `Stat`, `Section` and `Callout` all existed and were all documented, and
   seven screens still opened seven different ways because nothing checked the
   ORDER. Portfolio put seventy words of caveat above its figure, Subscriptions
   hand-rolled a 26px headline with no label, Transactions had no figure at all
   and kept its identity in the app bar.

   None of that was catchable by a type, a lint rule or a build. Each page was
   internally consistent and locally reasonable; the incoherence only existed
   BETWEEN pages, which is exactly the shape of thing a per-page assertion
   misses and a loop over every page catches.
--------------------------------------------------------------------------- */
const PAGES = [
  "/", "/insights", "/cashflow", "/networth", "/portfolio", "/budget",
  "/subscriptions", "/transactions", "/goals", "/property", "/equity", "/insurance", "/settings", "/privacy",
  /* THE THREE ROUTES THIS EFFORT ADDED, measured from their first commit. Settings
     spent a year as the only route the contract could not see and that is the whole
     reason two of these exist; a new route should not start life the same way.
     `/sources` leads with a figure, `/account` with a title. `/sources` was
     `/accounts` until #103, and the old address answers with a redirect. */
  "/sources", "/account",
  /* SOURCES' OTHER TWO TABS (#116, ADR-0038): Import (upload and history, which was
     `/import`) and Connections (which was Settings' first tab). Each leads with a
     figure, so neither is on `TITLE_ROUTES`. */
  "/sources/import", "/sources/connections",
  /* A TAB IS A ROUTE, AND A ROUTE IS WALKED (ADR-0030). Equity's Employers tab
     has its own table, its own tiles and its own empty state; as `/equity/employers`
     it joins this loop like any page, which is what the `?view=` entries could only
     approximate while the reading was not an address. Portfolio's and Settings'
     readings are measured by their own loops further down until they move. */
  "/equity/employers",
  /* SETTINGS' PANELS AND ACCOUNT'S READINGS ARE ROUTES TOO (khipu-private#413). Each is on
     `TITLE_ROUTES`, so this loop asserts the title shape and no card on every one.
     Providers is the bare `/settings` above since Connections left (#116). */
  "/settings/situation", "/settings/preferences",
  "/account/security", "/account/tokens",
  /* ACCOUNT'S FOURTH TAB (#172): the wrapped years, which were a group at the foot of
     Insights. Title-led, like its siblings. */
  "/account/wrapped",
  /* Goals' Retirement tab, for the same reason. */
  "/goals/retirement",
  /* CASHFLOW'S TWO OTHER TABS (#106, ADR-0038): Trend and Committed, each its own route and hero.
     The bare `/cashflow` above is Month. */
  "/cashflow/trend", "/cashflow/committed",
  /* PORTFOLIO'S SEVEN OTHER TABS (khipu-private#410), each its own route with its own hero. The
     bare `/portfolio` above is Allocation. They were walked as `?view=` entries
     before and the contract could only approximate them. */
  "/portfolio/positions", "/portfolio/today", "/portfolio/returns", "/portfolio/months",
  "/portfolio/income", "/portfolio/crypto", "/portfolio/realised",
  /* Transactions' Review tab (khipu-private#414): the queue by merchant. */
  "/transactions/review",
  /* ...and its third, Categories & rules (ADR-0038), which leads with its count of
     rules. It was Settings' second panel and was walked as a title route there. */
  "/transactions/rules",
  /* The Tax section's list of years (#46). Each year is a record, walked below. */
  "/tax",
];

/* A RECORD'S TABS ARE ROUTES TOO, AND THEY ESCAPED THIS LOOP (ADR-0030, khipu-private#412).
   `PAGES` is static routes, so `/property/12/costs` could not be named in it, and the
   five readings of the deepest page in the app were measured by nothing but a single
   test on the bare record. `:first` is the record at the head of the list route,
   resolved by `openRoute` when the test runs; with none recorded the test skips
   rather than passing on a page it never saw. READ FROM `PROPERTY_NAV`, so a sixth
   reading is walked the day it is added. */
const RECORD_TABS = [
  ...PROPERTY_NAV.items.map((i) => subHref(PROPERTY_NAV, i.key, undefined, "/property/:first")),
  /* A TAX YEAR IS A RECORD TOO (#46): `:first` is the newest year on `/tax`. A year
     with no pack redirects every tab to its Overview, which is walked all the same. */
  ...TAX_NAV.items.map((i) => subHref(TAX_NAV, i.key, undefined, "/tax/:first")),
];
const CONTRACT_WALK = [...PAGES, ...RECORD_TABS];

/** The concrete route for an entry of `CONTRACT_WALK`; a `:first` is the first record of its list. */
async function openRoute(page: Page, route: string): Promise<string> {
  if (!route.includes(":first")) return route;
  const list = route.slice(0, route.indexOf("/:first"));
  await page.goto(list);
  await page.waitForLoadState("domcontentloaded");
  const first = page.locator(`a[href^="${list}/"]`).first();
  const has = await first.waitFor({ state: "visible", timeout: 5000 }).then(() => true).catch(() => false);
  test.skip(!has, `no records under ${list} — nothing to open`);
  const href = (await first.getAttribute("href"))!;
  return route.replace(`${list}/:first`, href);
}

/**
 * The routes with no view component, and therefore no render test.
 *
 * TRANSACTIONS AND SETTINGS ARE PAGES RATHER THAN VIEWS — they compose their own
 * bodies out of components instead of taking plain props, so there is no
 * `render(<X …/>)` to write, and `/insurance` is a route over the Subscriptions
 * data with no view of its own either. The markup sweeps below therefore stay for
 * these three and are gone for the other eleven: `src/views/__tests__` asserts the
 * same claims per view, against a chosen fixture, in milliseconds.
 */
const UNPORTED = [
  "/transactions", "/transactions/rules", "/settings", "/insurance", "/account",
  "/settings/situation", "/settings/preferences",
  "/account/security", "/account/tokens", "/account/wrapped",
] as const;

test.describe("the page contract", () => {
  for (const route of CONTRACT_WALK) {
    test(`${route} puts its figure where every other page puts it`, async ({ page }, testInfo) => {
      const path = await openRoute(page, route);
      /* WHAT IS LEFT HERE IS THE PART OF THE CONTRACT THAT NEEDS A VIEWPORT: where
         the figure landed, and how many screenfuls the page is. Both are
         measurements of a laid-out page against a ceiling measured per device, and
         a rendered string has neither a y-axis nor a screen to be tall against.

         THE STRUCTURAL HALF MOVED. One `h1`, the hero card leading the shell and
         the hero leading the card are claims about markup, so they are
         `pageContract` in `src/views/__tests__/render.ts`, asserted per view
         against a populated fixture AND an empty one — which is what this loop
         could never do: on CI every route here is empty and locally every route is
         one person's real finances. The shell is still read below, because the
         measurement needs the element. */
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");

      /* WHICH OF THE TWO LEGAL SHAPES THIS ROUTE TAKES, read off the named list
         rather than off the markup. A configuration route reports nothing, so it
         leads with a title and no card — and the markup cannot tell that apart from
         a route whose figure was forgotten, which is precisely why the second branch
         is `TITLE_ROUTES` in `lib/page-contract.ts` and not a heuristic here. */
      const title = leadsWithTitle(path);

      /* WAIT FOR THE FIGURE, AND THIS WAIT IS LOAD-BEARING. The `h1` assertion
         that stood here was also the de-facto wait for the page to arrive, and
         removing it — the claim is a render test's now — measured /goals against
         the Suspense shell the route group's `loading.tsx` flushes first: "does
         not use the Page shell", on a page whose shell is fine. So the wait stays
         as a wait, on the element about to be measured. */
      await page.locator(title ? '[data-slot="page-title"]' : '[data-slot="page-hero"]')
        .first().waitFor({ state: "visible", timeout: 15_000 });

      // Measured after layout settles, because one of the figures below is a height
      // and the charts have none until they have been painted once. See `settleLayout`.
      await settleLayout(page);
      const m = await page.evaluate(() => {
        const main = document.querySelector("main")!;
        const page$ = main.querySelector('[data-slot="page"]');
        const card = main.querySelector('[data-slot="hero-card"]');
        const hero = main.querySelector('[data-slot="page-hero"]');
        const heading = main.querySelector('[data-slot="page-title"]');
        /* THE ONE THING ALLOWED BEFORE THE LEAD, on the routes in `GREETING_ROUTES`. */
        const greeting = main.querySelector('[data-slot="page-greeting"]');
        /* EVERY FIELD ON BOTH BRANCHES, because `expect(m.shell)` does not narrow a
           union for the assertions that follow it — the shape has to be uniform or
           the reads below are all optional and none of them is a claim. */
        if (!page$) return {
          shell: false, hasCard: false, hasTitle: false, hasGreeting: false, leadsThePage: false,
          heroIsFirst: false, top: -1, screens: 0,
        } as const;
        /* NOTHING MAY BE RENDERED BEFORE THE FIGURE, AT EITHER LEVEL. The claim and
           its caveats share one card now, so this is two checks rather than one: the
           card leads the page, and the figure leads the card. Checking only the
           first would let a notice slide above the number inside the card, which is
           the exact shape the page contract exists to prevent — Portfolio's caveat
           once pushed the headline figure down to y=350.

           AND THE SAME CLAIM HOLDS OF THE TITLE SHAPE, one level shallower: there is
           no card, so the heading itself must be the shell's first child. A
           configuration route that grew a banner above its own name would be the
           original defect with the box removed. */
        const lead = heading ?? card;
        /* WITH A GREETING, IT IS WHAT LEADS — so it is what is measured for "the page
           does not push its first element down", and the card must follow it. */
        const measured = greeting ?? heading ?? hero;
        return {
          shell: true,
          /* BOTH SHAPES ARE REPORTED, so the assertions below can refuse a route
             that rendered the wrong one — or, worse, both. A page with a hero card
             AND a title has two answers to "what does this route lead with". */
          hasCard: Boolean(card),
          hasTitle: Boolean(heading),
          hasGreeting: Boolean(greeting),
          leadsThePage: Boolean(lead) && (greeting
            ? page$.firstElementChild === greeting && greeting.nextElementSibling === lead
            : page$.firstElementChild === lead),
          heroIsFirst: heading ? true : Boolean(card && hero && card.firstElementChild === hero),
          top: measured
            ? Math.round(measured.getBoundingClientRect().top + window.scrollY)
            : -1,
          screens: document.body.scrollHeight / window.innerHeight,
        } as const;
      });

      expect(m.shell, `${path} does not use the Page shell`).toBe(true);

      /* ONE SHAPE OR THE OTHER, AND THE LIST DECIDES WHICH. Asserted in both
         directions: a route helping itself to the card-free shape is as much a
         failure as a configuration route that grew a card back. */
      if (title) {
        expect(m.hasTitle, `${path} is on TITLE_ROUTES and renders no page title`).toBe(true);
        expect(m.hasCard,
          `${path} is on TITLE_ROUTES and still draws a hero card — the card exists to `
          + "bind a caveat to a figure, and this route has neither").toBe(false);
      } else {
        expect(m.hasCard, `${path} does not lead with a hero card`).toBe(true);
        expect(m.hasTitle,
          `${path} renders a page title and is not on TITLE_ROUTES — see `
          + "src/lib/page-contract.ts before adding one").toBe(false);
        expect(m.heroIsFirst, `${path} renders something above its figure`).toBe(true);
      }
      expect(m.leadsThePage, `${path} renders something above its heading`).toBe(true);
      /* AND ONLY THE NAMED ROUTES GREET — ONE DIRECTION HERE, unlike titles. A
         greeting names the window the page reads, and the overview of an empty
         install has none, so it leads with its setup count instead; CI runs this
         loop on exactly that database, and the both-ways version failed there on
         its first push while passing locally on real data. That the overview DOES
         greet once there is a window is the view test's claim ("THE PAGE GREETS BY
         FIRST NAME…"), against a populated fixture. */
      if (!leadsWithGreeting(path)) {
        expect(m.hasGreeting,
          `${path} greets above its figure and is not on GREETING_ROUTES — see src/lib/page-contract.ts`)
          .toBe(false);
      }

      /* The number lands in the same place on every page. Portfolio's was at
         y=350 against Net worth's y=222 purely because a callout sat on top of
         it; a reader moving between tabs had to re-find the figure each time. */
      expect(m.top, `${path} pushes its heading down the screen`).toBeLessThan(160);

      /* AND THE PAGE IS NOT ABSURDLY LONG, which nothing checked outside the
         overview — see `SCROLL_CEILING` for where the number comes from and why it
         is looser than the budget it guards. The message carries the figure, because
         "a page got longer" is only actionable with it attached. */
      const ceiling = ceilingFor(testInfo.project.name);
      expect(m.screens, `${path} is ${m.screens.toFixed(1)} screens long`)
        .toBeLessThan(ceiling);

      /* AND THE PROSE ABOVE THE FOLD IS UNDER BUDGET, on every route rather than on
         `/` alone. See `WORD_BUDGET`: this is the rule that was missing, and its
         absence is the whole reason a nine-panel Settings page of careful,
         developer-voiced prose passed every check there was. */
      const { words } = await aboveFold(page);
      /* `toBeLessThanOrEqual` AGAINST AN ALLOWANCE, so the twelve complying routes
         are held to 160 and the two named in `OVER_BUDGET` are held to their own
         measurement — which they can only go under. */
      expect(words, `${path} has ${words} words above the fold`)
        .toBeLessThanOrEqual(wordsAllowedOn(path));
    });
  }

  /* `/privacy` IS PUBLIC AND OUTSIDE THE DASHBOARD FRAME, so the signed-in loop above does
     not walk it (see `TITLE_ROUTES`), and nothing measured its prose. It is a document,
     and a document is where 160 words above the fold is easiest to break: the whole page
     is ~650 words and the first two sections are most of a screen. Only the word budget
     is asserted here, not the hero position or the scroll ceiling, which are about the
     frame it does not have.

     `/login` and `/signup` cannot be walked from here at all: this server runs with no
     Auth0, where those routes redirect to the app. They and the first-run step are
     counted on the rendered view in `src/views/__tests__/word-budget.test.tsx`. */
  test("/privacy is within the word budget @responsive", async ({ page }) => {
    await page.goto("/privacy");
    await page.waitForLoadState("domcontentloaded");
    const { words } = await aboveFold(page);
    expect(words, `/privacy has ${words} words above the fold`).toBeLessThanOrEqual(wordsAllowedOn("/privacy"));
  });

  test("every word allowance names a route this loop actually walks", () => {
    /* THE ONE THING ABOUT THAT LIST THAT DOES NOT DEPEND ON THE DATA. An allowance
       for a route that has been renamed or removed is an exemption nothing can ever
       revoke — it neither fails nor fires, and the next person reads it as evidence
       that the route is over budget. A stale key fails here instead.

       Not a browser test in any real sense, and it lives beside the loop anyway,
       because the list it checks is three lines above it and a guard filed away
       from what it guards is a guard nobody edits when they edit the thing. */
    const stale = Object.keys(OVER_BUDGET).filter((p) => !PAGES.includes(p));
    expect(stale,
      "OVER_BUDGET names a route the page-contract loop does not walk — delete the "
      + "line, or add the route to PAGES so its allowance means something")
      .toEqual([]);
  });

  /* -------------------------------------------------------------------------
     AND EVERY CONFIGURATION READING, not just the one the rail lands on.

     Settings is ONE route with several readings and the rail that switches between
     them runs in the browser, so the loop above only ever measures whichever
     reading is mounted by default. Eight of the nine had never been measured by
     anything — not for words, not for height — which is the same failure the route
     loop fixes one level up, one level further down.

     A reading is a surface in docs/concepts/design.md's existing sense: its own tiles, its own
     empty state, its own address. So the budget applies to each, and the ceiling
     with it.

     ENUMERATED FROM `SETTINGS_NAV`, NEVER FROM A LIST HERE. A hand-kept copy is how
     `PAGES` came to measure Equity's Grants reading three times and its Employers
     reading never — recorded in the comment on that array. A reading added to the
     rail later is measured without anyone remembering to come back here.

     ONE TEST PER READING, for the reason `test.describe("routes")` states: a sweep
     over N readings inside one test costs N navigations against a single-threaded
     server and reports itself under a name that says nothing about which one
     failed. Each of these is one navigation, one click, and its own name.
  ------------------------------------------------------------------------- */
  for (const reading of SETTINGS_NAV.items) {
    test(`the ${reading.label} reading is within budget @responsive`, async ({ page }, testInfo) => {
      /* ADDRESSED BY ROUTE (khipu-private#413): every panel is a tab with its own URL, at every
         width, so there is no rail to click and no hash to resolve in the browser.
         ONE NAVIGATION, which on this server is the whole cost of the test. */
      await page.goto(subHref(SETTINGS_NAV, reading.key));
      await page.waitForLoadState("domcontentloaded");

      /* THE READING'S OWN HEADING, waited for rather than slept on. */
      await page.getByRole("heading", { name: reading.label, exact: true })
        .waitFor({ state: "visible", timeout: 10_000 });
      await settleLayout(page);

      const m = await aboveFold(page);

      /* THE FAILURE NAMES THE READING, which is the whole reason these are separate
         tests. "Settings is over budget" sent somebody to the wrong panel; the panel
         is in the test name and the count is in the message. */
      expect(m.words, `the ${reading.label} reading has ${m.words} words above the fold`)
        .toBeLessThan(WORD_BUDGET);
      expect(m.screens, `the ${reading.label} reading is ${m.screens.toFixed(1)} screens long`)
        .toBeLessThan(ceilingFor(testInfo.project.name));
    });
  }

  /* -------------------------------------------------------------------------
     THE MARKUP HALF OF THE CONTRACT, FOR THE THREE ROUTES THAT HAVE NO VIEW.

     ONE TEST PER ROUTE RATHER THAN THREE SWEEPS, and one navigation rather than
     three: every claim below is read off the same loaded page, and on this route
     list a navigation is the whole cost — see the note in `test.describe("routes")`
     for the measurement. Three sweeps over three routes was nine page loads to
     read three strings out of each.

     AND THIS IS THE LAST COPY OF THESE CHECKS. The other eleven routes assert
     them as render tests over a chosen fixture — `pageContract` in
     `src/views/__tests__/render.ts` — which is both faster and stronger, because
     it can put a route in the state where a figure IS withheld. Here the state is
     whatever the database happens to hold, which on CI is nothing.
  ------------------------------------------------------------------------- */
  for (const path of UNPORTED) {
    test(`${path} keeps the contract's markup, having no view to render`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");

      /* EXACTLY ONE h1, and it is the page's own. Two pages used to pass a title
         to the app bar and the rest had no h1 anywhere — a heading in the chrome
         is not a heading for the content. */
      const h1s = page.locator("h1");
      await expect(h1s, `${path} needs exactly one h1`).toHaveCount(1);
      await expect(h1s.first()).toBeVisible();

      await scanForGlue(page, path);

      /* A FIGURE THAT IS NOT THERE HAS TO SAY WHY, and the NEGATIVE claim is the
         one that runs on any database: no tile may print a lone dash as its figure
         unless it is marked withheld. That is the old defect exactly — a dash
         under the caption "annualised, counts when you paid in", which is a
         description of the figure that was not there.

         READ BY NAME, NEVER BY POSITION. The first version took `children[0]` and
         `children[1]` for the label and the figure, which is the mistake that made
         three assertions in this suite read a column of chevrons. */
      const tiles = await page.evaluate(() => {
        const text = (el: Element, slot: string) =>
          (el.querySelector(`[data-slot="${slot}"]`) as HTMLElement | null)?.innerText?.trim() ?? "";
        return [...document.querySelectorAll('[data-slot="stat"]')].map((el) => ({
          label: text(el, "stat-label"),
          value: text(el, "stat-value"),
          reason: text(el, "stat-reason"),
          withheld: el.hasAttribute("data-withheld"),
        }));
      });

      // Every dash a reader could mistake for a figure: em, en, hyphen, minus.
      const DASH = /^[—–\-−]$/;
      for (const t of tiles) {
        if (DASH.test(t.value)) {
          expect(t.withheld,
            `${path}: the "${t.label}" tile shows "${t.value}" and is not marked withheld, `
            + "so nothing says whether to wait, import something, or do nothing")
            .toBe(true);
        }
        if (!t.withheld) continue;
        expect(t.label, `${path}: a withheld tile dropped its own label`).not.toBe("");
        expect(t.value, `${path}: a withheld tile has to be marked, not blank`).toMatch(DASH);
        expect(t.reason.length,
          `${path}: the "${t.label}" tile is withheld and says nothing about why`)
          .toBeGreaterThan(8);
        /* AND IT NAMES A CONDITION rather than restating the absence.
           "unavailable" is what the withheld state exists to replace. */
        expect(t.reason.toLowerCase(),
          `${path}: the "${t.label}" tile says it is unavailable, which a reader knew`)
          .not.toMatch(/^(not available|unavailable|no data|n\/a)\.?$/);
        expect(t.value, `${path}: a withheld figure rendered as a zero`).not.toMatch(/0/);
      }

      /* FOUR TILES, AND BOTH PLACES A ROW CAN BE. This read `[data-slot="page"] >
         .grid` alone until the stat row moved inside the hero card, after which it
         matched nothing and asserted `0 <= 4` on every route for as long as it ran
         — found by porting it, not by failing. The dynamic-route sibling below
         searches both already, and is where the fix comes from. */
      const worst = await page.evaluate(() => {
        let n = 0;
        const rows = document.querySelectorAll(
          '[data-slot="page"] > .grid, [data-slot="hero-card"] > .grid',
        );
        for (const row of rows) n = Math.max(n, row.childElementCount);
        return n;
      });
      expect(worst, `${path} has a stat row of ${worst}`).toBeLessThanOrEqual(4);
    });
  }

  test("a property's own page puts its figure where the others do", async ({ page }) => {
    /* WHY THIS ONE IS WALKED TO. A dynamic route cannot join `PAGES`, which is
       static routes only, so the contract applied to eleven static routes and
       quietly exempted the page carrying most of the app's depth.

       THE MARKUP CLAIMS MOVED and the measurement stayed: one `h1`, the hero
       leading the card, the stat-row cap and "no NaN reached the page" are
       `propertydetail.test.tsx`, which renders all five readings from a fixture.
       Where the figure LANDS still needs a laid-out page. */
    await page.goto("/property");
    await page.waitForLoadState("domcontentloaded");
    /* WAITS, rather than asking whether it is visible right now. The table is a
       client component, so at `domcontentloaded` its rows do not exist yet and an
       immediate `isVisible()` reports false — which skipped this test even with
       two properties seeded. A skip that fires because the page had not arrived
       is the worst kind of green. */
    const first = page.locator('a[href^="/property/"]').first();
    const has = await first.waitFor({ state: "visible", timeout: 5000 })
      .then(() => true).catch(() => false);
    test.skip(!has, "no properties recorded — nothing to open");

    await first.click();
    await page.waitForURL(/\/property\/\d+/);
    await page.waitForLoadState("domcontentloaded");

    const m = await page.evaluate(() => {
      const hero = document.querySelector('main [data-slot="page-hero"]');
      if (!hero) return { shell: false } as const;
      return {
        shell: true,
        heroTop: Math.round(hero.getBoundingClientRect().top + window.scrollY),
      } as const;
    });
    expect(m.shell, "the property page does not use the Page shell").toBe(true);
    expect(m.heroTop, "the property page pushes its figure down").toBeLessThan(160);
  });

  test("a property's readings are tabs beneath it, and the rail has no Property submenu", async ({ page }) => {
    /* ADR-0030. The first RECORD on the tab strip: each reading is a URL under the
       property, the bare URL is the first, the current tab is marked once, and the
       rail neither opens a submenu nor lists the readings. */
    const base = await openRoute(page, "/property/:first");
    for (const item of PROPERTY_NAV.items) {
      await page.goto(subHref(PROPERTY_NAV, item.key, undefined, base));
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator("h1")).toHaveCount(1);
      const tabs = page.getByRole("navigation", { name: "Property readings" });
      await expect(tabs).toBeVisible();
      await expect(tabs.getByRole("link", { name: item.label, exact: true }))
        .toHaveAttribute("aria-current", "page");
      await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
      await expect(rail(page).getByRole("button", { name: /Property's readings/ })).toHaveCount(0);
      await expect(rail(page).getByRole("link", { name: item.label, exact: true })).toHaveCount(0);
    }
    // The list is not a record: no strip there.
    await page.goto("/property");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("navigation", { name: "Property readings" })).toHaveCount(0);
  });

  test("an old property ?view= or #hash link lands beneath the record", async ({ page }) => {
    const base = await openRoute(page, "/property/:first");
    await page.goto(`${base}?view=costs`);
    await expect(page).toHaveURL(new RegExp(`${base}/costs$`));
    await page.goto(`${base}?view=purchase`);
    await expect(page).toHaveURL(new RegExp(`${base}$`));
    /* FROM ANOTHER DOCUMENT: a hash-only goto on the record just visited is a same-document
       navigation, which never remounts the strip whose effect does the redirect. */
    await page.goto("/property");
    await page.goto(`${base}#loans`);
    await expect(page).toHaveURL(new RegExp(`${base}/loans$`), { timeout: 15_000 });
  });

  test("a suggested cost prefills and is never saved by looking at it", async ({ page }) => {
    /* THE ACCEPTANCE CRITERION VERBATIM: open the form, abandon it, and no cost
       row exists. The unit test for this asserts the absence of a row after
       calling `suggestedCosts`, which is a pure read over the packs and could
       never have written one — true, and vacuous. The path that could write is
       the dialog, and only a browser can press it. */
    await page.goto("/property");
    await page.waitForLoadState("domcontentloaded");
    const first = page.locator('a[href^="/property/"]').first();
    const has = await first.waitFor({ state: "visible", timeout: 5000 })
      .then(() => true).catch(() => false);
    test.skip(!has, "no properties recorded — nothing to open");

    await first.click();
    await page.waitForURL(/\/property\/\d+/);
    /* AND THEN ONTO THE COSTS READING, because that is where the costs are. This
       route is five readings now and the one it opens on is the purchase — the
       "Add cost" button is not on it, which is correct and is why this says which
       screen it wants rather than assuming the route has only one. It is a route
       beneath the record (ADR-0030), not a `?view=`. */
    await page.goto(`${new URL(page.url()).pathname}/costs`);
    await page.waitForLoadState("domcontentloaded");

    const rows = () => page.locator('[aria-label^="Remove "]').count();
    const before = await rows();

    await page.getByRole("button", { name: "Add cost" }).click();
    const dialog = page.locator("[role=dialog]");
    await expect(dialog).toBeVisible();

    // Press every suggestion the pack offers, then walk away.
    const suggestions = dialog.locator("button").filter({ hasNotText: /Cancel|Add cost|Save/ });
    const n = await suggestions.count();
    for (let i = 0; i < n; i++) await suggestions.nth(i).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(300);
    expect(await rows(), "a suggestion is a prefill, not a row").toBe(before);
  });

  /* ---------------------------------------------------------------------------
     WRITTEN BECAUSE A COMMIT CLAIMED THIS CHECK EXISTED AND IT DID NOT. A notice
     rendered "XQZ 3,000is not in this property's currency" — JSX deletes
     whitespace containing a newline when it sits at the EDGE of a text node,
     next to an expression, while collapsing it to a space when it is interior.
     So `{money(...)}` followed by a newline and then a word glues; the same text
     broken mid-sentence does not. It is invisible in the source and obvious on
     the screen, which is exactly the sort of thing a sweep should catch rather
     than an eye.

     THE LOOP OVER ELEVEN ROUTES IS GONE AND THE HELPER IS NOT. Glue is a claim
     about a rendered string, so `pageContract` sweeps it per view against a
     chosen fixture; two callers are left here — the three routes with no view,
     and the property walk below, which scans notices that are not in the markup
     until they are opened.

     THE DURATION STORY IS KEPT, because it is why those two are shaped the way
     they are. This ran as ONE test walking eleven routes in sequence and came in
     at 13.1s against the suite's 15-second limit — no headroom, so it passed
     alone and lost the race whenever the rest of the suite was competing for the
     same server. Four concurrent copies failed four times out of four, always as
     "Test timeout exceeded", which reads as the assertion never running because
     that is exactly what happened. One page per test, and a failure names the
     page rather than the sweep.
  --------------------------------------------------------------------------- */
  const scanForGlue = async (page: Page, where: string) => {
    const glued = await page.evaluate(() => {
      const text = document.querySelector("main")?.innerText ?? "";
      // A digit immediately followed by a word we would never attach to a
      // number. Deliberately narrow: "3,000is", "12days".
      return text.match(/\d(?:is|are|was|were|and|of|from|to|in|on|the|a)\b/g) ?? [];
    });
    expect(glued, `${where} has a figure glued to the next word: ${glued.join(", ")}`)
      .toHaveLength(0);
  };

  test("a property page never glues a figure to the word after it", async ({ page }) => {
    /* ITS OWN TEST, because the static list above does not reach the page the
       notices live on — the first version of this passed happily with the bug
       reinstated, which is the whole failure mode it was written to stop.

       AND IT IS THE ONE GLUE CHECK THAT CANNOT BE A RENDER TEST. The notices here
       are titled `Callout`s, which start collapsed and DO NOT RENDER their bodies
       at all — the sentences being scanned are not in the server markup, they
       arrive on the clicks below. `pageContract` scans what a page ships; this
       scans what a reader gets after opening the notices. */
    await page.goto("/property");
    await page.waitForLoadState("domcontentloaded");
    const first = page.locator('a[href^="/property/"]').first();
    const has = await first.waitFor({ state: "visible", timeout: 5000 })
      .then(() => true).catch(() => false);
    // `test.skip`, not a bare `return` — a test that checked nothing must not
    // report as one that checked and was satisfied. Matches the sibling above.
    test.skip(!has, "no properties recorded — nothing to open");
    await first.click();
    await page.waitForURL(/\/property\/\d+/);
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(300);
    /* Notices behind a collapsed Callout title still need scanning — but ONLY
       callouts, and the previous selector was not scoped at all.

       `[aria-expanded=false]` matched the SIDEBAR NAVIGATION GROUPS — "Money",
       "Wealth", "Plan", "Synced" — and nothing else, because on a property with
       no unconvertible costs there are no collapsed callouts to find. So the
       loop opened the nav menu, and since clicking a nav group can navigate,
       every subsequent click waited out its full actionability timeout: six
       clicks, two minutes, and the test died at its own 15-second limit.

       A timeout reads exactly like "the assertion could not run", which is what
       it was — and the scan that followed may not even have been on the property
       page. The whole reason this walk exists is that the static page list does
       not reach the notices; clicking the navigation instead was a longer way of
       not reaching them. */
    /* RE-QUERIED EACH TIME, NOT `.all()`. Expanding a callout flips its own
       `aria-expanded` to true, so a snapshot of `nth(0..n)` against that selector
       is invalidated by the first click: every later handle resolves to nothing
       and waits out the full 30-second actionability timeout inside a `.catch()`
       that hides it. Two callouts cost thirty seconds that way. Always take the
       first one still shut, and bound the walk so a callout that refuses to open
       cannot spin. */
    for (let i = 0; i < 12; i++) {
      const shut = page.locator('[data-slot="callout"] [aria-expanded=false]').first();
      if (!(await shut.count())) break;
      await shut.click({ timeout: 2_000 }).catch(() => {});
    }
    await scanForGlue(page, "a property page");
  });

  test("every date on screen respects the reader's chosen format @mutates", async ({ page }) => {
    /* THE MECHANISM, not another sweep of greps. Dates are rendered from about
       seventy places — JSX children, table `render` callbacks, `value` props on
       definition lists, and template strings inside prose — and no pattern match
       over the source finds all four shapes. Three separate attempts each left
       some behind, and the reader found the survivor before I did.

       So the check is on the RENDERED PAGE. Set the preference to a format that
       is not ISO, walk every route, and fail on any YYYY-MM-DD still in the
       text. `<Dt>` wraps its output in a `<time>`, so anything inside one is
       ours and already formatted; anything else is a raw string that escaped.

       An `<input type="date">` is exempt and must be: the HTML spec requires its
       value to be ISO and the browser renders it in the reader's own locale.

       IT READS TOOLTIPS TOO, and that was a hole big enough to walk through.
       The first version walked TEXT NODES only, so a date written into a
       `title` was invisible to the very sweep whose whole purpose was to prove
       the format had reached everywhere — and prose had accumulated there.
       `<time title>` is exempt and deliberately so: `Dt` puts the machine
       spelling in its own tooltip, on purpose, for anyone reconciling the
       screen against a bank export.

       `data-verbatim` IS THE OTHER EXEMPTION, and it has to exist. A bank's own
       description — "bunq Payday 2026-07-23 USD" — is DATA the app echoes, not
       a date the app wrote, and there is no honest way to reformat it: it would
       mean parsing and rewriting somebody else's free text. Nothing structural
       tells that apart from prose, so the author says which it is. Marking one
       is a claim that the string came from outside.

       `data-format-example` IS THE THIRD, for the date-format picker's "Year
       first" option alone: it has to show an ISO date, and an `<option>` cannot
       hold a `<time>`. Only that option carries it, so another option that
       starts printing a raw ISO date is still caught. */
    /* MANUAL, NOT IN CI, LIKE THE PRIVACY SWEEP BELOW. The demo household is
       anchored to today's date (`scripts/seed-demo.ts`), so which notices,
       deadlines and payouts exist depends on the day it runs; a page that shows
       a raw date only inside some window would turn every open PR red on those
       days with no code change. The dialogs and rows the sweep never opens are
       guarded by the view tests (`equity.test.tsx`, `subscriptions.test.tsx`),
       which are in the default run. Run it by hand on the demo household:

         rm -f .tmp/demo.db* && KHIPU_DB=.tmp/demo.db npm run seed:demo -- --offline
         KHIPU_DB=.tmp/demo.db PORT=3200 RUN_MUTATING=1 npx playwright test -g "date on screen" */
    /* TAGGED @mutates BECAUSE IT WRITES A REAL PREFERENCE, and locally this suite
       runs against the real database. The first version was not tagged, and it
       silently changed the owner's date format — a test reaching out of its own
       sandbox and editing the thing it was inspecting. It restores the previous
       value below, but restoring is not a substitute for the tag: a crash
       between the two leaves the setting changed. */
    /* LONGER THAN THE SUITE DEFAULT, because this one walks every route twice
       over — thirteen of them now that the portfolio's views are swept — plus
       two trips through the settings form to set the preference and put it
       back. It fits in fifteen seconds when run alone and loses the race under
       parallel load, which is the least useful way for a sweep to fail. */
    test.setTimeout(45_000);

    /* THE STORE IS ASKED, NOT THE ENVIRONMENT, as the privacy sweep does:
       `RUN_MUTATING=1` is a normal mode, and without this a local run with no
       `KHIPU_DB` rewrites the owner's real date format — and keeps the change if
       the run dies before the `finally` below puts it back. */
    await page.goto("/account");
    await page.waitForLoadState("domcontentloaded");
    test.skip(!(await page.content()).includes(DEMO_EMAIL),
      `the date sweep writes a preference, so it runs only on the demo household (${DEMO_EMAIL}) — see the note above`);

    const before = await setDateFormat(page, "dmy-dot");

    const offenders: string[] = [];
    try {
    /* Portfolio's tabs are routes in `PAGES` now (khipu-private#410), so Realised, the densest
       in dates, is swept with the rest. */
    for (const path of PAGES) {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");
      await page.waitForTimeout(250);
      const raw = await page.evaluate(() => {
        const main = document.querySelector("main");
        if (!main) return [];
        const iso = /\b\d{4}-\d{2}-\d{2}\b/;
        const found: string[] = [];

        const walk = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walk.nextNode())) {
          const text = node.textContent ?? "";
          if (!iso.test(text)) continue;
          if ((node.parentElement as Element | null)?.closest("time, [data-format-example]")) continue;
          found.push(text.trim().slice(0, 70));
        }

        /* Tooltips and labels are prose the reader reads, so they obey the
           same rule. `<time>`'s own title is the machine spelling by design. */
        for (const el of main.querySelectorAll("[title], [aria-label]")) {
          if (el.tagName === "TIME") continue;
          if (el.closest("[data-verbatim]")) continue;
          for (const attr of ["title", "aria-label"]) {
            const v = el.getAttribute(attr);
            if (v && iso.test(v)) found.push(`[${attr}] ${v.trim().slice(0, 70)}`);
          }
        }
        return [...new Set(found)];
      });
      for (const r of raw) offenders.push(`${path}: ${r}`);
    }
    } finally {
      await setDateFormat(page, before);
    }

    expect(
      offenders,
      `these dates ignored the reader's format — wrap them in <Dt> or format with `
      + `formatDate(iso, useDateFormat()):\n  ${offenders.join("\n  ")}`,
    ).toHaveLength(0);
  });

});

/* ---------------------------------------------------------------------------
   PRIVACY MODE, ON THE RENDERED PAGE (khipu-private#369).

   THE SHAPE OF THE DATE SWEEP ABOVE, AND FOR ITS REASON: an amount reaches the
   screen from three hundred call sites in four shapes, and only the painted page
   says whether one escaped. The view tests (`privacyContract`) read each view's
   markup against a fixture; this reads what a browser actually paints, on a real
   household — and checks the two things markup cannot: that a marker paints
   only a fixed mask, not its digits, and that hovering or tapping one reveals it.
   Charts are covered too: their SVG labels and open tooltips carry figures even
   when the chart's accessibility tree is hidden in favour of a readable list.

   ONLY EVER AGAINST THE DEMO HOUSEHOLD, NEVER THE REAL DATABASE. It turns privacy
   mode on through the Settings form, which writes the profile, so it is
   `@mutates` and refuses any store whose user is not the invented one. It does
   NOT turn the mode back off: the desktop and mobile copies run at once, and one
   restoring would pull the mask out from under the other. The store is a
   throwaway. To run it:

     rm -f .tmp/demo.db* && KHIPU_DB=.tmp/demo.db npm run seed:demo -- --offline
     KHIPU_DB=.tmp/demo.db PORT=3200 RUN_MUTATING=1 npx playwright test -g "privacy mode"

   (A port of its own, because `reuseExistingServer` would otherwise hand it a
   server some other run started against some other database.)

   Every route in `PAGES` except `/privacy` (which is outside the frame and has
   no flag to read), PLUS every reading derived from `SUB_NAVS`: Portfolio's
   eight readings, Goals' retirement reading, Settings' five hash panels, and
   the equity readings already in `PAGES`. Property's readings are dynamic and
   are tested in a separate block below that resolves a record id from the demo
   household's links. Grant detail is handled the same way.
--------------------------------------------------------------------------- */

const DEMO_EMAIL = "demo@khipu.local";

/**
 * Routes that render no `[data-slot="money"]` markers on the demo household
 * — settings panels are configuration UI, /insurance is a Stub, /account is
 * identity only. Named here rather than silently skipping the marker count.
 */
const PRIVACY_NO_MARKERS = new Map<string, string>([
  ["/account", "identity and passkeys, no financial figures"],
  ...ACCOUNT_NAV.items.map((item) =>
    [subHref(ACCOUNT_NAV, item.key), "account reading — identity and tokens, no financial figures"] as const,
  ),
  ["/sources/import", "upload UI and history warnings — amounts only appear in preview messages, not in the loaded state"],
  ["/sources/connections", "credential states and bank consents — a count of connections, no financial figures"],
  ["/insurance", "Stub — leads with a count, never a sum (khipu-private#369, story 21)"],
  /* /settings without a hash renders the Providers panel (the first tab since
     Connections left for Sources, #116) — keys and a model, no financial figures. */
  ["/settings", "providers configuration panel — no financial figures"],
  ...SETTINGS_NAV.items.map((item) =>
    [subHref(SETTINGS_NAV, item.key), "settings configuration panel — no financial figures"] as const,
  ),
  /* Portfolio Today needs live session prices. The offline demo has none, so the
     view renders an empty state. Add it here rather than a special-case timeout. */
  ["/portfolio/today", "live session prices only — no data in offline demo"],
]);

const PRIVACY_ROUTES: string[] = [
  ...PAGES.filter((p) => p !== "/privacy"),
  /* Every reading is a tab at a route, and the routes are in `PAGES`. */
];

/* Every reading uses this audit, including dynamic records and expanded content.
   SVG and chart tooltips MUST be read: excluding them was the reason the sweep
   passed while a screen share still showed Sankey, axis and ranked-bar amounts. */
async function assertPrivatePage(page: Page, where: string): Promise<number> {
  await expect(page.locator("[data-privacy]"), `${where}: the privacy flag is missing`).toHaveCount(1);
  const found = await page.evaluate(({ source, reasons }) => {
    const amount = new RegExp(source);
    const root = document.querySelector("[data-privacy]")!;
    const exempt = ['[data-slot="money"], .sr-only, style, script',
      ...reasons.map((r) => `[data-privacy-exempt="${r}"]`)].join(", ");
    const leaks: string[] = [];
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const parent = n.parentElement;
      if (amount.test(n.textContent ?? "") && parent && !parent.closest(exempt) &&
        getComputedStyle(parent).visibility !== "hidden") {
        const range = document.createRange();
        range.selectNodeContents(n);
        const rect = range.getBoundingClientRect();
        if (rect.width && rect.height) leaks.push(parent.tagName);
      }
    }
    for (const el of root.querySelectorAll("[title]")) {
      if (amount.test(el.getAttribute("title") ?? "") && !el.closest(exempt)) leaks.push("title");
    }
    for (const el of root.querySelectorAll("[data-privacy-exempt]")) {
      if (!reasons.includes(el.getAttribute("data-privacy-exempt") ?? "")) leaks.push("unlisted exemption");
    }
    const markers = [...root.querySelectorAll<HTMLElement>('[data-slot="money"]')];
    let unmasked = 0, unreachable = 0, overflowing = 0;
    for (const m of markers) {
      const style = getComputedStyle(m);
      const mask = getComputedStyle(m.querySelector('[data-slot="money-mask"]')!, "::after");
      if (!m.matches(":hover, :focus-visible") &&
        (style.color !== "rgba(0, 0, 0, 0)" || mask.content !== '""' ||
        !mask.backgroundImage.includes("radial-gradient"))) unmasked++;
      if (m.tabIndex !== 0 || m.closest('[aria-hidden="true"]')) unreachable++;
      const rect = m.getBoundingClientRect();
      if (rect.width && (parseFloat(mask.width) > rect.width + 1 ||
        parseFloat(mask.height) > rect.height + 1)) overflowing++;
    }
    return { leaks, markers: markers.length, unmasked, unreachable, overflowing,
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 };
  }, { source: amountPattern().source, reasons: Object.keys(PRIVACY_EXEMPT) });
  expect(found.leaks, `${where}: unmasked amounts in text, chart labels or tooltips`).toEqual([]);
  expect(found.unmasked, `${where}: amounts a screenshot could read`).toBe(0);
  expect(found.unreachable, `${where}: amounts a keyboard or screen reader cannot reach`).toBe(0);
  expect(found.overflowing, `${where}: masks overflow their amount's line box`).toBe(0);
  expect(found.pageOverflow, `${where}: the page overflows the viewport`).toBe(false);
  return found.markers;
}

test.describe("privacy mode", () => {
  test.beforeEach(async ({ page }) => {
    /* THE STORE IS ASKED, NOT THE ENVIRONMENT. `reuseExistingServer` can hand this
       test a server started against any database, so the only honest guard is the
       page's own answer to "whose household is this?". */
    await page.goto("/account");
    await page.waitForLoadState("domcontentloaded");
    test.skip(!(await page.content()).includes(DEMO_EMAIL),
      `privacy mode writes a preference, so it runs only on the demo household (${DEMO_EMAIL}) — see the note above`);

    /* THROUGH THE EYE, the one control a reader has for it (Settings no longer
       carries a switch). Wait for the write, so the route under test is rendered
       by a server that already knows. */
    await page.goto("/");
    const eye = page.locator('[data-slot="app-bar-actions"]').getByRole("button", { name: /Privacy mode is/ });
    await eye.waitFor({ state: "visible" });
    if ((await eye.getAttribute("aria-pressed")) !== "true") {
      const saved = page.waitForResponse((r) => r.request().method() === "POST");
      await eye.click();
      await saved;
    }
  });

  for (const path of PRIVACY_ROUTES) {
    test(`${path}: no amount escapes the mask @mutates @responsive`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");
      /* Wait for aria-busy regions to settle — the same guard the word-budget
         sweep uses — so a panel still loading does not give a false pass. */
      await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator("[data-privacy]"), "the frame does not carry the flag").toHaveCount(1);

      await page.mouse.move(0, 0);
      const markerCount = await assertPrivatePage(page, path);

      /* ANTI-VACUITY: a route that rendered no amounts passes all of the above
         trivially. Routes that genuinely show no figures are named; everything
         else must have at least one marker to prove the check ran on content. */
      const noMarkersReason = PRIVACY_NO_MARKERS.get(path);
      if (noMarkersReason) {
        expect(markerCount, `${path} is in PRIVACY_NO_MARKERS but has markers (remove the entry?)`).toBe(0);
      } else {
        expect(markerCount,
          `${path}: no marked amounts found — is the page still loading, or is it ` +
          `empty? A route with no amounts belongs in PRIVACY_NO_MARKERS with its reason`)
          .toBeGreaterThan(0);
      }
    });
  }

  /* DYNAMIC ROUTES: property detail and its readings, and grant detail.

     These cannot be in `PRIVACY_ROUTES` because they require a record id the
     static list does not have. We resolve the id from the demo household's own
     links — the same approach the section-rail test uses — and run the same
     leak-and-mask check on each. Skipped when the demo has no such records.

     DESKTOP ONLY: the section rail only shows readings above `FRAME.breakpoint`,
     so testing at mobile viewport for property readings adds nothing new. The
     static-route sweep already covers both viewports. */
  test("property detail and its readings: no amount escapes the mask @mutates", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "covered by the static-route sweep — dynamic id resolution is desktop-only");
    await page.goto("/property");
    await page.waitForLoadState("domcontentloaded");
    const firstLink = page.locator('a[href^="/property/"]').first();
    const hasProperty = await firstLink.waitFor({ state: "visible", timeout: 5_000 })
      .then(() => true).catch(() => false);
    test.skip(!hasProperty, "no property records in the demo household — nothing to open");
    const propertyPath = (await firstLink.getAttribute("href"))!;

    const checkPath = async (p: string) => {
      await page.goto(p);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 10_000 });
      await expect(page.locator("[data-privacy]")).toHaveCount(1);
      const mc = await assertPrivatePage(page, p);
      expect(mc, `${p}: no marked amounts found`).toBeGreaterThan(0);
    };

    for (const item of PROPERTY_NAV.items) {
      await checkPath(subHref(PROPERTY_NAV, item.key, undefined, propertyPath));
    }
  });

  test("grant detail: no amount escapes the mask @mutates", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "covered by the static-route sweep");
    await page.goto("/equity");
    await page.waitForLoadState("domcontentloaded");
    const firstGrant = page.locator('a[href^="/equity/"]:not([href$="/employers"])').first();
    const hasGrant = await firstGrant.waitFor({ state: "visible", timeout: 5_000 })
      .then(() => true).catch(() => false);
    test.skip(!hasGrant, "no grant records in the demo household");
    const grantPath = (await firstGrant.getAttribute("href"))!;
    await page.goto(grantPath);
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator("[data-privacy]")).toHaveCount(1);
    const mc = await assertPrivatePage(page, grantPath);
    expect(mc, `${grantPath}: no marked amounts found`).toBeGreaterThan(0);
  });

  test("Insights stays private after navigation and expanding findings @mutates @responsive", async ({ page }) => {
    await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Insights", exact: true }).click();
    await expect(page).toHaveURL(/\/insights$/);
    const disclosures = page.getByTestId("signal-row").filter({ visible: true }).locator('button[aria-expanded]');
    await expect(disclosures.first(), "the demo has no finding to expand").toBeVisible();
    for (const button of await disclosures.all()) await button.click();
    await page.mouse.move(0, 0);
    expect(await assertPrivatePage(page, "Insights after navigation and expanding findings")).toBeGreaterThan(0);
  });

  for (const path of ["/", "/cashflow", "/portfolio"]) {
    test(`${path}: chart tooltips stay private @mutates @responsive`, async ({ page }) => {
      await page.goto(path);
      const charts = page.locator(".recharts-wrapper");
      await expect(charts.first()).toBeVisible();
      let shown = 0;
      for (const chart of await charts.all()) {
        await chart.scrollIntoViewIfNeeded();
        const box = await chart.boundingBox();
        if (!box) continue;
        for (const fraction of [0.15, 0.35, 0.65, 0.85]) {
          await page.mouse.move(box.x + box.width * fraction, box.y + box.height * 0.5);
          const tooltip = page.locator('.recharts-tooltip-wrapper').filter({ visible: true });
          const opened = await tooltip.first().waitFor({ state: "visible", timeout: 250 })
            .then(() => true).catch(() => false);
          if (opened) {
            shown++;
            await assertPrivatePage(page, `${path} with a chart tooltip open`);
          }
        }
      }
      expect(shown, `${path}: no tooltip was exercised`).toBeGreaterThan(0);
    });
  }

  test("one amount is revealed by hover, or a tap, and by focus — and only that one @mutates @responsive", async ({ page }, testInfo) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    const markers = page.locator('[data-privacy] [data-slot="money"]');
    await expect(markers.first()).toBeVisible();
    /* The demo household has amounts on the overview; none means the seed is not
       the one this test was written against, and passing on nothing proves nothing. */
    expect(await markers.count(), "no amount on the overview to reveal").toBeGreaterThan(1);
    const painted = (i: number) => markers.nth(i).evaluate((m) => ({
      color: getComputedStyle(m).color,
      mask: getComputedStyle(m.querySelector('[data-slot="money-mask"]')!, "::after").content,
    }));

    /* A PHONE HAS NO HOVER, so the reveal there is a tap (khipu-private#369, story 20). */
    if (testInfo.project.name === "mobile") await markers.first().tap();
    else await markers.first().hover();
    await expect.poll(() => painted(0), { message: "the amount under the pointer is still masked" })
      .toEqual({ color: expect.not.stringMatching(/rgba\(0, 0, 0, 0\)/), mask: "none" });
    expect(await painted(1), "revealing one revealed its neighbour")
      .toEqual({ color: "rgba(0, 0, 0, 0)", mask: '""' });
    expect(await markers.nth(1).evaluate((m) => getComputedStyle(m).transitionDuration),
      "the mask still animates").toBe("0s");

    /* BY THE KEYBOARD, because that is what `:focus-visible` answers to: a focus
       set by script after a pointer moved is not "visible" focus, and a test that
       only called `.focus()` would be asking the wrong question. Back one stop
       and forward one lands on the marker by Tab, as a reader would. */
    await page.mouse.move(0, 0);
    await markers.nth(1).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    expect(await markers.nth(1).evaluate((m) => m === document.activeElement), "Tab did not land on the amount").toBe(true);
    await expect.poll(() => painted(1), { message: "a focused amount is still masked" })
      .toEqual({ color: expect.not.stringMatching(/rgba\(0, 0, 0, 0\)/), mask: "none" });
  });
});

/* ---------------------------------------------------------------------------
   THE EYE IN THE APP BAR, the one control for privacy mode (khipu-private#376).

   The view test (`privacy-toggle.test.tsx`) says what the first paint of each state
   is. This says what only a browser can: that a click masks at once WITHOUT a
   reload, and that the preference is saved and survives one. Settings used to
   carry a second switch, and a test that the two agreed; the switch is gone, so
   one control cannot disagree with itself.

   `@mutates`, AND ONLY EVER ON THE DEMO HOUSEHOLD, for the reason the block above
   gives; it puts the preference back as it found it. DESKTOP ONLY AND RUN ALONE:
   the sweep above leaves the mode ON and its desktop and mobile copies share one
   store, so running this beside it would pull the mask out from under them.

     KHIPU_DB=.tmp/demo.db PORT=3200 RUN_MUTATING=1 npx playwright test -g "privacy toggle" --project=desktop
--------------------------------------------------------------------------- */

test.describe("privacy toggle", () => {
  /* SERIAL: `fullyParallel` would hand each test its own worker, and both write the one
     preference in the one store — one turning the mode off under the other's assertion. */
  test.describe.configure({ mode: "serial" });

  const eye = (page: Page) => page.locator('[data-slot="app-bar-actions"]').getByRole("button", { name: /Privacy mode is/ });

  test.beforeEach(async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "mobile", "desktop only: see the note above");
    await page.goto("/account");
    await page.waitForLoadState("domcontentloaded");
    test.skip(!(await page.content()).includes(DEMO_EMAIL),
      `the eye writes a preference, so it runs only on the demo household (${DEMO_EMAIL}) — see the note above`);
  });

  /** Click the eye and wait until the write has reached the server, so a reload asks the truth. */
  const press = async (page: Page) => {
    const saved = page.waitForResponse((r) => r.request().method() === "POST");
    await eye(page).click();
    await saved;
  };

  test("one click masks at once, saves, and survives a reload @mutates", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    await expect(eye(page)).toBeVisible();
    const start = (await eye(page).getAttribute("aria-pressed")) === "true";
    try {
      if (start) await press(page);                      // begin from OFF
      await expect(eye(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("[data-privacy]")).toHaveCount(0);

      /* A WINDOW PROPERTY DOES NOT SURVIVE A DOCUMENT LOAD, so it is the test that the
         page was not reloaded — "one click, no reload, place kept". */
      await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
      await press(page);
      await expect(eye(page)).toHaveAttribute("aria-pressed", "true");
      await expect(eye(page)).toHaveAccessibleName("Privacy mode is on");
      await expect(page.locator("[data-privacy]")).toHaveCount(1);
      const mask = await page.locator('[data-privacy] [data-slot="money"]').first()
        .evaluate((m) => ({ color: getComputedStyle(m).color,
          image: getComputedStyle(m.querySelector('[data-slot="money-mask"]')!, "::after").backgroundImage }));
      expect(mask, "the first amount is not masked after the click")
        .toEqual({ color: "rgba(0, 0, 0, 0)", image: expect.stringContaining("radial-gradient") });
      expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept),
        "the page reloaded").toBe(1);

      await page.reload();
      await expect(eye(page)).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("[data-privacy]")).toHaveCount(1);

      // And back off, as quick, with the amounts readable again.
      await press(page);
      await expect(eye(page)).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator("[data-privacy]")).toHaveCount(0);
      await page.reload();
      await expect(eye(page)).toHaveAttribute("aria-pressed", "false");
    } finally {
      await page.goto("/");
      if ((await eye(page).getAttribute("aria-pressed")) === "true" !== start) await press(page);
    }
  });
});

test.describe("goals", () => {
  /* A MARKER PER READING, DRIVEN OFF `GOALS_NAV`. The suite demands one: a reading
     added to the list without something asserting it renders is a reading that can
     be broken for a release. `data-reading` is rendered by the view on a wrapper
     that takes no part in layout, and it is the same on an empty database and a
     populated one — both states of both readings are drawn inside it — so nothing
     here needs to skip on `no-data`. The page contract for each reading, on each
     state, is `retirement.test.tsx` and `goals.test.tsx`'s, where both states can be
     arranged; a browser can only see the one the database is in. */
  for (const item of GOALS_NAV.items) {
    test(`the ${item.label} tab mounts at its route and marks itself`, async ({ page }) => {
      await page.goto(subHref(GOALS_NAV, item.key));
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator(`[data-reading="${item.key}"]`)).toHaveCount(1);
      /* AND NOT THE OTHER ONE: the tab is chosen by the route. */
      for (const other of GOALS_NAV.items.filter((o) => o.key !== item.key)) {
        await expect(page.locator(`[data-reading="${other.key}"]`)).toHaveCount(0);
      }
      const tabs = page.getByRole("navigation", { name: "Goals readings" });
      await expect(tabs.getByRole("link", { name: item.label, exact: true }))
        .toHaveAttribute("aria-current", "page");
      /* THE RAIL DRAWS NO GOALS SUBMENU, and nothing is called Targets. */
      await expect(rail(page).getByRole("link", { name: "Retirement", exact: true })).toHaveCount(0);
      await expect(page.locator("main")).not.toContainText(/\bTargets\b/);
    });
  }

  test("an old Goals ?view= or #hash link lands on the matching route", async ({ page }) => {
    await page.goto("/goals?view=retirement");
    await expect(page).toHaveURL(/\/goals\/retirement$/);
    await page.goto("/goals?view=goals");
    await expect(page).toHaveURL(/\/goals$/);
    await gotoBookmark(page, "/goals#retirement");
    await page.waitForURL(/\/goals\/retirement$/);
  });

  test("Retirement says its provision is already inside net worth", async ({ page }) => {
    await page.goto("/goals/retirement");
    await page.waitForLoadState("domcontentloaded");
    /* THE EMPTY STATE CARRIES NO FIGURE TO QUALIFY, and so no such sentence. */
    test.skip(await page.locator('[data-slot="no-data"]').count() > 0,
      "no pension recorded or held — nothing for the sentence to qualify");
    await expect(page.locator("main")).toContainText(/already inside your net worth|already counted in net worth/);
  });
});

test.describe("cashflow", () => {
  test("the month is in the URL, so it survives a reload and the back button", async ({ page }) => {
    /* It was `useState` over all 57 months serialised into the page. A month was
       therefore not a link, a reload lost it, and Back left the page entirely.
       The same rule the transactions filter follows. */
    await page.goto("/cashflow");
    await page.waitForLoadState("domcontentloaded");
    /* NO TRANSACTIONS MEANS NO MONTHS, so there is nothing to step between and
       the route is its empty state. This FAILED in CI rather than skipping —
       CI builds an empty database on purpose — which reported a working feature
       as broken. Same reading `/portfolio` already gets: an absent picker says
       nothing about whether a month survives a reload. */
    test.skip(await page.locator('[data-slot="no-data"]').count() > 0,
      "no transactions imported — cashflow has no months to step between");

    /* `textContent`, not `innerText`. The hero label is uppercased in CSS, so
       `innerText` returns "NET INCOME · JULY 2026" while `toHaveText` compares
       against the DOM's "Net income · July 2026" — mixing the two fails a test
       whose subject is working perfectly. */
    const h1 = page.locator("h1");
    const first = await h1.textContent();

    await page.getByRole("button", { name: /previous month/i }).click();
    await expect(page).toHaveURL(/\/cashflow\?month=\d{4}-\d{2}/);
    await expect(h1, "stepping back a month changed the URL but not the figure")
      .not.toHaveText(first!);
    const second = await h1.textContent();

    await page.reload();
    await expect(h1, "a reload lost the month").toHaveText(second!);

    await page.goBack();
    await expect(h1, "back did not return to the month before").toHaveText(first!);
  });

  test("a hand-edited month lands on a real one rather than an empty page", async ({ page }) => {
    await page.goto("/cashflow?month=1999-99");
    await page.waitForLoadState("domcontentloaded");
    /* THE CLAIM IS "LANDS ON A REAL MONTH", WHICH NEEDS A REAL MONTH TO EXIST.
       With none, the honest answer to `?month=1999-99` is the empty state, and
       that is now a proper page with its own figure rather than the blank shell
       this test was written against — so the skip is the assertion holding, not
       being weakened. */
    test.skip(await page.locator('[data-slot="no-data"]').count() > 0,
      "no transactions imported — there is no real month to fall back to");

    await expect(page.locator("h1")).toContainText("Net income");
    // The figure is present, not a blank shell.
    await expect(page.locator('[data-slot="page-hero"]')).toContainText("€");
  });
});

/* ---------------------------------------------------------------------------
   THE SECTION RAIL, and the breakpoint it collapses at.

   Two sections answer several unrelated questions each, and both had grown their
   own second-level navigation to cope — Portfolio a segmented switcher inside its
   content column, Settings a nine-item list inside its own. The rail is that idea
   in the frame, once.

   WHAT IS WORTH ASSERTING HERE IS THE WIDTH, and it is the reason this block
   exists rather than a screenshot. A rail is width taken off the widest table in
   the app, and the widest table in the app is on the first page that has a rail.
   The breakpoint was derived from measuring it, so these tests re-measure rather
   than trusting the number: `FRAME` is imported, never repeated.
--------------------------------------------------------------------------- */
test.describe("the section rail", () => {
  /* NO LONGER @responsive (#110). Below `sm` there is no sidebar to assert on: its strip
     became the bottom bar, whose own claims are in § the phone's bottom bar. */
  test("THE RAIL IS ON EVERY ROUTE, and no route shows a submenu in it", async ({ page }) => {
    /* THE PREVIOUS VERSION RENDERED IT ON TWO ROUTES OF ELEVEN, only where the
       section had readings — so the frame appeared and vanished as the reader moved
       and the home page had no navigation in it at all. Asserted over the whole list
       rather than a sample, because "on every route" is the claim.

       AND NO SUBMENU WHERE THERE ARE NO READINGS. Nine sections answer one question,
       and a submenu with one entry under them would be the furniture this rail is
       meant to remove. */
    // `/goals` left this list when it gained a Retirement reading (khipu-private#60); its
    // rail is asserted with the other multi-reading sections above.
    for (const path of ["/", "/transactions", "/networth", "/insights"]) {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");
      const box = rail(page);
      await expect(box, `${path} has no rail`).toBeVisible();
      await expect(box.getByRole("link", { name: "Overview", exact: true })).toBeVisible();
      /* SETTINGS IS BEHIND THE AVATAR AT THE RAIL'S FOOT (#102), not a row: the rail
         lists places that show money. The avatar is in the rail, on every route. */
      await expect(box.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
      // Page-wide, not `box`: a phone's rail is a strip with no foot, so its avatar is in the bar.
      await expect(page.getByRole("button", { name: /account menu/i })).toBeVisible();
      // Only the section is marked: no reading, so nothing else to mark.
      const marked = await box.locator('[aria-current="page"]').count();
      expect(marked, `${path} marks ${marked} rows`).toBe(1);
    }
  });

  /* ONE TEST PER ROUTE, like the sweeps above: forty routes in one test ran 14.2s of the 15s
     budget alone and timed out whenever the rest of the suite wanted the same server. */
  // `/privacy` is outside the frame and has no rail.
  for (const path of PAGES.filter((p) => p !== "/privacy")) test(`THE SIDEBAR CONTAINS NO SUBMENU ON ${path}`, async ({ page }) => {
    /* ADR-0030 built (khipu-private#415). Walked over `PAGES`, which holds every tab route as
       well as every bare one, so a section that regrows a chevron or a nested
       reading list fails on its own route. Two things are asserted, because a
       submenu is either a disclosure control or a second row marked current:
       the only `aria-expanded` buttons in the rail are the collapse toggle and the avatar menu, and at
       most one row is marked. */
    await page.goto(path);
    await page.waitForLoadState("domcontentloaded");
    const box = rail(page);
    await expect(box, `${path} has no rail`).toBeVisible();
    /* THE AVATAR MENU IS NOT A SECTION SUBMENU (#102, ADR-0038): it sits at the rail's foot
       and opens Account and Settings, the two doors that are not places showing money. It is
       told apart by what it IS (a `menu` popup named "... account menu"), not by being the
       only other button, so a section row that grows a disclosure still fails here. */
    const toggles = await box.locator("button[aria-expanded]").evaluateAll(
      (els) => els.map((e) => ({ label: e.getAttribute("aria-label") ?? "", popup: e.getAttribute("aria-haspopup") })),
    );
    const isAvatarMenu = (t: { label: string; popup: string | null }) =>
      t.popup === "menu" && /account menu$/i.test(t.label);
    expect(toggles.filter((t) => !/sidebar/i.test(t.label) && !isAvatarMenu(t)).map((t) => t.label),
      `${path}: the rail has a disclosure control other than the collapse toggle and the avatar menu`).toEqual([]);
    expect(await box.locator(".rail-sub").count(), `${path}: the rail has a submenu`).toBe(0);
    const marked = await box.locator('[aria-current="page"]').count();
    expect(marked, `${path}: the rail marks ${marked} rows`).toBeLessThanOrEqual(1);
  });

  /* -------------------------------------------------------------------------
     THE TWO WIDTH TESTS SET `data-rail` THEMSELVES, and the division of labour is
     deliberate rather than a shortcut.

     What each one asserts is the STYLESHEET's answer to a given rail state — that
     `auto` collapses at the measured breakpoint, and that collapsing is what
     returns the width to the widest table. The state is the input to that question,
     so writing it here is writing the input. The other half — that the profile's
     stored state becomes this attribute, and survives a visit — is asserted by the
     `@mutates` test below, which presses the real control.

     Split that way because the alternative made these depend on the database: read
     the state instead of setting it and the pair goes red the day somebody presses
     the toggle, on a claim that has nothing to do with what they pressed.
  ------------------------------------------------------------------------- */
  const setRail = (page: Page, state: "auto" | "open" | "icon") =>
    page.evaluate((s) => document.querySelector("[data-rail]")!.setAttribute("data-rail", s), state);

  /** The widest table's scroll container, and whether it is clipping. */
  const widestTable = (page: Page) => page.evaluate(() => {
    const boxes = [...document.querySelectorAll('[data-slot="card"] .overflow-x-auto')]
      .filter((b) => b.querySelector("table"))
      .map((b) => ({ scroll: b.scrollWidth, client: b.clientWidth }));
    return boxes.sort((a, b) => b.scroll - a.scroll)[0] ?? null;
  });

  test("AN UNTOUCHED RAIL COLLAPSES AT THE MEASURED BREAKPOINT, and the measurement is exact", async ({ page }) => {
    /* AT `FRAME.breakpoint` THE WIDEST TABLE HAS EXACTLY NOTHING TO SPARE. That is
       what makes the number a derivation rather than a preference: it is
       `widestTable + contentChrome + railOpen`, so at that width an open rail and an
       intact returns matrix fit, and one pixel narrower they do not. Asserting the
       equality — not merely "it does not scroll" — is what would catch the matrix
       growing a sixteenth column, which no visual check would. */
    await page.setViewportSize({ width: FRAME.breakpoint, height: 900 });
    await page.goto("/portfolio/months");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Monthly returns|No return history yet|No holdings yet/);
    await setRail(page, "auto");

    await expect(rail(page), "at the breakpoint an untouched rail is open")
      .toHaveCSS("width", `${FRAME.railOpen}px`);

    const fits = await widestTable(page);
    test.skip(!fits, "no trade history imported — no matrix to measure against");
    expect(fits!.scroll,
      "the widest table no longer fits beside an open rail at the breakpoint the "
      + "breakpoint was derived from — re-measure it")
      .toBeLessThanOrEqual(fits!.client);

    /* One pixel narrower, and the default applies.

       A RETRYING ASSERTION, NOT A READ. `setViewportSize` resolves before the media
       query has been re-evaluated and painted, so reading the width immediately
       measured the rail it used to be — 240px, one pixel below the breakpoint, which
       fails exactly like a broken breakpoint. `toHaveCSS` polls; a fixed sleep would
       trade one flake for a slower one. */
    await page.setViewportSize({ width: FRAME.breakpoint - 1, height: 900 });
    await expect(rail(page), "one pixel below the breakpoint an untouched rail is icons")
      .toHaveCSS("width", `${FRAME.railIcon}px`);
  });

  test("AND COLLAPSING IS WHAT RETURNS THE WIDTH — measured both ways at one viewport", async ({ page }) => {
    /* THE CLAIM IS CAUSAL, so it is measured against its counterfactual rather than
       asserted from the collapsed side alone: the matrix fits here because the rail
       gave 184px back, and the same page at the same viewport with the rail open
       clips. Below the breakpoint by design — this is the width a reader who opened
       the rail deliberately would be spending it at. */
    const viewport = FRAME.breakpoint - FRAME.railOpen + FRAME.railIcon;
    await page.setViewportSize({ width: viewport, height: 900 });
    await page.goto("/portfolio/months");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Monthly returns|No return history yet|No holdings yet/);

    await setRail(page, "icon");
    const collapsed = await widestTable(page);
    test.skip(!collapsed, "no trade history imported — no matrix to measure");
    expect(collapsed!.scroll,
      `a collapsed rail does not leave room for the widest table at ${viewport}px, `
      + "which is the width it was sized to make fit")
      .toBeLessThanOrEqual(collapsed!.client);

    await setRail(page, "open");
    const open = await widestTable(page);
    expect(open!.client, "opening the rail did not narrow the content column")
      .toBe(collapsed!.client - (FRAME.railOpen - FRAME.railIcon));
    expect(open!.scroll,
      `an open rail at ${viewport}px does NOT clip the widest table, so the `
      + "breakpoint is costing readers a rail for nothing — re-derive it")
      .toBeGreaterThan(open!.client);
  });

  test("the choice survives a reload, and the breakpoint stops deciding @mutates", async ({ page }) => {
    /* @mutates BECAUSE IT WRITES THE PROFILE, which is the whole feature: the rail
       is a preference, so it follows the account rather than the browser.

       IT CANNOT PUT `auto` BACK, and that is not sloppiness — pressing the toggle
       spends `auto` for a reader too, which is the point of the third state. What it
       restores is the rail the reader would SEE: `auto` and `open` render
       identically at this viewport, so the frame is left as it was found even though
       the stored value is now an answer rather than a default. */
    await page.setViewportSize({ width: FRAME.breakpoint, height: 900 });
    await page.goto("/portfolio");
    await page.waitForLoadState("domcontentloaded");

    const frame = page.locator("[data-rail]");
    const collapse = page.getByRole("button", { name: /Collapse the sidebar/ });
    const expand = page.getByRole("button", { name: /Expand the sidebar/ });
    const before = await frame.getAttribute("data-rail");
    expect(before, "the rail is missing on a route that has one").not.toBe("none");

    try {
      await collapse.click();
      await expect(frame).toHaveAttribute("data-rail", "icon");

      /* THE RELOAD IS THE ACCEPTANCE CRITERION VERBATIM. The click moves the rail on
         the client and the write is deliberately not awaited, so the only thing that
         proves it was recorded is a fresh SERVER render — which is also where a
         patch that clobbered the rest of the preferences would show up. */
      await page.reload();
      await page.waitForLoadState("domcontentloaded");
      await expect(frame).toHaveAttribute("data-rail", "icon");

      /* AND `icon` HOLDS BELOW THE BREAKPOINT AND ABOVE IT, because it is an answer
         rather than a default — the state `auto` would have had at this width is the
         opposite one. */
      await expect(rail(page))
        .toHaveCSS("width", `${FRAME.railIcon}px`);
    } finally {
      await expand.click();
      await expect(frame).toHaveAttribute("data-rail", "open");
      await page.reload();
      await page.waitForLoadState("domcontentloaded");
      // What the reader sees is what they saw: `auto` is open at this width too.
      await expect(rail(page))
        .toHaveCSS("width", `${FRAME.railOpen}px`);
    }
  });

  test("nothing was added to the trailing cluster", async ({ page }) => {
    /* docs/concepts/design.md §4: one avatar, and "the moment a second thing lands there it
       becomes a growth surface." Plum's has rotted into three items and an upgrade
       pill, and the competitor whose sidebar prompted this carries a signup
       call-to-action, a badged notification count and a billing tier.

       BY NAME, NOT BY COUNT, and the first version of this was a count — which was
       useless twice over: two of these render conditionally, so any cap loose enough
       to pass had room in it for a fourth control nobody asked for. A whitelist has
       no such slack. The rail's toggle is the one control this change introduced and
       the bar is where it would have been easiest to put it, so it is named
       explicitly on both sides. */
    await page.goto("/portfolio");
    await page.waitForLoadState("domcontentloaded");

    const actions = page.locator('[data-slot="app-bar-actions"]');
    await expect(actions).toHaveCount(1);

    /* Named by their accessible name, or by their text where they have no label —
       `JobStatus` is a readout whose label IS its text ("Synced", "Syncing…", a
       failure count), which is why one of these is not an `aria-label` pattern. */
    const ALLOWED = [
      /account menu/i,                       // the avatar
      /Toggle theme/i,
      /Privacy mode is (on|off)/i,           // the eye (khipu-private#376), beside the theme toggle
      /Sync connected sources and prices/i,  // the sync control
      /Import a statement/i,                 // its file-based twin — see below
      /^Sync(ed|ing)?\b|failed|interrupted/i,  // JobStatus, when it has something to say
    ];
    /* LINKS AS WELL AS BUTTONS, and the loophole was real rather than theoretical:
       this read `getByRole("button")` only, so an `<a>` could have landed in the
       cluster and passed forever — which is exactly what the Import affordance is.

       IT IS THE ONE CONTROL HERE THAT POINTS SOMEWHERE, against this bar's own rule
       that anything which points goes in the rail. The argument for the exception is
       in `app-bar.tsx` beside it: "fetch what is connected" and "bring in what I
       exported myself" are the same intent, five of seven Sources are the second
       kind, and that half sat three levels inside Settings while the first was one
       click from anywhere. The whitelist is what keeps this an exception rather than
       a precedent — docs/concepts/design.md §4: "the moment a second thing lands there it becomes
       a growth surface." */
    const names = await actions.getByRole("button").or(actions.getByRole("link")).evaluateAll(
      (els) => els.map((e) => e.getAttribute("aria-label") ?? e.textContent?.trim() ?? ""),
    );
    const unexpected = names.filter((n) => !ALLOWED.some((re) => re.test(n)));
    expect(unexpected,
      "something new is in the trailing cluster — see docs/concepts/design.md §4 before adding one")
      .toEqual([]);

    // And the rail's toggle is in the rail, which is the whole of the claim.
    await expect(actions.getByRole("button", { name: /the sidebar/ })).toHaveCount(0);
    await expect(rail(page)
      .getByRole("button", { name: /the sidebar/ })).toHaveCount(1);
  });

  test("the rail has the same hierarchy in both themes, and the current row is raised on the card in each", async ({ page }) => {
    /* Dark is separately stepped rather than an automatic inversion, so "it works in
       light" says nothing about it. What must MATCH is the structure — the same
       width, the same one marked reading, the same accent doing the marking. What
       must DIFFER is the accent's colour, because `--brand` is a different step per
       theme, and that difference is also what proves the theme actually changed.

       AN EARLIER VERSION OF THIS TEST PROVED NEITHER. It compared a computed
       `rgb(...)` against the raw `--brand` token, which can never match, and fell
       through to "the background is not transparent" — so a rail marked in any
       colour at all passed, and nothing checked that the second render was dark. */
    const shape = async () => {
      await page.goto("/portfolio/income");
      await page.waitForLoadState("domcontentloaded");
      return page.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="Sections"]')!;
        const marked = nav.querySelectorAll('[aria-current="page"]');
        const raised = marked[0] as HTMLElement | undefined;
        /* The token resolved through a probe, so the comparison is rgb against rgb.
           Reading `--card` gives "#fffdf9"; `backgroundColor` gives "rgb(255, 253,
           249)". They describe one colour and never compare equal as strings. */
        const probe = document.createElement("span");
        probe.style.color = "var(--card)";
        document.body.append(probe);
        const card = getComputedStyle(probe).color;
        probe.remove();
        return {
          dark: document.documentElement.classList.contains("dark"),
          structure: {
            width: Math.round(nav.getBoundingClientRect().width),
            links: nav.querySelectorAll("a").length,
            marked: marked.length,
          },
          raised: raised ? getComputedStyle(raised).backgroundColor : null,
          sidebar: getComputedStyle(nav).backgroundColor,
          card,
        };
      });
    };

    /* THE THEME IS RESOLVED ON THE SERVER FROM A COOKIE, so setting the cookie is
       what switches the rendered class — and a cookie needs an origin, which means
       arriving somewhere first.

       AND `localStorage` HAS TO GO WITH IT, which cost a debugging detour. `useTheme`
       syncs on mount from localStorage FIRST and writes the cookie back, so after one
       render in light the stored value outranks a dark cookie set afterwards and the
       second measurement was of the first theme again — the assertion below that the
       theme actually changed is what caught it. */
    await page.goto("/portfolio/income");
    const origin = new URL(page.url()).origin;
    const setTheme = async (value: "light" | "dark") => {
      await page.evaluate(() => localStorage.clear());
      await page.context().clearCookies();
      await page.context().addCookies([{ name: "khipu-theme", value, url: origin }]);
    };

    await setTheme("light");
    const light = await shape();
    await setTheme("dark");
    const dark = await shape();

    // The theme really changed, which the rest of this only means something after.
    expect(light.dark).toBe(false);
    expect(dark.dark).toBe(true);

    expect(dark.structure).toEqual(light.structure);
    /* ONE MARK: Portfolio is tabs now (khipu-private#410), so the rail marks the section and
       there is no marked reading under it. */
    expect(light.structure.marked).toBe(1);

    // The mark IS the card surface, in each theme's own step of it, and the sidebar
    // sits on a different step, which is what makes the row raised rather than flat.
    expect(light.raised).toBe(light.card);
    expect(dark.raised).toBe(dark.card);
    expect(dark.raised).not.toBe(light.raised);
    expect(light.sidebar).not.toBe(light.card);
    expect(dark.sidebar).not.toBe(dark.card);
  });
});

/* ---------------------------------------------------------------------------
   THE TWO HONESTY SURFACES: a stamp that speaks at complete coverage, and a
   sentence that speaks when there is nothing to say.

   BOTH EXIST TO CLOSE THE SAME ASYMMETRY. The app warned when something was wrong
   and said nothing when it was not, so "no warning" and "not checked" looked
   identical — and a reader cannot tell those apart, which quietly costs every clean
   figure some of the trust it has earned.
--------------------------------------------------------------------------- */
test.describe("the coverage stamp", () => {
  /* THE THREE SURFACES ARE NAMED, not sampled, because the ticket names them: the
     value chart, the monthly matrix, and the overview's copy of the value chart. A
     stamp on two of the three would say the third had not been checked. */
  /* `absent` IS WHAT THE PAGE SAYS WHEN IT HAS NO CURVE, and it is separate from
     `settle` on purpose. The first version of these tests skipped when the STAMP was
     not visible, which is the "skip that lies" this file documents above `settled`:
     deleting a stamp turned the test that guards it green-by-skipping. Verified by
     deleting one. The skip now depends on the DATA, so a missing stamp on a page that
     has a curve is a failure. */
  const SURFACES = [
    { path: "/portfolio/returns", of: "the value chart",
      settle: /Time-weighted return|No return history yet|No holdings yet/,
      absent: /No return history yet|No holdings yet/ },
    { path: "/portfolio/months", of: "the monthly matrix",
      settle: /Monthly returns|No return history yet|No holdings yet|No finished month yet/,
      absent: /No return history yet|No holdings yet|No finished month yet/ },
    /* The overview's copy of the value chart left with the net-worth hero it
       explained (the overview leads with the health score); Portfolio's, above,
       is the one that remains and the one stamped. */
  ];

  for (const s of SURFACES) {
    test(`${s.of} says what it was built from @responsive`, async ({ page }) => {
      await page.goto(s.path);
      await page.waitForLoadState("domcontentloaded");
      await settled(page, s.settle);

      const nothing = await page.getByText(s.absent).first().isVisible().catch(() => false);
      test.skip(nothing || await nothingRecorded(page),
        "no trade history imported — there is no curve to stamp");

      const stamp = page.locator('[data-slot="stamp"]').first();
      await expect(stamp, `${s.of} has no coverage stamp`).toBeVisible();

      const text = (await stamp.innerText()).replace(/\s+/g, " ");

      /* IT NEVER FALLS SILENT, which is the whole claim and the reason this asserts
         a DISJUNCTION rather than one sentence. On a lived-in database every day can carry a
         holding without a price, so the clean branch is
         unreachable here; that it exists and is correct is asserted against literal
         arrays in `coverage.test.ts`. What a browser can prove is that one of the
         two is always said. */
      expect(text, `${s.of} stamped nothing about its coverage`)
        .toMatch(/every holding priced on every one of them|had a holding without a price/);

      // It names what it covers and how much of it, so the figure has a scope.
      expect(text, `${s.of} does not say how much it covers`)
        .toMatch(/Built from [\d,]+ (days|years|months)/);
      // And when it names a period, it names the end of it — a stale figure must
      // not read as a current one.
      expect(text, `${s.of} does not say as of when`).toMatch(/ to /);
    });
  }

  test("the existing warning still names what is missing — the stamp removed nothing", async ({ page }) => {
    /* The stamp is small print and the callout interrupts. Where coverage is
       incomplete BOTH appear: the ticket adds the constant case and takes nothing
       away, and a stamp that had replaced the warning would be a downgrade wearing
       the ticket's title. */
    await page.goto("/portfolio/returns");
    await page.waitForLoadState("domcontentloaded");
    await settled(page, /Time-weighted return|No return history yet|No holdings yet/);

    const nothing = await page.getByText(/No return history yet/).first()
      .isVisible().catch(() => false);
    test.skip(nothing || await nothingRecorded(page),
      "no trade history imported — there is no curve to stamp");
    const stamp = page.locator('[data-slot="stamp"]').first();
    await expect(stamp).toBeVisible();
    const incomplete = /had a holding without a price/.test(await stamp.innerText());
    test.skip(!incomplete, "this database's curve is whole — nothing for the callout to say");

    await expect(page.getByText("What this curve leaves out")).toBeVisible();
  });
});

test.describe("the attention banner", () => {
  test("what needs you is cards under the money flow, and the score card carries none of it @responsive", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    /* SETTLE BEFORE DECIDING WHICH PAGE THIS IS: on an empty database the route
       shows getting-started, and asking it for a banner fails for a reason that is
       not a bug. The marker matches every outcome the route can reach. */
    await settled(page, /Nothing here yet|worth your attention|Nothing pressing|Nothing needs you/);
    const empty = await page.getByText("Nothing here yet").isVisible().catch(() => false);
    test.skip(empty, "no transactions imported — the overview shows getting-started");

    /* THE OWNER'S CALL (October 2026): the verdict sentence and the sync notice in
       the score card were "way too verbose"; both are cards in the banner now. */
    await expect(page.locator('[data-slot="hero-card"] [data-slot="verdict"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="hero-card"] [data-slot="callout"]')).toHaveCount(0);

    await settleLayout(page);
    const placed = await page.evaluate(() => {
      const flow = document.querySelector('[data-slot="hero-card"]');
      const cards = [...document.querySelectorAll('[data-slot="attention"] a[data-card]')];
      const top = (el: Element) => Math.round(el.getBoundingClientRect().top + window.scrollY);
      return { flowTop: flow ? top(flow) : -1, cardTops: cards.map(top), count: cards.length };
    });
    expect(placed.count, "a banner holds at most four cards").toBeLessThanOrEqual(4);
    for (const t of placed.cardTops) {
      expect(t, "a card sits above the score card and money flow it follows").toBeGreaterThan(placed.flowTop);
    }
  });
});

/* ---------------------------------------------------------------------------
   THE PUBLIC API'S FRONT DOOR, in a production build. khipu-private#239.

   The unit suite proves the dispatcher against the spec in-process. What it
   cannot see is the BUILD: that the spec file shipped, that Next routes
   `/api/docs` to its own handler and not the catch-all, and that the reference
   actually renders under its Content-Security-Policy — a page can pass every
   header assertion and still be blank because the CSP blocked the renderer.
   "With Auth0 configured" is the proxy test's job (this server runs without it).
--------------------------------------------------------------------------- */
test.describe("the public API", () => {
  test("GET /api is the root document", async ({ request }) => {
    const res = await request.get("/api");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/json");
    const body = await res.json();
    expect(body.links.map((l: { rel: string }) => l.rel)).toEqual(["self", "docs", "spec"]);
  });

  test("GET /api/openapi.yaml is the contract", async ({ request }) => {
    const res = await request.get("/api/openapi.yaml");
    expect(res.status()).toBe(200);
    expect(await res.text()).toContain("openapi: 3.1.0");
  });

  test("an unknown path under /api is Problem JSON, not the app's HTML 404", async ({ request }) => {
    const res = await request.get("/api/no-such-thing");
    expect(res.status()).toBe(404);
    expect(res.headers()["content-type"]).toContain("application/problem+json");
    expect((await res.json()).type).toBe("https://khipu.money/problems/not-found");
  });

  test("/api/docs renders the reference with no console errors and no request to another origin", async ({ page, baseURL }) => {
    const problems: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    const foreign: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith(baseURL!) && !r.url().startsWith("blob:") && !r.url().startsWith("data:")) foreign.push(r.url());
    });
    await page.goto("/api/docs", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /Khipu API/ }).first()).toBeVisible({ timeout: 10_000 });
    expect(problems, "the reference logged errors (a CSP violation reads like this)").toEqual([]);
    expect(foreign, "the reference reached for another origin").toEqual([]);
  });
});

test.describe("first run", () => {
  /* ONE INVARIANT THAT HOLDS ON ANY STORE, EMPTY OR POPULATED: setup UI exists
     only while a step is undone. A completed setup draws none (khipu-private#421), so whatever
     this database says, the page never shows a setup section whose count is
     already full. The empty store takes the guided branch (a rail, a current
     step and its reason); a populated one either shows the compact strip with
     work left, or nothing at all. */
  test("setup UI appears only while a step is undone, and a guided one has a rail", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");
    // The route streams: wait for its hero before asking what else is on it.
    await page.locator('[data-slot="hero-value"]').first().waitFor();
    const setup = page.locator('[data-slot="setup"]');
    if ((await setup.count()) === 0) {
      await expect(page.getByRole("progressbar", { name: "Setup progress" })).toHaveCount(0);
      return;
    }
    const empty = await page.getByText("Nothing here yet").isVisible().catch(() => false);
    if (empty) {
      const bar = page.getByRole("progressbar", { name: "Setup progress" });
      await expect(bar).toBeVisible();
      const now = Number(await bar.getAttribute("aria-valuenow"));
      const max = Number(await bar.getAttribute("aria-valuemax"));
      expect(now).toBeLessThan(max);
      await expect(setup.locator('[aria-current="step"]')).toHaveCount(1);
    } else {
      const m = (await setup.textContent())?.match(/(\d+) of (\d+) done/);
      expect(m, "the compact strip says how far along it is").not.toBeNull();
      expect(Number(m![1])).toBeLessThan(Number(m![2]));
    }
  });
});

/* ---------------------------------------------------------------------------
   THE PHONE'S BOTTOM BAR (#110, ADR-0038).

   WHAT IS HERE AND NOT IN `bottom-bar.test.ts` / `bottom-bar-frame.test.tsx`: the
   claims that need a laid-out page at 412px. That the table has every destination
   within two taps, and what a sheet's markup says, are asserted on data and on
   rendered props. These are the rest: that the bar is there and the sidebar is not,
   that two taps really do arrive, that the last row of a page is not under the bar,
   and that the keyboard can get in and out of a sheet.

   `@responsive`, so they run on the Pixel 7 project; each is skipped on desktop
   where it has nothing to say, except the first, which says the reverse. THESE WERE
   WRITTEN WITHOUT BEING RUN (the redesign's tickets do not run Playwright; it runs once
   on the integration branch), so a selector that is wrong fails there first.

   ONE TEST PER DESTINATION for the two-tap walk, for the reason the section sweeps
   above record: eleven navigations in one test is a sum, and it was the slowest thing
   in the suite the last time a sweep was written that way.
--------------------------------------------------------------------------- */
test.describe("the phone's bottom bar", () => {
  test("THE PHONE HAS THE BAR AND NO SIDEBAR, AND A WIDE SCREEN THE REVERSE @responsive", async ({ page }) => {
    await page.goto("/transactions");
    await page.waitForLoadState("domcontentloaded");
    if (onPhone(page)) {
      await expect(destinations(page)).toBeVisible();
      await expect(rail(page)).toHaveCount(0);
      // Five cells: Overview, one per group, Insights. The sheet is closed, so no row is drawn yet.
      await expect(destinations(page).locator("li")).toHaveCount(NAV_GROUPS.length + 2);
      await expect(destinations(page).getByRole("link")).toHaveCount(2);
      await expect(destinations(page).getByRole("button")).toHaveCount(NAV_GROUPS.length);
    } else {
      await expect(rail(page)).toBeVisible();
      await expect(destinations(page)).toHaveCount(0);
      /* THE TOP BAR'S SOURCES LINK IS PHONE-ONLY BY `sm:hidden`: it is in the DOM and is
         `display: none`, which takes it out of view and the accessibility tree. A wide screen
         has Sources as a row in the rail, so the claim is that it is hidden, not absent. */
      await expect(page.locator('[data-slot="sources-status"]')).toBeHidden();
    }
  });

  // EVERY SECTION: THE GROUP, THEN THE SECTION. `/insights` is a cheap page that carries the bar.
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      test(`${item.label} is two taps away @responsive`, async ({ page }) => {
        test.skip(!onPhone(page), "the sidebar is one click on a wide screen");
        await page.goto("/insights");
        await page.getByRole("button", { name: group.label, exact: true }).click();                    // tap 1
        const sheet = destinations(page).getByRole("group", { name: `${group.label} sections` });
        await expect(sheet).toBeVisible();
        await sheet.getByRole("link", { name: item.label, exact: true }).click();         // tap 2
        await page.waitForURL(new RegExp(`${item.href}(/|$)`));
        // Following a link closes the sheet, rather than leaving it over the page it opened.
        await expect(destinations(page).getByRole("group")).toHaveCount(0);
      });
    }
  }

  test("OVERVIEW AND INSIGHTS ARE ONE TAP @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "the sidebar is one click on a wide screen");
    await page.goto("/transactions");
    await destinations(page).getByRole("link", { name: INSIGHTS.label, exact: true }).click();
    await page.waitForURL(/\/insights$/);
    await expect(destinations(page).getByRole("link", { name: INSIGHTS.label, exact: true }))
      .toHaveAttribute("aria-current", "page");
    await destinations(page).getByRole("link", { name: OVERVIEW.label, exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/");
  });

  test("SOURCES IS ONE TAP, IN THE TOP BAR, AND SAYS WHETHER THE DATA IS CURRENT @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "the sidebar's row carries this on a wide screen");
    await page.goto("/transactions");
    const link = page.locator('[data-slot="sources-status"]');
    await expect(link).toBeVisible();
    // The words come from `sourcesStatus`, and so from the count the sidebar and the Sources hero read.
    await expect(link).toHaveText(/^(Data current|\d+ stale|Sources)$/);
    await link.click();
    await page.waitForURL(/\/sources$/);
  });

  test("SETTINGS IS TWO TAPS, BEHIND THE AVATAR @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "the avatar is at the sidebar's foot on a wide screen");
    await page.goto("/insights");
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await page.waitForURL(/\/settings$/);
  });

  test("THE BAR COVERS NEITHER THE LAST ROW NOR THE SIDE OF THE PAGE @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "there is no bottom bar on a wide screen");
    await page.goto("/transactions");
    await page.waitForLoadState("domcontentloaded");
    /* SCROLL TO THE END, ONCE THE PAGE HAS STOPPED GROWING. `boundingBox` is viewport-relative, so
       the footer's y is only comparable with the bar's at the very bottom, and the table on this
       route fills in after `domcontentloaded`: the first version scrolled at once, measured the
       footer at page-y 2246 beside a bar at viewport-y 783 and failed on the timing, not on the
       bar. So wait for the height to be the same twice running, then scroll. */
    let last = -1;
    await expect.poll(async () => {
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      const settled = h === last;
      last = h;
      return settled;
    }, { intervals: [300] }).toBe(true);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const bar = await destinations(page).boundingBox();
    const foot = await page.locator("main footer").boundingBox();
    expect(bar, "the bar has no box").not.toBeNull();
    expect(foot, "the page has no footer to measure").not.toBeNull();
    // At the bottom of the page, the last thing on it ends above the top of the bar.
    expect(foot!.y + foot!.height, "the footer is under the bar").toBeLessThanOrEqual(bar!.y + 0.5);
    // Pinned to the foot of the viewport, the full width of it, and nothing scrolled sideways.
    const vh = page.viewportSize()!.height;
    expect(bar!.y + bar!.height).toBeCloseTo(vh, 0);
    expect(bar!.width).toBeCloseTo(page.viewportSize()!.width, 0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      "the page scrolls sideways").toBe(true);
  });

  test("EVERY CELL IS A THUMB-SIZED TARGET AND NONE IS CLIPPED @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "there is no bottom bar on a wide screen");
    await page.goto("/insights");
    const cells = destinations(page).locator("li > a, li > button");
    await expect(cells).toHaveCount(NAV_GROUPS.length + 2);
    for (const box of await cells.evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      const label = e.querySelector("span:last-child")!;
      return { name: (e.textContent || "").trim(), w: r.width, h: r.height, clipped: label.scrollWidth > label.clientWidth };
    }))) {
      expect(box.h, `${box.name} is ${box.h}px tall`).toBeGreaterThanOrEqual(44);
      expect(box.w, `${box.name} is ${box.w}px wide`).toBeGreaterThanOrEqual(44);
      expect(box.clipped, `${box.name}'s label is clipped`).toBe(false);
    }
  });

  test("A SHEET IS REACHABLE BY KEYBOARD, CLOSES ON ESCAPE AND TRAPS NOTHING @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "there is no bottom bar on a wide screen");
    await page.goto("/insights");
    const bar = destinations(page);
    const money = bar.getByRole("button", { name: NAV_GROUPS[0]!.label, exact: true });
    const wealth = bar.getByRole("button", { name: NAV_GROUPS[1]!.label, exact: true });

    // Open with the keyboard, and the first row is the next stop in tab order.
    await money.focus();
    await page.keyboard.press("Enter");
    await expect(money).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(bar.getByRole("group", { name: `${NAV_GROUPS[0]!.label} sections` }).getByRole("link").first())
      .toBeFocused();

    // Escape closes it and hands focus back to what opened it.
    await page.keyboard.press("Escape");
    await expect(money).toHaveAttribute("aria-expanded", "false");
    await expect(money).toBeFocused();

    // NOT A TRAP: reopen, then tab through the whole sheet and out of it, onto the next cell.
    await page.keyboard.press("Enter");
    const rows = NAV_GROUPS[0]!.items.length;
    for (let i = 0; i < rows + 1; i++) await page.keyboard.press("Tab");
    await expect(wealth).toBeFocused();
  });

  test("A SHEET CLOSES ON THE SCRIM, AND SWITCHES IN ONE TAP @responsive", async ({ page }) => {
    test.skip(!onPhone(page), "there is no bottom bar on a wide screen");
    await page.goto("/insights");
    const bar = destinations(page);
    await bar.getByRole("button", { name: NAV_GROUPS[0]!.label, exact: true }).click();
    // The bar stays tappable under the scrim, so the next group's sheet replaces the first.
    await bar.getByRole("button", { name: NAV_GROUPS[1]!.label, exact: true }).click();
    await expect(bar.getByRole("group")).toHaveCount(1);
    await expect(bar.getByRole("group", { name: `${NAV_GROUPS[1]!.label} sections` })).toBeVisible();
    await page.locator('[data-slot="bottom-bar-scrim"]').click({ position: { x: 20, y: 40 } });
    await expect(bar.getByRole("group")).toHaveCount(0);
  });
});

test.describe("the command palette", () => {
  /* #112. What the palette OFFERS is unit-tested on the table (`command-palette.test.ts`);
     these are the claims only a browser can check: the shortcut opens it from a page, the
     keyboard picks a row, the bar's control opens it on a phone, and the search row lands on
     the All tab's own filter. */
  const palette = (page: Page) => page.locator('[data-slot="command-palette"]');

  test("CTRL+K OPENS IT, A TYPED NAME AND ENTER GO THERE, AND ESCAPE CLOSES IT", async ({ page }) => {
    await page.goto("/budget");
    await page.waitForLoadState("domcontentloaded");
    await page.keyboard.press("Control+k");
    await expect(palette(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette(page)).toHaveCount(0);

    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: /Go to a page/ }).fill("rules");
    await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/transactions\/rules$/);
    await expect(palette(page)).toHaveCount(0);
  });

  test("THE BAR'S CONTROL OPENS IT ON EVERY WIDTH, AND THE SEARCH ROW LANDS ON THE ALL TAB'S FILTER @responsive", async ({ page }) => {
    await page.goto("/cashflow");
    await page.waitForLoadState("domcontentloaded");
    await page.locator('[data-slot="palette-trigger"]').click();
    await page.getByRole("combobox", { name: /Go to a page/ }).fill("zzqx");
    const rows = page.getByRole("option");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveText(/Search transactions for “zzqx”/);
    await rows.first().click();
    await expect(page).toHaveURL(/\/transactions\?q=zzqx$/);
  });
});

/* --- #160 --- */
/* ---------------------------------------------------------------------------
   WRAPPED'S SHARE SHEET, WHERE THE BROWSER CANNOT SHARE FILES (proposal § 11).

   Most desktops and Firefox have no `navigator.canShare({ files })`, so the sheet
   offers "Copy image" and "Download". This drives both against the server's PNG.

   IT WRAPS 2026 ONLY ON A THROWAWAY DATABASE. A wrap is a last sync of every
   Source and a snapshot that is never deleted (ADR-0042), so against the real
   database this test uses a year already wrapped and otherwise skips, saying why.
   CI's empty `.tmp/test.db` has no Sources, so its wrap is quick and syncs nothing.

   AND IT IS `@mutates`, so it runs only with RUN_MUTATING=1. It ran by default,
   because "it skips on the real database" looked like enough; but a wrap writes a
   snapshot that is never deleted, and the suite's rule is that a test that writes
   says so in its name, whatever database it expects to find.
--------------------------------------------------------------------------- */
const THROWAWAY_DB = (process.env.KHIPU_DB ?? "").startsWith(".tmp/");

test.describe("Wrapped share sheet", () => {
  test("without canShare, the sheet copies the image and downloads it, and offers no link @mutates", async ({ page, context }) => {
    test.setTimeout(45_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    /* The fallback path: this browser, like Firefox, cannot share files. */
    await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, "canShare", { value: undefined, configurable: true }); });
    await page.goto("/account/wrapped/2026");
    await page.waitForLoadState("domcontentloaded");

    const wrap = page.getByRole("button", { name: "Wrap 2026" });
    if (await wrap.isVisible()) {
      test.skip(!THROWAWAY_DB, "2026 is not wrapped, and wrapping syncs every Source: only on a throwaway database");
      await wrap.click();
      await expect(page.getByRole("tablist", { name: "Cards" })).toBeVisible({ timeout: 30_000 });
    }

    await page.getByRole("button", { name: "Pause" }).click();
    const share = page.locator('[data-slot="wrapped-share"]');

    /* The summary always has its animal to draw, so it always shares: the hand-off is
       tested there. A money card can have nothing to share (no income, no month with
       data, as on an empty database), and then it offers no Share at all. */
    await page.getByRole("tab", { name: /Your 2026, wrapped/ }).click();
    await share.click();
    const sheet = page.getByRole("dialog", { name: "Share your year" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Share…" })).toHaveCount(0);
    await expect(sheet.locator("a[href]")).toHaveCount(0);
    for (const unticked of ["Countries", "Top category", "Subscriptions", "Biggest and quietest month"]) {
      const box = sheet.getByRole("checkbox", { name: unticked });
      if (await box.count()) await expect(box).not.toBeChecked();
    }
    const preview = sheet.locator('[data-slot="share-preview"]');
    await expect(preview).toHaveAttribute("src", /[?&]card=summary(&|$)/);
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1080);

    await sheet.getByRole("button", { name: "Copy image" }).click();
    await expect(sheet.getByRole("status")).toHaveText("Image copied.");
    const types = await page.evaluate(async () => (await navigator.clipboard.read()).flatMap((i) => [...i.types]));
    expect(types).toContain("image/png");

    await sheet.getByRole("button", { name: "Post 1:1" }).click();
    const download = page.waitForEvent("download");
    await sheet.getByRole("button", { name: "Download" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("khipu-wrapped-2026-summary-square.png");
    const { readFile } = await import("node:fs/promises");
    const png = await readFile((await file.path())!);
    expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1080]);

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    /* The money card's sheet is its own, when it has anything to share. */
    await page.getByRole("tab", { name: /Money in, money out/ }).click();
    if (await share.isVisible()) {
      await share.click();
      const money = page.getByRole("dialog", { name: "Share this card" });
      await expect(money).toBeVisible();
      await expect(money.getByRole("checkbox", { name: "Top category" })).toHaveCount(0);
      await expect(money.locator('[data-slot="share-preview"]')).toHaveAttribute("src", /[?&]card=money(&|$)/);
      await page.keyboard.press("Escape");
    } else {
      await expect(share).toHaveAttribute("data-share-items", "");
    }
    /* A card that never shares, the merchant's, offers nothing. */
    const merchant = page.getByRole("tab", { name: /Where you went/ });
    if (await merchant.count()) {
      await merchant.first().click();
      await expect(share).toBeHidden();
    }
  });
});
/* --- end #160 --- */

/* --- #161 --- */
/* ---------------------------------------------------------------------------
   WRAPPED'S PLAYER, END TO END ON A WRAPPED YEAR (#161, proposal § 10).

   What a render test cannot see: the keys, a tap's position, a hold's length, the
   close back to Insights and the reduced-motion stylesheet all live in the
   browser. Tagged `@mutates` because a year with no story is wrapped first, and a
   wrapped year is never unwrapped (ADR-0042); like the share sheet's test it wraps
   only on a throwaway database and otherwise uses a year already wrapped.
--------------------------------------------------------------------------- */
test.describe("Wrapped player", () => {
  /** Open 2026's story, wrapping it first on a throwaway database. */
  const openStory = async (page: Page) => {
    await page.goto("/account/wrapped/2026");
    await page.waitForLoadState("domcontentloaded");
    const wrap = page.getByRole("button", { name: "Wrap 2026" });
    if (await wrap.isVisible()) {
      test.skip(!THROWAWAY_DB, "2026 is not wrapped, and wrapping syncs every Source: only on a throwaway database");
      await wrap.click();
    }
    await expect(page.getByRole("tablist", { name: "Cards" })).toBeVisible({ timeout: 30_000 });
    return page.getByRole("region", { name: /2026/ });
  };
  const current = (page: Page) => page.locator('[role="tab"][aria-selected="true"]');
  const live = (page: Page) => page.locator('.wr-story [aria-live="polite"]');

  test("keys, taps, a hold and the close button all do what they say @mutates", async ({ page }) => {
    test.setTimeout(60_000);
    const story = await openStory(page);
    const tabs = page.getByRole("tab");
    const n = await tabs.count();
    test.skip(n < 2, "a story of one card has nothing to step through");
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(current(page)).toHaveAttribute("aria-label", /^Card 1:/);

    /* KEYS. The arrows step, space plays and pauses, and the live region says where you are. */
    await story.focus();
    await page.keyboard.press("ArrowRight");
    await expect(current(page)).toHaveAttribute("aria-label", /^Card 2:/);
    await expect(live(page)).toHaveText(new RegExp(`^Card 2 of ${n}:`));
    await page.keyboard.press("ArrowLeft");
    await expect(current(page)).toHaveAttribute("aria-label", /^Card 1:/);
    await page.keyboard.press(" ");
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await page.keyboard.press(" ");
    await expect(page.getByRole("button", { name: "Play" })).toBeVisible();

    /* TAPS. The right of the story goes on, its left 30% goes back. */
    const box = (await story.boundingBox())!;
    const mid = box.y + box.height / 2;
    await page.mouse.click(box.x + box.width * 0.8, mid);
    await expect(current(page)).toHaveAttribute("aria-label", /^Card 2:/);
    await page.mouse.click(box.x + box.width * 0.1, mid);
    await expect(current(page)).toHaveAttribute("aria-label", /^Card 1:/);

    /* A HOLD PAUSES, AND ITS RELEASE IS NOT A TAP. Playing, the bar fills; held, it stops. */
    await page.getByRole("button", { name: "Play" }).click();
    const fill = current(page).locator("i");
    const width = () => fill.evaluate((el: HTMLElement) => parseFloat(el.style.width));
    await page.mouse.move(box.x + box.width * 0.8, mid);
    await page.mouse.down();
    await expect(story).toHaveAttribute("data-held", "");
    const held = await width();
    await page.waitForTimeout(600);
    expect(await width(), "a held story's bar does not move").toBe(held);
    await page.mouse.up();
    await expect(story).not.toHaveAttribute("data-held", "");
    await expect(current(page), "letting go of a hold stays on the card").toHaveAttribute("aria-label", /^Card 1:/);
    await expect.poll(width, { message: "released, it plays on" }).toBeGreaterThan(held);

    /* CLOSE. Escape and the close button both go back to Account's Wrapped tab (#172), which lists the year as wrapped. */
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/account\/wrapped$/);
    const listed = page.locator('[data-slot="wrapped-years"] a[href="/account/wrapped/2026"]');
    await expect(listed).toContainText("Wrapped");
    await listed.click();
    await page.getByRole("link", { name: "Close Wrapped" }).click();
    await expect(page).toHaveURL(/\/account\/wrapped$/);
  });

  test("with reduced motion nothing on a card animates; without it, something does @mutates", async ({ page }) => {
    test.setTimeout(45_000);
    const moving = () => page.locator('[data-slot="wrapped-card"]:not([hidden])').evaluate((card) =>
      [card, ...card.querySelectorAll("*")].filter((el) => getComputedStyle(el).animationName !== "none").length);
    await openStory(page);
    expect(await moving(), "the check has reach: the first card animates").toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("tablist", { name: "Cards" })).toBeVisible();
    expect(await moving(), "under reduced motion every element is still").toBe(0);
  });
});

/* THE OVERVIEW'S WRAPPED NOTICE STAYS DISMISSED (#161). Whether it shows is tested
   against the clock in `wrapped-release.test.ts`; this is the press and the reload. */
test("the Overview's Wrapped notice, once dismissed, stays dismissed @mutates", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("domcontentloaded");
  /* SETTLED FIRST: asked before the lead card was up, the notice read as absent and the test skipped. */
  await expect(page.locator('[data-slot="hero-card"]')).toBeVisible();
  const notice = page.locator('[data-slot="wrapped-notice"]');
  test.skip(!(await notice.isVisible()), "no Wrapped notice here: no year ready, already wrapped or dismissed, or nothing imported");
  test.skip(!THROWAWAY_DB, "dismissing writes a setting: only on a throwaway database");
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.locator('[data-slot="hero-card"]')).toBeVisible();
  await expect(page.locator('[data-slot="wrapped-notice"]')).toHaveCount(0);
});
/* --- end #161 --- */
