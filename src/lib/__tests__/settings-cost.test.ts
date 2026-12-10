import assert from "node:assert/strict";
import { test } from "node:test";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

/* ---------------------------------------------------------------------------
   `/settings` IS CONFIGURATION AND MUST COST WHAT CONFIGURATION COSTS.

   Measured on a real database against a production build, issue 188:

     /account      6 ms
     /import       8 ms
     /settings   350 ms
     /portfolio  361 ms

   Within a few milliseconds of the page that computes returns, drawdown and
   allocation across a decade — and the production host is 5.7× slower per
   thread (issue 187), so around two seconds there. None of it was
   configuration. `ruleDrift` walked 150 rules over 10,000 transactions in
   JavaScript (202 ms) and the AI card's "exactly what gets sent" preview built
   the whole read model for a disclosure that starts closed.

   THE DEFECT IS INVISIBLE FROM THE PAGE. `SettingsShell` mounts only the panel
   the hash names and the browser suite asserts it, so the screen was already
   right: five panels' worth of data was fetched and one panel was drawn. A hash
   never reaches the server, which is what makes "only compute what the reader
   opened" a decision the panel has to make and the page cannot.

   SO THE GUARD IS ON THE SOURCE. A rendered page cannot show what it declined
   to compute, a timing assertion would be a flake on a shared laptop, and the
   regression is one plausible line — `const drift = await ruleDrift(scope)`
   reads like the obvious way to put a badge on a table. What is pinned is the
   IMPORT, because that is what re-appears first.
--------------------------------------------------------------------------- */

/* EVERY PANEL IS A ROUTE (khipu-private#413), so the guard reads all five pages: a forbidden read
   re-appearing on any tab is the regression, not only on the first. */
const SETTINGS_PANEL_PAGES = globSync("src/app/(dashboard)/settings/(tabs)/**/page.tsx", { cwd: process.cwd() })
  .map((f) => join(process.cwd(), f));
/* THE RULES PAGE LEFT SETTINGS FOR TRANSACTIONS (ADR-0038) AND ITS COST CAME WITH
   IT. `ruleDrift` is still the 202 ms read this guard exists for, and the page
   that mounts `RulesPanel` is still where it would re-appear as an import, so the
   page is read from its new home rather than dropped with the tab. */
const RULES_PAGES = globSync("src/app/(dashboard)/transactions/(tabs)/rules/page.tsx", { cwd: process.cwd() })
  .map((f) => join(process.cwd(), f));
const SETTINGS_PAGES = [...SETTINGS_PANEL_PAGES, ...RULES_PAGES];
const SETTINGS = SETTINGS_PAGES.map((f) => readFileSync(f, "utf8")).join("\n");

/**
 * What a configuration route may not reach for, and what each one cost.
 *
 * NAMED ONE BY ONE RATHER THAN BY A PATTERN, because the rule is not "avoid
 * expensive functions" — it is that these three answer a question only one
 * panel asks, and the panel is chosen in the browser. A cheap read shared by
 * several panels belongs on the page, which is where the profile, the
 * connections and the AI configuration still are.
 */
const FORBIDDEN: Array<{ name: string; cost: string; where: string }> = [
  {
    name: "ruleDrift",
    cost: "202 ms — 150 rules over 10,000 transactions, in JavaScript",
    where: "`RulesPanel`, through `/internal/rules/drift`, once that panel is mounted",
  },
  {
    name: "previewSnapshot",
    cost: "the whole read model, for a disclosure that starts closed",
    where: "`OpenRouterCard`, through `/internal/ai/snapshot`, when the reader opens it",
  },
  {
    name: "listSecurities",
    cost: "24 ms — a grouped read over 202,307 closes, for a table on one panel",
    where: "`MarketDataCard`, through `/internal/securities`, when Providers is mounted"
      + " — the hint beside the heading counts `securityCoverage` instead",
  },
  {
    name: "getFinanceData",
    cost: "the read model itself — the most expensive thing the app does",
    where: "nowhere on this route; no panel here reports a figure derived from it",
  },
];

test("THE SETTINGS PAGE DOES NOT READ WHAT ONLY ONE PANEL NEEDS", () => {
  const source = SETTINGS;
  /* THE IMPORTS AND NOT THE PROSE. This file's own header explains the change
     at length and names every function below; judging the whole text would
     make the explanation the violation. */
  const imports = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*"[^"]+"/g)]
    .flatMap((m) => m[1]!.split(",").map((s) => s.trim().split(/\s+as\s+/)[0]!.trim()))
    .filter(Boolean);

  const offenders = FORBIDDEN
    .filter((f) => imports.includes(f.name))
    .map((f) => `${f.name} (${f.cost}) — it belongs in ${f.where}`);

  assert.deepEqual(offenders, [],
    "a configuration route is paying for work the reader did not ask for:\n"
    + offenders.join("\n"));
});

test("and the guard is reading the imports it thinks it is", () => {
  /* THE ASSERTION ABOVE PASSES ON A FILE THAT DOES NOT EXIST, on a file whose
     imports it failed to parse, and on a typo in the path. `figure-audit.test.ts`
     makes the same argument about its own reach: a source-reading test that
     cannot say how much source it read is a test that can quietly stop
     covering anything. */
  const source = SETTINGS;
  const imports = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*"[^"]+"/g)]
    .flatMap((m) => m[1]!.split(",").map((s) => s.trim()));

  assert.equal(SETTINGS_PANEL_PAGES.length, 4, "one page per Settings panel");
  assert.equal(RULES_PAGES.length, 1, "the rules page is read from the Transactions tab it moved to");
  assert.ok(imports.length > 10, `only ${imports.length} imports parsed out of the settings page`);
  /* The pages still compose the panels, so these two must be in what was read —
     if they are not, the parse is wrong or the route has moved. */
  assert.ok(imports.includes("SettingsShell"), "the shell is not among the parsed imports");
  assert.ok(imports.includes("RulesPanel"),
    "the rules panel is not among the parsed imports, so the deferral is not where this test thinks");
});
