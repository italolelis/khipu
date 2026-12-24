import { test } from "@playwright/test";

/* ---------------------------------------------------------------------------
   Capture every surface, so it can be LOOKED AT.

   Not visual-regression tests — those tell you a page changed, never whether
   it is any good. These exist so a human (or an agent) can open the folder and
   make the judgements a DOM assertion cannot: is the hierarchy right, is
   anything cramped, does the eye land where the decision is.

   Both themes, both viewports, because the dark palette is separately stepped
   rather than an automatic inversion and has to be checked on its own terms.
--------------------------------------------------------------------------- */

const SHOTS = "tests/__screens__";

/* EVERY ROUTE, because the point of these is comparing screens to each other.
   This list had gone stale: it still clicked tab strips that became routes, so
   five of the seven captures were the overview with a failed click on top —
   which is why nothing in the folder showed that Subscriptions had a 26px
   headline and Transactions had none. A review tool that silently photographs
   the wrong page is worse than no review tool. */
const SURFACES: Array<{ name: string; path: string }> = [
  { name: "overview", path: "/" },
  { name: "insights", path: "/insights" },
  { name: "accounts", path: "/accounts" },
  { name: "cashflow", path: "/cashflow" },
  { name: "cashflow-trend", path: "/cashflow/trend" },
  { name: "cashflow-committed", path: "/cashflow/committed" },
  { name: "networth", path: "/networth" },
  { name: "portfolio", path: "/portfolio" },
  /* A VIEW BEHIND A QUERY PARAMETER IS A SURFACE. `/portfolio` captures
     Holdings and nothing else, so three of the four readings on this route have
     never been in the folder — which is the staleness the note above describes,
     arriving a second way. Crypto is the one with a layout of its own. */
  { name: "portfolio-crypto", path: "/portfolio/crypto" },
  { name: "budget", path: "/budget" },
  { name: "subscriptions", path: "/subscriptions" },
  { name: "transactions", path: "/transactions" },
  { name: "goals", path: "/goals" },
  { name: "property", path: "/property" },
  /* The one surface in the app whose hero is a COUNT rather than money, which is
     exactly the kind of thing this folder exists to let somebody judge: whether
     "12,400 units" at 46px reads as a quantity beside ten pages of euros, or
     whether it reads as a price with the symbol missing. */
  { name: "equity", path: "/equity" },
  /* The reading that has to say "if you stay" in words rather than in a total. */
  { name: "equity-employers", path: "/equity/employers" },
  /* THE GRANT RECORD, which is the surface this whole comparison was about: a
     list aggregates, a record reads. Id 2 is a grant on the real database — a
     hardcoded id in a folder of real balances is the same trade the rest of this
     file makes, and it captures nothing if the row is gone. */
  { name: "equity-grant", path: "/equity/2" },
  /* `/settings` IS PROVIDERS SINCE #116, and it still carries the BANK-CONNECTIONS SETUP
     CARD (#83): a card that is three steps with a copyable URL is exactly what page
     height and a phone width show up. Connections draws the same card inline. */
  { name: "settings", path: "/settings" },
  { name: "sources-connections", path: "/sources/connections" },
  { name: "sources-import", path: "/sources/import" },
];

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme });

    for (const s of SURFACES) {
      test(`${s.name}`, async ({ page }, testInfo) => {
        // Finish layout transitions before capturing; a rail photographed mid-slide
        // can cover the content and make a correctly masked page look broken.
        await page.emulateMedia({ reducedMotion: "reduce" });
        // The server resolves the theme from a cookie, so setting it is what
        // actually switches the rendered class.
        await page.context().addCookies([{
          name: "khipu-theme", value: theme, url: "http://localhost:3000",
        }]);

        await page.goto(s.path);
        await page.waitForLoadState("domcontentloaded");
        // Charts size themselves from measured width on first paint; capturing
        // before that settles gives a squashed, misleading picture.
        await page.waitForTimeout(400);

        await page.screenshot({
          path: `${SHOTS}/${testInfo.project.name}-${theme}-${s.name}.png`,
          fullPage: true,
          animations: "disabled",
        });
      });
    }
  });
}
