import assert from "node:assert/strict";
import { test } from "node:test";
import { leadsWithTitle } from "@/lib/page-contract";
import {
  ACCOUNT_NAV, CASHFLOW_NAV, EQUITY_NAV, GOALS_NAV, PORTFOLIO_NAV, PROPERTY_NAV, SETTINGS_NAV, SUB_NAVS, TRANSACTIONS_NAV,
  MOVED_ROUTES, SOURCES_NAV, legacyTabTarget, recordPath, splitTabs, subHref, tabActive, tabsFor,
  type SubNav,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   The path carrier: a section's readings as tabs at their own routes (ADR-0030).

   ASSERTED ON THE DATA, because the claims are about addresses: where a tab
   lives, which one a URL marks, where a legacy link lands. Equity is the first
   section on it and the tests read it back out of `EQUITY_NAV`, so the next
   section to move adds a line to a list and gets these for free.
--------------------------------------------------------------------------- */

test("EQUITY IS CARRIED IN THE PATH, and its first tab is the bare section route", () => {
  assert.equal(subHref(EQUITY_NAV, "grants"), "/equity");
  assert.equal(subHref(EQUITY_NAV, "employers"), "/equity/employers");
});

test("a tab link carries only the filters its section names", () => {
  const nav: SubNav = { ...EQUITY_NAV, carry: ["employer"] };
  const href = subHref(nav, "employers", new URLSearchParams("employer=3&view=grants&junk=1"));
  assert.equal(href, "/equity/employers?employer=3",
    "a filter the section names was dropped, or one it does not name was carried");
  assert.equal(subHref(EQUITY_NAV, "employers", new URLSearchParams("employer=3")), "/equity/employers");
});

test("a record's tabs are built on the record, not on the section path", () => {
  assert.equal(subHref(EQUITY_NAV, "employers", undefined, "/equity/12"), "/equity/12/employers");
  assert.equal(subHref(EQUITY_NAV, "grants", undefined, "/equity/12"), "/equity/12");
});

test("tabsFor marks the section's own routes and nothing else", () => {
  assert.equal(tabsFor("/equity"), EQUITY_NAV);
  assert.equal(tabsFor("/equity/employers"), EQUITY_NAV);
  // A grant's own page is a record inside Equity, not one of its readings.
  assert.equal(tabsFor("/equity/12"), undefined);
  assert.equal(tabsFor("/property"), undefined);
});

test("EVERY SECTION'S READINGS ARE TABS: tabsFor answers for each nav's own path", () => {
  for (const nav of SUB_NAVS.filter((n) => !n.dynamic)) {
    assert.equal(tabsFor(nav.path), nav, `${nav.label} has no tab strip at its own route`);
  }
});

test("tabActive reads the tab out of the pathname and falls back to the first", () => {
  assert.equal(tabActive(EQUITY_NAV, "/equity"), "grants");
  assert.equal(tabActive(EQUITY_NAV, "/equity/employers"), "employers");
  assert.equal(tabActive(EQUITY_NAV, "/equity/nonsense"), "grants");
});

test("LEGACY ?view= AND #hash LINKS LAND ON THE MATCHING ROUTE", () => {
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams("view=employers")), "/equity/employers");
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams("view=grants")), "/equity");
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams(""), "#employers"), "/equity/employers");
  // Other parameters survive, so a bookmark keeps its filter.
  assert.equal(
    legacyTabTarget(EQUITY_NAV, new URLSearchParams("view=employers&employer=3")),
    "/equity/employers?employer=3");
  // Nothing legacy, or a key the section never had: no redirect.
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams("employer=3")), null);
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams("view=vesting")), null);
  assert.equal(legacyTabTarget(EQUITY_NAV, new URLSearchParams(""), "#nonsense"), null);
});

test("SETTINGS' THREE PANELS AND ACCOUNT'S THREE READINGS ARE TABS AT ROUTES (khipu-private#413, #116)", () => {
  /* PROVIDERS IS THE BARE ROUTE NOW. Connections was the first tab and so `/settings`;
     it left for Sources (ADR-0038), and the first remaining tab takes the bare route,
     which is what keeps a bookmark to `/settings` on a page instead of a 404. */
  assert.deepEqual(SETTINGS_NAV.items.map((i) => subHref(SETTINGS_NAV, i.key)), [
    "/settings", "/settings/situation", "/settings/preferences",
  ]);
  assert.equal(SETTINGS_NAV.items[0]!.key, "providers");
  assert.deepEqual(ACCOUNT_NAV.items.map((i) => subHref(ACCOUNT_NAV, i.key)), [
    "/account", "/account/security", "/account/tokens", "/account/wrapped",
  ]);
  assert.equal(tabsFor("/settings/preferences"), SETTINGS_NAV);
  assert.equal(tabsFor("/account/tokens"), ACCOUNT_NAV);
  /* WRAPPED IS ACCOUNT'S FOURTH TAB (#172): it outlived Insights there. */
  assert.equal(tabsFor("/account/wrapped"), ACCOUNT_NAV);
});

test("A SETTINGS #HASH LINK LANDS ON ITS ROUTE, and each hash has one", () => {
  for (const item of SETTINGS_NAV.items) {
    assert.equal(
      legacyTabTarget(SETTINGS_NAV, new URLSearchParams(), `#${item.key}`),
      subHref(SETTINGS_NAV, item.key), item.key);
  }
  /* `#rules` named a panel that left for Transactions (ADR-0038). A fragment never
     reaches the server and names no Settings panel now, so it must not be sent to a
     route that no longer exists. */
  assert.equal(legacyTabTarget(SETTINGS_NAV, new URLSearchParams(), "#rules"), null);
});

test("CATEGORIES AND RULES IS THE THIRD TRANSACTIONS TAB, and the old Settings route redirects to it (ADR-0038)", () => {
  assert.deepEqual(TRANSACTIONS_NAV.items.map((i) => i.key), ["all", "review", "rules"]);
  assert.deepEqual(TRANSACTIONS_NAV.items.map((i) => subHref(TRANSACTIONS_NAV, i.key)), [
    "/transactions", "/transactions/review", "/transactions/rules",
  ]);
  assert.equal(TRANSACTIONS_NAV.items[2]!.label, "Categories & rules");
  assert.equal(tabsFor("/transactions/rules"), TRANSACTIONS_NAV);
  assert.equal(tabActive(TRANSACTIONS_NAV, "/transactions/rules"), "rules");
  assert.deepEqual(MOVED_ROUTES.find((m) => m.from === "/settings/rules"),
    { from: "/settings/rules", to: "/transactions/rules" });
  assert.ok(!SETTINGS_NAV.items.some((i) => i.key === "rules"), "Settings still lists Categories and rules");
});

test("EVERY SETTINGS AND ACCOUNT TAB LEADS WITH A TITLE, so each is on the exemption list", () => {
  /* THE RULES TAB IS NOT ON IT: it left Settings, and under Transactions it leads
     with its count of rules, like the section's other tabs. */
  assert.ok(!leadsWithTitle("/transactions/rules"), "the rules tab leads with a figure, not a title");
  for (const nav of [SETTINGS_NAV, ACCOUNT_NAV]) {
    for (const item of nav.items) {
      const href = subHref(nav, item.key);
      assert.ok(leadsWithTitle(href), `${href} is a ${nav.label} tab and is not on TITLE_ROUTES`);
    }
  }
});

test("GOALS IS TABBED: Goals at the bare route, Retirement under it, and no reading called Targets", () => {
  assert.equal(subHref(GOALS_NAV, "goals"), "/goals");
  assert.equal(subHref(GOALS_NAV, "retirement"), "/goals/retirement");
  assert.equal(tabsFor("/goals/retirement"), GOALS_NAV);
  // The glossary lists Target as a word to avoid for Budget.
  assert.deepEqual(GOALS_NAV.items.map((i) => i.label), ["Goals", "Retirement"]);
});

test("an old Goals ?view= link lands on its route", () => {
  assert.equal(legacyTabTarget(GOALS_NAV, new URLSearchParams("view=retirement")), "/goals/retirement");
  assert.equal(legacyTabTarget(GOALS_NAV, new URLSearchParams("view=goals")), "/goals");
  assert.equal(legacyTabTarget(GOALS_NAV, new URLSearchParams(""), "#retirement"), "/goals/retirement");
});

/* Portfolio's eight readings are tabs (khipu-private#410), asserted on the data like Equity's. */

test("PORTFOLIO SHOWS FOUR TABS AND SENDS FOUR BEHIND MORE, and that is a property of the table", () => {
  const { primary, overflow } = splitTabs(PORTFOLIO_NAV);
  assert.deepEqual(primary.map((i) => i.key), ["allocation", "positions", "returns", "income"]);
  assert.deepEqual(overflow.map((i) => i.key), ["today", "months", "crypto", "realised"]);
  // Nothing is lost between the two halves: the page-contract loop still walks eight.
  assert.equal(primary.length + overflow.length, PORTFOLIO_NAV.items.length);
  assert.equal(PORTFOLIO_NAV.items.length, 8);
});

test("OVERFLOW IS GENERIC: only Portfolio uses it, and no section hides its first reading", () => {
  for (const nav of SUB_NAVS) {
    assert.equal(nav.items[0]!.overflow, undefined,
      `${nav.label}'s first reading is the bare route and cannot sit behind More`);
    if (nav !== PORTFOLIO_NAV) {
      assert.deepEqual(splitTabs(nav).overflow, [], `${nav.label} has overflow readings it was not asked for`);
    }
  }
  // splitTabs honours `hide` on both halves, since a hidden tab is drawn nowhere.
  const split = splitTabs(PORTFOLIO_NAV, ["positions", "crypto"]);
  assert.deepEqual(split.primary.map((i) => i.key), ["allocation", "returns", "income"]);
  assert.deepEqual(split.overflow.map((i) => i.key), ["today", "months", "realised"]);
});

test("every overflow reading keeps its own route and its legacy ?view= link", () => {
  for (const v of splitTabs(PORTFOLIO_NAV).overflow) {
    assert.equal(subHref(PORTFOLIO_NAV, v.key), `/portfolio/${v.key}`);
    assert.equal(tabsFor(`/portfolio/${v.key}`), PORTFOLIO_NAV);
    assert.equal(tabActive(PORTFOLIO_NAV, `/portfolio/${v.key}`), v.key);
    assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams(`view=${v.key}`)), `/portfolio/${v.key}`);
    assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams(""), `#${v.key}`), `/portfolio/${v.key}`);
  }
});

test("PORTFOLIO IS CARRIED IN THE PATH: the bare route is Allocation, the rest are /portfolio/<key>", () => {
  assert.equal(subHref(PORTFOLIO_NAV, "allocation"), "/portfolio");
  for (const v of PORTFOLIO_NAV.items.slice(1)) {
    assert.equal(subHref(PORTFOLIO_NAV, v.key), `/portfolio/${v.key}`);
    assert.equal(tabActive(PORTFOLIO_NAV, `/portfolio/${v.key}`), v.key);
  }
  assert.equal(tabsFor("/portfolio/realised"), PORTFOLIO_NAV);
});

test("a legacy Portfolio ?view= link lands on its route and keeps its other parameters", () => {
  assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams("view=crypto")), "/portfolio/crypto");
  assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams("view=allocation")), "/portfolio");
  assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams("view=realised&year=2024")),
    "/portfolio/realised?year=2024");
  assert.equal(legacyTabTarget(PORTFOLIO_NAV, new URLSearchParams("view=holdings")), null);
});

/* ---------------------------------------------------------------------------
   A RECORD'S READINGS (khipu-private#412): Property is the first `dynamic` section on the path
   carrier. Its tabs nest under the record's own segment, so a reading is never
   chosen before the record it is a reading of.
--------------------------------------------------------------------------- */

test("PROPERTY IS TABBED UNDER ITS RECORD: the first tab is the record's bare URL", () => {
  assert.equal(subHref(PROPERTY_NAV, "purchase", undefined, "/property/12"), "/property/12");
  assert.equal(subHref(PROPERTY_NAV, "costs", undefined, "/property/12"), "/property/12/costs");
  assert.equal(subHref(PROPERTY_NAV, "valuations", undefined, "/property/12"), "/property/12/valuations");
});

test("tabsFor finds a record's tabs on its bare URL and on each reading, never on the list", () => {
  assert.equal(tabsFor("/property/12"), PROPERTY_NAV);
  assert.equal(tabsFor("/property/12/costs"), PROPERTY_NAV);
  assert.equal(tabsFor("/property/12/instalments"), PROPERTY_NAV);
  // The list is not a record and has no readings.
  assert.equal(tabsFor("/property"), undefined);
  // A segment that is not a reading is no tab, and neither is anything deeper.
  assert.equal(tabsFor("/property/12/nonsense"), undefined);
  assert.equal(tabsFor("/property/12/costs/extra"), undefined);
});

test("tabActive reads a record's reading from its last segment, falling back to the first", () => {
  assert.equal(tabActive(PROPERTY_NAV, "/property/12"), "purchase");
  assert.equal(tabActive(PROPERTY_NAV, "/property/12/loans"), "loans");
  assert.equal(tabActive(PROPERTY_NAV, "/property/12/nonsense"), "purchase");
});

test("recordPath names the record a pathname is inside", () => {
  assert.equal(recordPath(PROPERTY_NAV, "/property/12"), "/property/12");
  assert.equal(recordPath(PROPERTY_NAV, "/property/12/costs"), "/property/12");
  assert.equal(recordPath(EQUITY_NAV, "/equity/employers"), "/equity");
});

test("A LEGACY property ?view= LANDS ON THE READING BENEATH THE RECORD", () => {
  const on = "/property/12";
  assert.equal(legacyTabTarget(PROPERTY_NAV, new URLSearchParams("view=costs"), undefined, on), "/property/12/costs");
  assert.equal(legacyTabTarget(PROPERTY_NAV, new URLSearchParams("view=purchase"), undefined, on), "/property/12");
  assert.equal(legacyTabTarget(PROPERTY_NAV, new URLSearchParams(""), "#loans", on), "/property/12/loans");
});

/* ---------------------------------------------------------------------------
   CASHFLOW IS THREE READINGS AT THEIR OWN ROUTES (ADR-0038, #106): Month at the
   bare route, Trend and Committed beside it. Asserted on the data, like Equity's.
--------------------------------------------------------------------------- */

test("CASHFLOW IS MONTH, TREND AND COMMITTED, and Month is the bare route", () => {
  assert.deepEqual(CASHFLOW_NAV.items.map((i) => i.label), ["Month", "Trend", "Committed"]);
  assert.deepEqual(CASHFLOW_NAV.items.map((i) => subHref(CASHFLOW_NAV, i.key)), [
    "/cashflow", "/cashflow/trend", "/cashflow/committed",
  ]);
  for (const path of ["/cashflow", "/cashflow/trend", "/cashflow/committed"]) {
    assert.equal(tabsFor(path), CASHFLOW_NAV, path);
  }
  assert.equal(tabActive(CASHFLOW_NAV, "/cashflow"), "month");
  assert.equal(tabActive(CASHFLOW_NAV, "/cashflow/committed"), "committed");
  assert.equal(tabsFor("/cashflow/nonsense"), undefined);
});

test("THE MONTH IS MONTH'S ALONE: no tab carries ?month= to a reading it does not describe", () => {
  /* Trend is a window of closed months and Committed looks forward, so a month
     carried to either would be a filter that silently does nothing there. */
  const params = new URLSearchParams("month=2026-10");
  assert.equal(subHref(CASHFLOW_NAV, "trend", params), "/cashflow/trend");
  assert.equal(subHref(CASHFLOW_NAV, "committed", params), "/cashflow/committed");
  assert.deepEqual(CASHFLOW_NAV.carry, []);
});

/* ---------------------------------------------------------------------------
   GETTING DATA IN IS ONE SECTION (#116, ADR-0038): Import and Connections are Sources'
   second and third tabs, each at its own route, and the old addresses redirect.
--------------------------------------------------------------------------- */

test("SOURCES HAS THREE TABS AT THEIR OWN ROUTES: the bare route, Import and Connections", () => {
  assert.deepEqual(SOURCES_NAV.items.map((i) => subHref(SOURCES_NAV, i.key)), [
    "/sources", "/sources/import", "/sources/connections",
  ]);
  assert.deepEqual(SOURCES_NAV.items.map((i) => i.label).slice(1), ["Import", "Connections"]);
  for (const href of ["/sources", "/sources/import", "/sources/connections"]) {
    assert.equal(tabsFor(href), SOURCES_NAV, href);
  }
  assert.equal(tabActive(SOURCES_NAV, "/sources/connections"), "connections");
  assert.equal(tabActive(SOURCES_NAV, "/sources"), SOURCES_NAV.items[0]!.key);
  // A tab per reading, no overflow, no filter shared between them.
  assert.deepEqual(splitTabs(SOURCES_NAV).overflow, []);
  assert.deepEqual(SOURCES_NAV.carry, []);
});

test("THE OLD IMPORT ROUTE REDIRECTS TO ITS TAB, and Settings' old Providers address to its new bare route", () => {
  assert.deepEqual(MOVED_ROUTES.find((m) => m.from === "/import"), { from: "/import", to: "/sources/import" });
  /* PROVIDERS TOOK THE BARE ROUTE, so its old address is a moved route. `/settings`
     itself is NOT one: it still has a page, and listing it would shadow that page. */
  assert.deepEqual(MOVED_ROUTES.find((m) => m.from === "/settings/providers"), { from: "/settings/providers", to: "/settings" });
  assert.equal(
    MOVED_ROUTES.find((m) => m.from === "/settings" && !m.whenQuery), undefined,
    "no UNCONDITIONAL move off /settings; only the consent result's query moves (#113 review)",
  );
});

test("EVERY SOURCES TAB LEADS WITH A FIGURE, so none is on the title-only list", () => {
  for (const item of SOURCES_NAV.items) {
    assert.ok(!leadsWithTitle(subHref(SOURCES_NAV, item.key)), `${item.key} is on TITLE_ROUTES but reports a figure`);
  }
  // And what Settings keeps is configuration: every one of its tabs is on the list.
  for (const item of SETTINGS_NAV.items) {
    assert.ok(leadsWithTitle(subHref(SETTINGS_NAV, item.key)), item.key);
  }
  assert.ok(!leadsWithTitle("/settings/providers"), "the old Providers route has no page and is no exemption");
});
