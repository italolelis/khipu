import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MOVED_ROUTES, movedRedirects, movedRouteProblems } from "@/lib/moved-routes";
import * as navigation from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   The moved-routes list, asserted on its data (#114).

   THE REAL LIST IS EMPTY until the tickets that move a route add their line, so
   the MECHANISM is tested with moves the test supplies, and the real list is
   held to the same rules so a line added tomorrow is checked with no test to
   edit. "A route exists" is read off `src/app` (a `page.tsx` or `route.ts`, route
   groups dropped, `[id]` standing for any one segment), because the claim is
   about addresses and the build is too slow a loop for it.
--------------------------------------------------------------------------- */

const APP = join(process.cwd(), "src/app");

/** Every route `src/app` serves, as segment lists; `null` is a dynamic segment. */
function appRoutes(dir = APP, trail: (string | null)[] = []): (string | null)[][] {
  const found: (string | null)[][] = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  if (entries.some((e) => e.isFile() && /^(page|route)\.tsx?$/.test(e.name))) found.push(trail);
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (/^\(.*\)$/.test(e.name)) found.push(...appRoutes(join(dir, e.name), trail));
    else if (/^\[.*\]$/.test(e.name)) found.push(...appRoutes(join(dir, e.name), [...trail, null]));
    else found.push(...appRoutes(join(dir, e.name), [...trail, e.name]));
  }
  return found;
}

const ROUTES = appRoutes();
function routeExists(path: string): boolean {
  const segs = path.split("/").filter(Boolean);
  return ROUTES.some((r) => r.length === segs.length && r.every((s, i) => s === null || s === segs[i]));
}

test("the route reader sees real routes and refuses invented ones", () => {
  // Its own reach first: a reader that finds nothing would pass every list.
  assert.ok(routeExists("/"));
  assert.ok(routeExists("/cashflow"));
  assert.ok(routeExists("/equity/12"), "a dynamic segment stands for any one value");
  assert.ok(!routeExists("/no-such-page"));
  assert.ok(!routeExists("/cashflow/no-such-tab/deeper"));
});

test("a redirect entry is permanent and carries the path both ways", () => {
  const moves = [{ from: "/old", to: "/cashflow" }, { from: "/older/thing", to: "/budget" }];
  assert.deepEqual(movedRedirects(moves), [
    { source: "/old", destination: "/cashflow", permanent: true },
    { source: "/older/thing", destination: "/budget", permanent: true },
  ]);
  assert.deepEqual(movedRedirects([]), []);
});

test("a sound list has no problems", () => {
  assert.deepEqual(movedRouteProblems([{ from: "/old", to: "/cashflow" }], routeExists), []);
});

test("EVERY LISTED PATH MAPS TO A ROUTE THAT EXISTS: a destination with no page is refused", () => {
  const problems = movedRouteProblems([{ from: "/old", to: "/nowhere" }], routeExists);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /not a route/);
});

test("a source that still has a page is refused, because the redirect would shadow it", () => {
  const problems = movedRouteProblems([{ from: "/budget", to: "/cashflow" }], routeExists);
  assert.match(problems.join("\n"), /still has a page/);
});

test("a chain, a self-move, a duplicate and pattern syntax are each refused", () => {
  const sentences = (moves: { from: string; to: string }[]) => movedRouteProblems(moves, routeExists).join("\n");
  assert.match(sentences([{ from: "/a", to: "/b" }, { from: "/b", to: "/cashflow" }]), /itself moved/);
  assert.match(sentences([{ from: "/cashflow", to: "/cashflow" }]), /onto itself/);
  assert.match(sentences([{ from: "/a", to: "/cashflow" }, { from: "/a", to: "/budget" }]), /twice/);
  assert.match(sentences([{ from: "/a/:id", to: "/cashflow" }]), /pattern syntax/);
  assert.match(sentences([{ from: "a", to: "/cashflow" }]), /start with/);
});

test("THE REAL LIST holds to the same rules, and the navigation table re-exports it", () => {
  assert.deepEqual(movedRouteProblems(MOVED_ROUTES, routeExists), []);
  assert.equal(navigation.MOVED_ROUTES, MOVED_ROUTES, "the table must expose the one list, not a copy");
});

test("/accounts MOVED TO /sources, and it is the table that says so (#103)", () => {
  /* Accounts has only its page (`app/accounts/` holds actions and is not a route), so
     the one exact path is the whole of the move. The redirect keeps a bookmark's
     query string, which Next passes through. */
  assert.deepEqual(MOVED_ROUTES.find((m) => m.from === "/accounts"), { from: "/accounts", to: "/sources" });
  assert.ok(movedRedirects().some((r) => r.source === "/accounts" && r.destination === "/sources" && r.permanent));
});
