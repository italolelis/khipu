import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCOUNT_SECTION, AVATAR_MENU, BOTTOM_BAR, BOTTOM_BAR_MAX, IMPORT, INSIGHTS, NAV_GROUPS, NAV_ITEMS,
  OVERVIEW, RAIL_COUNT_SLOTS, SETTINGS_SECTION, SOURCES, sourcesStatus,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   THE PHONE'S BOTTOM BAR, ASSERTED ON ITS DATA (#110, ADR-0038).

   "Every destination is two taps away" is a claim about a TABLE, so it is held
   there rather than by clicking through a browser: a destination is one tap if the
   bar is a link to it, two if it is a row in a group's sheet, and the top bar and
   the avatar carry the rest. A route added to `NAV_ITEMS` that none of those can
   reach fails here, which is the failure that would otherwise be found by a reader
   on a phone.
--------------------------------------------------------------------------- */

const taps = (href: string): number | undefined => {
  for (const e of BOTTOM_BAR) {
    if (e.kind === "link" && e.item.href === href) return 1;
    if (e.kind === "group" && e.group.items.some((i) => i.href === href)) return 2;
  }
  if (href === SOURCES.href) return 1;            // the top bar's status link
  if (href === IMPORT.href) return 1;             // the top bar's Import control
  if (AVATAR_MENU.some((i) => i.href === href)) return 2; // avatar, then the item
  return undefined;
};

test("THE BAR IS OVERVIEW, THEN THE GROUPS IN THE SIDEBAR'S ORDER, THEN INSIGHTS", () => {
  assert.deepEqual(
    BOTTOM_BAR.map((e) => (e.kind === "link" ? e.item.key : e.group.key)),
    [OVERVIEW.key, ...NAV_GROUPS.map((g) => g.key), INSIGHTS.key],
  );
  assert.deepEqual(BOTTOM_BAR.map((e) => e.kind), ["link", ...NAV_GROUPS.map(() => "group"), "link"]);
});

test("IT HOLDS FIVE AT MOST: a sixth group is a decision about the groups, not a smaller font", () => {
  assert.ok(BOTTOM_BAR.length <= BOTTOM_BAR_MAX, `${BOTTOM_BAR.length} entries`);
});

test("A GROUP'S SHEET IS ITS `items`, THE LIST THE SIDEBAR DRAWS: there is no second one", () => {
  for (const e of BOTTOM_BAR) {
    if (e.kind !== "group") continue;
    const same = NAV_GROUPS.find((g) => g.key === e.group.key);
    assert.strictEqual(e.group, same, `${e.group.key} is a copy of the group, not the group`);
  }
});

test("EVERY DESTINATION THE SIDEBAR DRAWS IS WITHIN TWO TAPS, and Settings and Account too", () => {
  for (const item of [...NAV_ITEMS, IMPORT, SETTINGS_SECTION, ACCOUNT_SECTION]) {
    const n = taps(item.href);
    assert.ok(n !== undefined && n <= 2, `${item.label} (${item.href}) is ${n ?? "not"} reachable in two taps`);
  }
});

test("EVERY GROUP HAS ITS OWN MARK: a button with no icon is a word on its own in a row of icons", () => {
  for (const g of NAV_GROUPS) assert.ok(g.icon, `${g.key} has no icon`);
});

/* --- the top bar's Sources link ------------------------------------------------- */

test("THE SOURCES LINK SAYS 'Data current' AT ZERO STALE, AND HOW MANY OTHERWISE", () => {
  assert.deepEqual(sourcesStatus({ review: 3, stale: 0 }), { text: "Data current", tone: "muted" });
  assert.deepEqual(sourcesStatus({ review: 0, stale: 2 }), { text: "2 stale", tone: "warn" });
});

test("IT SAYS THE SAME WORDS AS THE SIDEBAR'S COUNT, from the same slot", () => {
  assert.equal(sourcesStatus({ review: 0, stale: 4 }).text, RAIL_COUNT_SLOTS.stale.text(4));
});

test("A COUNT THE FRAME DID NOT LOAD IS NEVER 'CURRENT'", () => {
  const s = sourcesStatus({ review: 0 });
  assert.equal(s.text, "Sources");
  assert.notEqual(s.text, "Data current");
});
