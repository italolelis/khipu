import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/* ---------------------------------------------------------------------------
   `/api` belongs to the public API (ADR-0009); the app's own route handlers —
   polls, background triggers, logos, the operator probe — live under `/internal`.

   A handler left under `/api` would be shadowed by, or would shadow, the public
   catch-all, and it would sit inside the namespace that promises a versioned,
   token-authenticated contract. Nothing at runtime says so until the spec lands,
   so this reads the tree.
--------------------------------------------------------------------------- */

const APP = join(process.cwd(), "src/app");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test("NO APP ROUTE HANDLER REMAINS UNDER /api: only the public API's own four", () => {
  /* khipu-private#239 put the API there. This list is deliberately the same four files that
     `src/api/__tests__/public-surface.test.ts` pins with the reason each is
     public; a fifth is a decision made in THAT file, and the old internal nine
     must never come back, so anything not in this list fails here too. */
  const api = join(APP, "api");
  const handlers = (existsSync(api) ? walk(api).filter((f) => /route\.[tj]sx?$/.test(f)) : [])
    .map((f) => f.slice(api.length + 1)).sort();
  assert.deepEqual(handlers, [
    "[[...path]]/route.ts", "docs/redoc.js/route.ts", "docs/route.ts", "openapi.yaml/route.ts",
  ]);
});

/* NINE SINCE #179 REMOVED `ai/snapshot`. ELEVEN SINCE THE OVERVIEW'S TIMEFRAME (October 2026), TEN SINCE ADR-0017: `overview/flow` returns
   one window of the money flow when the picker chooses it — a route handler and
   not an action, because an action's reply carries the re-rendered overview. */
test("THE NINE INTERNAL HANDLERS LIVE UNDER /internal", () => {
  const found = walk(join(APP, "internal"))
    .filter((f) => /route\.ts$/.test(f))
    .map((f) => f.slice(join(APP, "internal").length + 1))
    .sort();
  assert.deepEqual(found, [
    "db/route.ts", "jobs/[id]/route.ts", "jobs/route.ts", "logo/[domain]/route.ts",
    "overview/flow/route.ts", "prices/live/route.ts", "prices/refresh/route.ts", "rules/drift/route.ts",
    "securities/route.ts",
  ]);
});

/* ADR-0017: SYNCING IS THE READER'S ACT. `/internal/sources/refresh` fired on every page
   load and is gone; the one background trigger left is the price refresh. A
   handler would be the obvious way to bring it back, and so would a client
   call, so both are asserted on the source. */
test("NO CALLER ASKS THE SERVER TO CONSIDER A SOURCE SYNC", () => {
  /* `src/` only: the browser suite names the path to assert nothing requests it. */
  const offenders = walk(join(process.cwd(), "src"))
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("internal-routes.test.ts"))
    .filter((f) => /internal\/sources|considerSync/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders.map((f) => f.slice(process.cwd().length + 1)), []);
  const bar = readFileSync(join(process.cwd(), "src/components/chrome/job-status.tsx"), "utf8");
  assert.match(bar, /\/internal\/prices\/refresh/, "the price trigger is untouched");
});

test("NO CALLER STILL FETCHES AN OLD /api PATH", () => {
  /* `rules` is narrowed to the one path that moved: the public API (khipu-private#246) now
     owns `/api/rules`, so a bare `rules` would flag its own tests and clients. */
  const stale = /["'`]\/api\/(ai|db|jobs|logo|prices|rules\/drift|securities|sources)\b/;
  const offenders = [...walk(join(process.cwd(), "src")), ...walk(join(process.cwd(), "tests"))]
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith("internal-routes.test.ts"))
    /* THE PUBLIC API'S OWN TESTS NAME `/api/jobs` ON PURPOSE (khipu-private#247): a public
       operation now lives at the path an internal handler once did, and its tests
       call it by that path. The guard is for CALLERS in the app, which must use
       `/internal/*`; src/api/__tests__ is where the new surface is exercised. */
    .filter((f) => !f.includes("/src/api/__tests__/"))
    .filter((f) => stale.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});
