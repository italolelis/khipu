import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as navigation from "@/lib/navigation";
import { DEFAULT_PREFERENCES } from "@/lib/preferences";
import {
  FRAME, SOURCES, SOURCES_NAV, NAV_GROUPS, NAV_ITEMS, OVERVIEW, PORTFOLIO_NAV, SETTINGS_PANELS,
  SETTINGS_SECTION, SUB_NAVS, subActive, subHref,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   The frame's rules, and every one of them is a rule a browser cannot state.

   The section rail is measured, and a measurement decays: the numbers live in
   TypeScript, in a stylesheet, and in a comment, because a media query cannot
   read a constant and cannot take a `var()`. What holds the three together is
   this file. Playwright asserts that the rail BEHAVES as the numbers say; these
   assert that the numbers still agree with each other, which is the failure a
   browser test cannot see — it would go on passing against a breakpoint that had
   quietly stopped matching the table it was derived from.
--------------------------------------------------------------------------- */

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("`preferences.ts` REACHES NO DATABASE, which is what lets a client component read it", () => {
  /* The rail's state is a preference, so the rail — a client component — imports
     this module. Pulling `better-sqlite3` into the browser bundle fails the build
     with a bare "Can't resolve 'fs'" and no hint as to why, which is exactly the
     failure this file's header comment was written after. A grep is cheap enough
     to run on every commit; the build is not. */
  const src = read("src/lib/preferences.ts");
  const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]!);

  const banned = imports.filter((i) =>
    /better-sqlite3|drizzle|@\/db|\/db\/|@\/lib\/profile|server-only/.test(i));
  assert.deepEqual(banned, [],
    `preferences.ts imports something that reaches the database: ${banned.join(", ")}`);
  // And nothing dynamic either — a `require` or an `await import` is the same
  // dependency wearing a different hat.
  assert.ok(!/\brequire\s*\(|\bawait import\s*\(/.test(src),
    "preferences.ts loads a module at runtime, which the bundler resolves anyway");
});

test("AN UNTOUCHED PROFILE IS `auto`, which is what makes the breakpoint a default", () => {
  /* Not "open" and not "icon". Either of those would be the app answering a
     question the reader was never asked, and would make the measured breakpoint
     unreachable — it only moves `auto`. */
  assert.equal(DEFAULT_PREFERENCES.sidebar, "auto",
    "a reader who has never pressed the toggle must be in the state the breakpoint "
    + "decides for, not in one of the two answers only they can give");
});

test("THE BREAKPOINT IS DERIVED FROM THE MEASUREMENT, not chosen beside it", () => {
  /* `widestTable` and `contentChrome` were measured with Playwright against the
     real database — the returns matrix needs 814px of content, and `main`'s
     padding plus the card's costs 106px around it. The breakpoint is the width at
     which those fit beside an open rail EXACTLY. Anyone widening the rail without
     re-deriving this fails here rather than shipping a table that silently starts
     scrolling on a 1280px laptop. */
  assert.equal(FRAME.breakpoint, FRAME.widestTable + FRAME.contentChrome + FRAME.railOpen,
    "the breakpoint is no longer the width at which the widest table and an open "
    + "rail fit together — re-measure, do not adjust the number");
  assert.ok(FRAME.railIcon < FRAME.railOpen, "the collapsed rail must be narrower");
});

test("AND THE STYLESHEET CARRIES THE SAME THREE NUMBERS, because CSS cannot read these", () => {
  /* A media query takes neither a constant nor a `var()`, so the numbers exist
     twice on purpose. This is the seam where they would drift: the TypeScript is
     what the tests reason about and the CSS is what the browser actually obeys, so
     a change to one and not the other produces a rail whose behaviour disagrees
     with every assertion about it — and both would look right in isolation. */
  const css = read("src/app/globals.css");

  assert.match(css, new RegExp(`--rail-open:\\s*${FRAME.railOpen}px`),
    "globals.css disagrees with FRAME.railOpen");
  assert.match(css, new RegExp(`--rail-icon:\\s*${FRAME.railIcon}px`),
    "globals.css disagrees with FRAME.railIcon");
  /* `max-width` is one pixel under, because the breakpoint is the first width at
     which the open rail FITS — at 1160 the matrix has exactly nothing to spare,
     and it is 1159 that must collapse. */
  assert.match(css, new RegExp(`@media\\s*\\(max-width:\\s*${FRAME.breakpoint - 1}px\\)`),
    `globals.css does not collapse the rail below ${FRAME.breakpoint}px`);
  /* And the phone breakpoint, which was the one number in here that no test held
     — so the strip could have moved to a different width than `FRAME` claims and
     only a screenshot would have said so. */
  assert.match(css, new RegExp(`@media\\s*\\(max-width:\\s*${FRAME.phone}px\\)`),
    `globals.css does not turn the rail into a strip at or below ${FRAME.phone}px`);

  /* ONLY `auto` IS MOVED BY THE BREAKPOINT, and this is the assertion that says
     "collapsed below it is a DEFAULT". The first version wrote `[data-rail]` in
     that media query, which collapsed a rail the reader had deliberately opened
     and then had to hide the toggle so it did not look broken. */
  const below = css.slice(css.indexOf(`@media (max-width: ${FRAME.breakpoint - 1}px)`));
  const block = below.slice(0, below.indexOf("}\n}") + 3);
  assert.ok(/\[data-rail="auto"\]/.test(block),
    "the breakpoint does not name `auto`, so it is not a default");
  assert.ok(!/\[data-rail\]\s*\{/.test(block),
    "the breakpoint moves every rail state, which overrides a choice the reader "
    + "made rather than defaulting for one they never made");
});

test("every section's readings are tabs at routes: no carrier, no parameter, more than one tab", () => {
  /* ADR-0030 built (khipu-private#415). The query and hash carriers are deleted, so a nav that
     still names one is a reading the server cannot see and a back button that
     does not step over it. */
  for (const nav of SUB_NAVS) {
    assert.ok(nav.items.length > 1,
      `${nav.label}'s strip has ${nav.items.length} item(s) — a strip with one tab `
      + "spends the page telling the reader where they already are");
    for (const dead of ["carrier", "param"]) {
      assert.ok(!(dead in nav), `${nav.label} still declares \`${dead}\`, a carrier that no longer exists`);
    }
    // Keys reach the URL, so they must survive being written into one.
    for (const item of nav.items) {
      assert.match(item.key, /^[a-z0-9-]+$/, `${nav.label}/${item.key} is not URL-safe`);
      assert.ok(item.blurb.length > 20, `${nav.label}/${item.key} has no blurb worth showing`);
    }
    assert.equal(new Set(nav.items.map((i) => i.key)).size, nav.items.length,
      `${nav.label} lists a reading twice`);
  }
});

test("THE RAIL HAS NO SUBMENU: the lookup and the markup that drew one are gone", () => {
  assert.ok(!("subNavFor" in navigation),
    "`subNavFor` is back: the rail would be asked which readings to nest under a row");
  const rail = readFileSync(join(ROOT, "src/components/chrome/sidebar.tsx"), "utf8");
  for (const dead of ["rail-sub", "subNavFor", "useReading", "pushState", "readings`"]) {
    assert.ok(!rail.includes(dead), `sidebar.tsx still mentions \`${dead}\`, a submenu remnant`);
  }
  assert.ok(!existsSync(join(ROOT, "src/lib/use-reading.ts")),
    "use-reading.ts is back: a reading is the pathname, read by `tabActive`");
});

test("A READING IS NEVER NOTHING — an unknown one falls back to the first, it does not blank the page", () => {
  /* The same rule Cashflow applies to `?month=`. A hand-edited or stale URL
     matched with `===` against a set of component branches renders a hero, an
     assist and no body at all, which is a convincing empty screen rather than an
     error — so validation is the fallback, not a check. */
  for (const nav of SUB_NAVS) {
    const first = nav.items[0]!.key;
    assert.equal(subActive(nav, null), first);
    assert.equal(subActive(nav, ""), first);
    assert.equal(subActive(nav, "dividends-by-payer"), first);
    // The hash arrives with its `#` still on it, and the query does not.
    assert.equal(subActive(nav, `#${nav.items[1]!.key}`), nav.items[1]!.key);
    assert.equal(subActive(nav, nav.items[1]!.key), nav.items[1]!.key);
  }
});

test("a tab change KEEPS ONLY THE PARAMETERS THE SECTION NAMES", () => {
  /* Transactions' filters mean the same on every tab; a parameter one tab reads and
     another ignores is a filter that silently does nothing there. */
  const nav = { ...PORTFOLIO_NAV, carry: ["rpage"] };
  const href = subHref(nav, "realised", new URLSearchParams("rpage=3&view=positions&junk=1"));
  assert.match(href, /rpage=3/);
  assert.ok(!href.includes("view="), "a legacy view parameter was carried into a path");
  assert.ok(!href.includes("junk"), "an unnamed parameter was carried");
});

test("EVERY SETTINGS PANEL IS A ROUTE, AND EVERY SETTINGS ROUTE IS A PANEL", () => {
  /* The labels, icons and blurbs live in `SETTINGS_PANELS`, and a panel is a tab at
     its own route now (khipu-private#413, ADR-0030). What the type cannot catch is a tab with no
     page behind it (a 404 under a real-looking entry) or a page the strip never
     lists (unreachable but by URL). So the folders are read back and compared both
     ways. The first tab is the bare route, which is where the strip links it. */
  const dir = join(ROOT, "src/app/(dashboard)/settings/(tabs)");
  const first = SETTINGS_PANELS[0]!.key;
  const built = [
    ...(existsSync(join(dir, "page.tsx")) ? [first] : []),
    ...readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "page.tsx")))
      .map((e) => e.name),
  ];
  const listed = SETTINGS_PANELS.map((p) => p.key);

  assert.deepEqual([...built].sort(), [...listed].sort(),
    "the settings routes and the tab strip disagree about which panels exist:\n"
    + `  routes: ${built.join(", ")}\n  strip: ${listed.join(", ")}`);
  assert.ok(!existsSync(join(ROOT, "src/app/(dashboard)/settings/page.tsx")),
    "a settings page outside (tabs) would render without the strip");
});

/* ---------------------------------------------------------------------------
   WHAT LEFT SETTINGS, AND WHERE IT WENT.

   The rail's frame, groups and configuration readings are declared as data, which
   is why the rename, the two departures, the merge and the two new entries are
   assertions on a structure rather than on markup. That was the point of moving
   the labels and blurbs out of the settings page in the first place, and it is
   what makes this ticket a diff to a list.

   ASSERTED BY ABSENCE AS WELL AS BY PRESENCE. "Five readings" alone would pass a
   list of five that still held Accounts and had lost Preferences instead, so each
   departure is named. A count is not a claim about identity.
--------------------------------------------------------------------------- */

test("THE CONFIGURATION RAIL IS THREE READINGS, and it is configuration that is left", () => {
  const keys = SETTINGS_PANELS.map((p) => p.key);

  assert.deepEqual(keys,
    ["providers", "situation", "preferences"],
    "the configuration rail is no longer the readings khipu-private#113 settled on — if a "
    + "reading has been added, argue first that it CHANGES something");

  /* A Rule is how the Review queue gets emptied, so it lives beside that queue
     (ADR-0038). It left Settings for Transactions, and it is not configuration. */
  assert.ok(!keys.includes("rules"),
    "Categories and rules is a Transactions tab; it does not belong back in Settings");

  /* Named one at a time, because each left for its own reason and a future edit
     bringing one back should fail on the reason rather than on the count. */
  assert.ok(!keys.includes("accounts"),
    "Accounts is a table you read; it is a route in MONEY");
  assert.ok(!keys.includes("activity"),
    "import history sits with the Import that produced it, on /import");
  assert.ok(!keys.includes("account"),
    "Account is an identity behind the avatar — docs/concepts/design.md § 4");
  /* CONNECTIONS LEFT FOR SOURCES (#116, ADR-0038): stored credentials are how data
     gets in, and "is my data current" is answered on one page. */
  assert.ok(!keys.includes("connections"),
    "Connections is a Sources tab; it does not belong back in Settings");
  assert.ok(!keys.includes("market-data") && !keys.includes("ai"),
    "Market data and AI analysis are one Providers reading");
});

test("THE CREDENTIALS READING IS CALLED CONNECTIONS, in Sources' strip and therefore on the page", () => {
  /* The reading manages stored credentials, which is a Connection; a Source is the
     institution, and the two were one word. GLOSSARY.md § How data gets in settles
     it, and the label is where a reader meets the decision. It is a Sources tab now
     (#116, ADR-0038), and the rule travelled with it. */
  const reading = SOURCES_NAV.items.find((p) => p.key === "connections");
  assert.ok(reading, "the Connections reading is gone");
  assert.equal(reading.label, "Connections");
  assert.ok(!/\bSources?\b/.test(reading.blurb),
    `the Connections blurb still says "Source": ${reading.blurb}`);
});

test("EVERY SOURCES TAB IS A ROUTE, AND EVERY SOURCES ROUTE IS A TAB", () => {
  /* The same two-way read as Settings' above: a tab with no page is a 404 under a
     real-looking entry, a page the strip never lists is reachable by URL only. The
     first tab is the bare route, which is where the strip links it. */
  const dir = join(ROOT, "src/app/(dashboard)/sources/(tabs)");
  const first = SOURCES_NAV.items[0]!.key;
  const built = [
    ...(existsSync(join(dir, "page.tsx")) ? [first] : []),
    ...readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "page.tsx")))
      .map((e) => e.name),
  ];
  assert.deepEqual([...built].sort(), SOURCES_NAV.items.map((p) => p.key).sort(),
    "the sources routes and the tab strip disagree about which tabs exist");
  assert.ok(!existsSync(join(ROOT, "src/app/(dashboard)/sources/page.tsx")),
    "a sources page outside (tabs) would render without the strip");
});

test("SOURCES IS A ROW ABOVE THE GROUPS, not one of the money readings", () => {
  /* It is where money gets in for all four of them, so it is a peer of Overview
     rather than a member of a group. Asserted on the order because the rail renders
     this list and a row that drifted into MONEY would still be reachable, still be
     tested, and be making a different claim about what it is.

     IT TOOK THE PLACE IMPORT HAD (#103, ADR-0038) AND IMPORT IS NOT A RAIL ROW ANY
     MORE: its upload and history become Sources' tabs (#116), and until then the
     route stays, named for the app bar (`NAMED_ROUTES`) and linked from Sources. What
     the test means is that Sources is in the ungrouped head and not inside a group, so
     that is what it says. Both halves still fail: filing Sources under Money trips the
     second assertion, and moving it below any group row trips the first. */
  assert.equal(SOURCES.href, "/sources");
  assert.equal(NAV_ITEMS[0], OVERVIEW, "Overview is no longer the first row");

  const grouped = new Set(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key)));
  const firstGrouped = NAV_ITEMS.findIndex((i) => grouped.has(i.key));
  assert.ok(firstGrouped > 0, "no grouped row in NAV_ITEMS — the rail lost its groups");
  assert.ok(NAV_ITEMS.indexOf(SOURCES) < firstGrouped,
    "Sources has sunk below a group row, so it reads as one of the readings it feeds");
  assert.ok(!grouped.has("sources"),
    "Sources has been filed inside a group, which makes it one of the readings it feeds");

  /* AND THE HEAD IS A NAMED LIST, not "whatever is above the groups". Three rows
     is the whole of it; a third arriving unannounced is how a rail becomes the
     row of ten peers `navigation.ts` opens by refusing. (Insights was the third
     until #174 removed it.) */
  assert.deepEqual(NAV_ITEMS.slice(0, firstGrouped), [OVERVIEW, SOURCES],
    "the ungrouped head of the rail has changed — argue the new row, then update this");
});

test("ACCOUNTS AND IMPORT ARE NOT RAIL ROWS, and Import is not a route of its own either", () => {
  /* Accounts became Sources' own page (ADR-0038) and redirects to it. Import became
     its second tab (#116), so it is neither a rail row nor a named route: the app bar
     names `/sources/import` by the longest prefix, which is Sources. */
  const keys = NAV_ITEMS.map((i) => i.key);
  assert.ok(!keys.includes("accounts"), "Accounts is still a rail row");
  assert.ok(!keys.includes("import"), "Import is still a rail row, beside the Sources that replaced it");
  assert.ok(!("IMPORT" in navigation), "Import is still a navigation entry of its own");
  assert.ok(navigation.NAMED_ROUTES.includes(SOURCES));
  assert.ok(navigation.NAMED_ROUTES.every((r) => r.href !== "/import"), "the app bar still names /import");
});

test("every section has its own address, so no two rows lead to one page", () => {
  /* Two new rows landed in this list at once. A duplicate href is the failure that
     looks like nothing: both rows render, both are clickable, and one of them
     marks itself current on the other's page. */
  const hrefs = NAV_ITEMS.map((i) => i.href);
  assert.equal(new Set(hrefs).size, hrefs.length,
    `two sections share a route: ${hrefs.join(", ")}`);
  const keys = NAV_ITEMS.map((i) => i.key);
  assert.equal(new Set(keys).size, keys.length, `two sections share a key: ${keys.join(", ")}`);
});

test("the Settings row does not promise readings it no longer has", () => {
  /* It said "Sources, categories, rules and the data behind every figure", and
     three of those four had stopped being true. A blurb describing the page as it
     was is worse than none: it is the menu promising a destination that has
     moved. */
  assert.ok(!/\bSources\b/.test(SETTINGS_SECTION.blurb), SETTINGS_SECTION.blurb);
  assert.ok(!/\bAccounts\b|\bActivity\b/.test(SETTINGS_SECTION.blurb), SETTINGS_SECTION.blurb);
});
