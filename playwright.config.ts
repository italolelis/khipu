import { defineConfig, devices } from "@playwright/test";
import { PREVIEW_ENV } from "./scripts/preview-env";

/* ---------------------------------------------------------------------------
   Fast by default.

   The suite used to take nearly four minutes, and almost none of it was the
   tests. Three causes, in order of size:

   1. IT RAN AGAINST THE DEV SERVER, which compiles each route on first request.
      Every cold route cost seconds, and parallel workers each paid it. Tests
      now run against a production build on their own port, so the app is
      already compiled and a page load is milliseconds.
   2. SCREENSHOTS WERE IN THE DEFAULT RUN. Fourteen full-page captures with a
      fixed settle delay, for a review tool nobody looks at on every run. They
      are their own command now.
   3. `networkidle` WAITS FOR 500ms OF SILENCE on every navigation, which is
      pure latency when the page is already interactive.

   `npm test` is the fast one. `npm run screens` is the visual pass.
--------------------------------------------------------------------------- */

const PORT = Number(process.env.PORT ?? 3100);
const BASE = process.env.BASE_URL ?? `http://localhost:${PORT}`;

/** Screenshots only run when asked for. */
const screensOnly = process.env.SCREENS === "1";

export default defineConfig({
  testDir: "./tests",
  testMatch: screensOnly ? /screens\.spec\.ts/ : /smoke\.spec\.ts/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : [["list"]],
  /* @slow is time-based by nature — a request storm is a shape over time, and
     forty seconds is the shortest window that tells an exponential curve from a
     linear one. Excluded from the default run so the suite stays fast, and run
     in CI, where catching a poller that multiplies is worth the minute. */
  grepInvert: new RegExp([
    process.env.RUN_MUTATING ? null : "@mutates",
    process.env.RUN_SLOW || process.env.CI ? null : "@slow",
  ].filter(Boolean).join("|") || "(?!)"),

  // Short on purpose. Against a compiled build anything slower than this is a
  // hang, not a slow page, and waiting 30s to be told so helps nobody.
  timeout: 15_000,
  expect: { timeout: 4_000 },

  /* NO `reportSlowTests` HERE, AND IT WAS TRIED. A test sitting near the budget
     is the flake this suite keeps producing — eleven routes walked inside one
     test, 13.1s of the 15 above, green alone and a loser of the race whenever
     the rest of the suite wanted the same server. Worth an early warning.

     But Playwright's knob is per FILE, not per test, and every browser test
     here lives in `smoke.spec.ts`. One file at a minute would trip any useful
     threshold on every run, which is a warning that means nothing. The check
     that actually works is the shape: a sweep over `PAGES` belongs in one test
     PER PAGE, so its cost is one navigation and its name is the page. */

  use: {
    baseURL: BASE,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    navigationTimeout: 10_000,
    actionTimeout: 5_000,
    launchOptions: { args: ["--force-prefers-reduced-motion"] },
  },

  projects: screensOnly
    ? [
        { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
        { name: "mobile", use: { ...devices["Pixel 7"] } },
      ]
    : [
        { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
        // Mobile runs the layout-sensitive tests only. Re-running every
        // assertion at a second viewport doubles the suite to catch almost
        // nothing that is not a CSS problem.
        { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@responsive/ },
      ],

  webServer: {
    // A production build. `next dev` would compile on demand and put the cost
    // back where it was.
    //
    // Started WITHOUT the Auth0 variables, so the app takes its self-hosted
    // path and resolves the sole user directly. The alternative is scripting a
    // real login, which would test Auth0's screens rather than this app's, and
    // would break whenever they change something we do not control.
    command: `npm run build && npx next start -p ${PORT}`,
    env: {
      /* `PREVIEW_ENV` — production NODE_ENV, no Auth0, no automatic price or
         bank pulls — is shared with `npm run preview`, so the server a person
         looks at and the server this suite tests are started the same way.
         Each line's reason is in `scripts/preview-env.ts`; the history is below.

         NODE_ENV IS PINNED BECAUSE THE OWNER'S SHELL EXPORTS `development`, and
         inheriting it broke the build outright: React resolved its development
         build where the server renderer expected the production one, and
         prerendering Next's own `/_global-error` died on "Cannot read properties
         of null (reading 'useContext')". `npm run build` pins it too; this is for
         the BARE `next start` above. Asserted in `build-env.test.ts`.

         NO AUTOMATIC PULLS, because locally this suite runs against the REAL
         database (see below): without them every navigation in every test could
         start a genuine openFIGI and Yahoo pull, write to `prices`,
         `app_settings` and `holdings.marketValue`, and spend somebody else's rate
         limit — dozens of times per run. A source sync writes transactions.
         AGENTS.md § Testing: read-only by default. The refresh route still
         answers, so the assertion that the app asks exactly once per load still
         has something to count. It just declines. */
      ...PREVIEW_ENV,

      /* WHICH DATABASE THE BROWSER TESTS SEE.
       *
       * Locally: the real one, unset, which is deliberate — these tests have
       * repeatedly caught things that only real data shows, and a fixture
       * database that always renders the happy path would have caught none of
       * them. The mutating tests are tagged @mutates and excluded by default.
       *
       * In CI there is no real database, so the workflow sets KHIPU_DB to a
       * freshly migrated throwaway. The data-dependent assertions skip
       * themselves there rather than failing, which keeps CI meaningful about
       * the code without pretending to be meaningful about the data. */
      ...(process.env.KHIPU_DB ? { KHIPU_DB: process.env.KHIPU_DB } : {}),
    },
    url: BASE,
    reuseExistingServer: true,
    timeout: 180_000,
    stdout: "ignore",
  },
});
