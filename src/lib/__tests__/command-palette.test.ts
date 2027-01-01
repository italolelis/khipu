import assert from "node:assert/strict";
import { test } from "node:test";
import {
  directoryEntries, paletteResults, placeEntries, PER_GROUP, type PaletteDirectory,
} from "@/lib/command-palette";
import { AVATAR_MENU, NAV_ITEMS, SUB_NAVS, subHref } from "@/lib/navigation";

/* The command palette (#112), asserted on its data: what it offers, and what a query
   picks. The component draws `paletteResults` and nothing else. */

const DIRECTORY: PaletteDirectory = {
  accounts: [
    { id: "a1", label: "Wise EUR" },
    { id: "a2", label: "Trade Republic depot" },
    { id: "a3", label: "Cash wallet" },
  ],
  sources: [{ key: "wise", label: "Wise" }, { key: "traderepublic", label: "Trade Republic" }],
};
const ALL = [...placeEntries(), ...directoryEntries(DIRECTORY)];
const hrefs = (q: string) => paletteResults(ALL, q).map((e) => e.href);

test("EVERY PLACE IN THE NAVIGATION TABLE IS IN THE PALETTE, at the address its tab strip links to", () => {
  const offered = new Set(placeEntries().map((e) => e.href));
  for (const item of [...NAV_ITEMS, ...AVATAR_MENU].filter((i) => i.status === "ready")) {
    assert.ok(offered.has(item.href), `${item.href} is a place and the palette does not offer it`);
  }
  for (const nav of SUB_NAVS.filter((n) => !n.dynamic)) {
    for (const tab of nav.items) {
      const href = subHref(nav, tab.key);
      assert.ok(offered.has(href), `${href} is a tab of ${nav.label} and the palette does not offer it`);
    }
  }
});

test("…and nothing that needs a record, nothing unbuilt, and nothing twice", () => {
  const places = placeEntries();
  assert.equal(new Set(places.map((e) => e.href)).size, places.length, "a place is listed twice");
  for (const nav of SUB_NAVS.filter((n) => n.dynamic)) {
    assert.ok(!places.some((e) => e.href.startsWith(`${nav.path}/`)),
      `${nav.label}'s readings belong to a record and have no address of their own`);
  }
  const soon = NAV_ITEMS.filter((i) => i.status === "soon").map((i) => i.href);
  assert.ok(!places.some((e) => soon.includes(e.href)), "an unbuilt section is offered");
});

test("NOTHING TYPED LISTS THE PLACES ONLY, so the palette opens as a map of the app", () => {
  const rows = paletteResults(ALL, "  ");
  assert.ok(rows.length > 10);
  assert.ok(rows.every((e) => e.group === "Go to"));
});

test("A TAB IS FOUND BY ITS OWN NAME OR WITH ITS SECTION'S", () => {
  assert.equal(hrefs("rules")[0], "/transactions/rules");
  assert.equal(hrefs("port ret")[0], "/portfolio/returns");
  assert.equal(hrefs("connections")[0], "/sources/connections");
  assert.equal(hrefs("situation")[0], "/settings/situation");
});

test("EACH WORD MUST START A WORD, so a fragment from the middle of one finds nothing", () => {
  const rows = paletteResults(ALL, "olio");
  assert.deepEqual(rows.map((e) => e.group), ["Search"], "only the search entry answers a mid-word fragment");
});

test("PLACES RANK ABOVE ACCOUNTS ABOVE INSTITUTIONS, and the search entry is always last", () => {
  const rows = paletteResults(ALL, "trade");
  assert.deepEqual(rows.map((e) => e.group), ["Accounts", "Institutions", "Search"]);
  const wise = paletteResults(ALL, "wise");
  assert.deepEqual(wise.map((e) => e.href), [
    "/transactions?account=a1", "/sources", "/transactions?q=wise",
  ]);
});

test("AN ACCOUNT GOES TO ITS ROWS through the All tab's own filter", () => {
  const [row] = paletteResults(ALL, "cash wallet");
  assert.equal(row?.href, "/transactions?account=a3");
  assert.equal(row?.context, "Transactions");
});

test("THE SEARCH ENTRY HANDS THE TEXT TO TRANSACTIONS, encoded", () => {
  const rows = paletteResults(ALL, "café & bar");
  assert.equal(rows.at(-1)?.href, "/transactions?q=caf%C3%A9+%26+bar");
  assert.equal(rows.at(-1)?.label, "Search transactions for “café & bar”");
});

test("A LONG ACCOUNT LIST IS CAPPED PER GROUP, so it cannot bury the places", () => {
  const many: PaletteDirectory = {
    accounts: Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, label: `Savings ${i}` })), sources: [],
  };
  const rows = paletteResults([...placeEntries(), ...directoryEntries(many)], "savings");
  assert.equal(rows.filter((e) => e.group === "Accounts").length, PER_GROUP);
});
