import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AVATAR_MENU, INSIGHTS, NAV_ITEMS, RAIL_COUNT_ROWS, SETTINGS_SECTION, ACCOUNT_SECTION,
  navItem, railCount,
} from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   THE RAIL'S COUNTS, ASSERTED ON THEIR DATA (#102, ADR-0038).

   A count in the rail is a promise that something is waiting, so the claims are
   about WHICH rows may carry one and WHEN: Transactions while its Review queue has
   rows and never at zero, and Insights never. The last is a refusal with a
   history — `docs/concepts/design.md` § Patterns to refuse names the persistent
   badge that means nothing — and a refusal that no test holds is a refusal the
   next contributor argues away. Read from the table `sidebar.tsx` draws, so a row
   cannot be given a count by a hand-written `<span>` that this never sees.
--------------------------------------------------------------------------- */

test("TRANSACTIONS SHOWS THE REVIEW QUEUE'S COUNT WHILE IT HAS ROWS, AND NOTHING AT ZERO", () => {
  assert.deepEqual(railCount("transactions", { review: 35 }), { text: "35", tone: "muted" });
  assert.equal(railCount("transactions", { review: 0 }), null,
    "a zero is a badge that means nothing: the row must go quiet");
});

test("INSIGHTS NEVER CARRIES A COUNT, whatever it is handed", () => {
  assert.ok(!(INSIGHTS.key in RAIL_COUNT_ROWS), "Insights has been given a count slot");
  assert.equal(railCount(INSIGHTS.key, { review: 17, stale: 3 }), null);
  assert.equal(railCount("overview", { review: 17, stale: 3 }), null,
    "a row with no slot must not borrow another row's number");
});

test("A COUNT IS ONLY ON A ROW THE RAIL DRAWS", () => {
  const drawn = new Set(NAV_ITEMS.map((i) => i.key));
  const strays = Object.keys(RAIL_COUNT_ROWS).filter((k) => !drawn.has(k));
  assert.deepEqual(strays, [], "RAIL_COUNT_ROWS names a row that is not in the rail");
});

test("THE SECOND COUNT HAS ITS SLOT: stale Sources read in amber with their own word", () => {
  /* Fed by #103, which adds the Sources row and its entry in RAIL_COUNT_ROWS. Only
     the slot is held here: it formats, it is a warning rather than a count, and at
     zero it is silent like the first. */
  assert.deepEqual(railCount("sources", { review: 0, stale: 1 }) ?? null, null,
    "no row draws it until the Sources ticket adds one");
  assert.deepEqual(
    railCount("sources", { review: 0, stale: 1 }, { ...RAIL_COUNT_ROWS, sources: "stale" }),
    { text: "1 stale", tone: "warn" });
  assert.equal(railCount("sources", { review: 0, stale: 0 }, { ...RAIL_COUNT_ROWS, sources: "stale" }), null);
});

test("SETTINGS AND ACCOUNT ARE BEHIND THE AVATAR, and neither is a rail row", () => {
  assert.deepEqual(AVATAR_MENU.map((i) => i.href), ["/account", "/settings"]);
  assert.ok(!NAV_ITEMS.includes(SETTINGS_SECTION), "Settings is still a row in the rail");
  assert.ok(!NAV_ITEMS.includes(ACCOUNT_SECTION), "Account is a row in the rail");
  assert.equal(navItem("settings"), undefined);
});
