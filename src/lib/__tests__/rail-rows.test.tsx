import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

mockNavigation("/");

const { SectionRail } = await import("@/components/chrome/sidebar");
const { NAV_ITEMS } = await import("@/lib/navigation");

/* ---------------------------------------------------------------------------
   Every registered section is a row you can actually see.

   THIS TEST EXISTS BECAUSE `/insights` SHIPPED WITHOUT ONE. The route was added
   to `NAV_ITEMS`, which made it resolvable — `navItem()` found it, the app bar
   named it, `frame.test.ts` asserted its position in the list, the page-contract
   loop walked it and it passed. It had no row in the rail, because the rail draws
   the ungrouped entries by NAME (`row(OVERVIEW)`, `row(IMPORT)`) and maps only
   `NAV_GROUPS`. Twelve green guards and the only way to reach the page was to
   type the URL.

   THE HOLE IS THE SHAPE OF THE RAIL, NOT AN OVERSIGHT IN ONE OF THEM. Every
   existing check reads the DATA — `navigation.ts` is a list, and a list that
   contains a thing is not a list that renders it. Nothing rendered the component
   and compared the two, so the gap between "registered" and "drawn" was
   unobservable in principle.

   IT IS A UNIT RENDER RATHER THAN A BROWSER ONE. The browser suite has rail
   tests, and they are about geometry — whether a submenu fits on screen at a
   measured width. This is about existence, which is a claim about markup and
   belongs where markup is cheap.
--------------------------------------------------------------------------- */

test("EVERY READY SECTION HAS A ROW IN THE RAIL, not merely an entry in the list", () => {
  const html = render(<SectionRail open onToggle={() => {}} />);

  const missing = NAV_ITEMS
    .filter((i) => i.status === "ready")
    .filter((i) => !html.includes(`href="${i.href}"`));

  assert.deepEqual(missing.map((i) => `${i.label} (${i.href})`), [],
    "these sections are registered in NAV_ITEMS and draw no row — reachable only by URL");
});

test("and every row in the rail is a section the app knows about", () => {
  /* The other direction, which catches a hand-written `<Link>` that drifted from
     the registry — a row whose label and destination nothing else in the app
     agrees with. */
  const html = render(<SectionRail open onToggle={() => {}} />);
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)]
    .map((m) => m[1]!)
    .filter((h) => h.startsWith("/") && !h.includes("?") && !h.includes("#"));

  const known = new Set(NAV_ITEMS.map((i) => i.href));
  const strays = [...new Set(hrefs)].filter((h) => !known.has(h));

  assert.deepEqual(strays, [], "the rail links somewhere NAV_ITEMS does not name");
});
