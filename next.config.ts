import type { NextConfig } from "next";
import { topVersion } from "./src/db/migrate";
import { movedRedirects } from "./src/lib/moved-routes";
import { MAX_UPLOAD_BODY_BYTES } from "./src/lib/sources/upload-limit";

/* ---------------------------------------------------------------------------
   THE SCHEMA VERSION THE IMAGE SHIPS, DECIDED HERE BECAUSE HERE IS BUILD TIME.

   `/ready` compares what the database has applied against what this build
   expects, and the two halves of that comparison come from completely
   different places on purpose. The applied version is a query, asked fresh on
   every probe. The expected version is a property of the ARTIFACT — known when
   the image is built, incapable of changing afterwards, and therefore wrong to
   read at runtime.

   SO THE MIGRATION FILES DO NOT GO IN THE IMAGE, and that is the point rather
   than an economy. `migrationsIn` says it outright: "nothing in a route ever
   reads a migration", and a route that did would need the whole directory
   traced into the standalone output plus a `turbopackIgnore` on the read — the
   arrangement `outputFileTracingIncludes` below exists to work around for the
   `.sql` queries, which is enough of that for one repository. Baking an integer
   costs nothing and cannot go stale: an image and its expected version are the
   same artifact.

   THE POSTGRES CHAIN IS THE ONE STAMPED, because Postgres is what production
   runs. The two chains are kept in lockstep by `migrations:generate` and
   `npm run migrations:generated`, and `health.test.ts` asserts they agree on
   the highest version — in the suite rather than here, because a build that
   fails over a test's business is a build that cannot be debugged.
--------------------------------------------------------------------------- */
const schemaVersion = topVersion("migrations/postgres");

const config: NextConfig = {
  /* REQUIRED BY THE DISTROLESS IMAGE, which is the only reason it is set.
     ADR-0004 named this as a prerequisite and left it unset. Standalone output
     emits a `server.js` plus only the `node_modules` the tracer proved were
     reachable, which is what lets the production image be a Node runtime and
     this application and nothing else — no npm, no package manager, nothing to
     `npm install` at boot. See `Dockerfile`. */
  output: "standalone",

  /* INLINED AT BUILD, READ AT RUNTIME BY `/ready`. `env` substitutes the value
     into the bundle, so this is not a variable an operator can set to silence
     a version mismatch — which is the property that matters. An orchestrator
     that could override it could mark a container ready against any schema at
     all, and the one thing this endpoint exists to refuse is exactly that. */
  env: { KHIPU_SCHEMA_VERSION: String(schemaVersion) },

  /* KEPT OUT OF THE BUNDLE: `better-sqlite3` is a native module. */
  serverExternalPackages: ["better-sqlite3"],

  /* THE READ QUERIES ARE FILES, AND NEXT CANNOT TRACE A FILE IT DID NOT
     RESOLVE.

     ADR-0004 keeps the reporting queries as raw SQL in `.sql` files because
     "raw SQL pastes straight into `sqlc` when the backend moves to Go" — a
     query in a TypeScript template literal is not a file `sqlc` can be pointed
     at. `src/storage/sql.ts` reads them with `readFileSync`, relative to the
     working directory, carrying a `turbopackIgnore` for the reason that file and
     `src/lib/crypto.ts` both spell out at length: a computed `fs` path makes
     Turbopack give up and trace the WHOLE PROJECT into the bundle of whichever
     route reached it.

     Which leaves the queries traced by nothing. The standalone output copies
     what the tracer found, so without these two lines the image contains the
     adapters and not their queries, and every report fails with ENOENT on the
     first request — a failure that appears only in the image, only at runtime,
     and only on the pages that read. Naming the directories is the whole fix.

     BOTH DIALECTS ARE INCLUDED THOUGH THE IMAGE RUNS ONE, and that is
     deliberate rather than lazy. These are a few kilobytes of text; the thing
     worth excluding from the image is the SQLite DRIVER, which is a native
     module and which khipu-private#149 moves to devDependencies. Listing only the Postgres
     directory here would make the SQLite adapter fail in a NEW way in
     production — a missing query rather than a missing driver — which is a
     worse error message for the same outcome. */
  outputFileTracingIncludes: {
    "/**": ["./src/storage/sqlite/sql/*.sql", "./src/storage/postgres/sql/*.sql"],
    /* THE PUBLIC API'S SPEC AND ITS REFERENCE BUNDLE, read at run time with
       `readFileSync` from `src/api/spec.ts` and `src/api/docs.ts`. Same reason as
       the queries above: the tracer cannot follow a path it did not evaluate, so
       without these the image has the dispatcher and no contract, and every
       `/api` request fails — only in the image. Narrowed to `/api` so no
       page's trace grows by a megabyte of bundle. (A glob, not the route's own
       `[[...path]]`, which a glob matcher would read as a character class.) */
    "/api/**": ["./api/openapi.yaml"],
    "/api/docs/**": ["./api/vendor/redoc/redoc.standalone.js"],
    /* --- #160 --- */
    /* THE SHARE IMAGE'S FONTS, read with `readFile` by `src/views/WrappedShare.tsx`:
       TTF copies of the design's OFL faces, because Satori cannot read woff2. Same
       reason as above; without them every share fails with ENOENT in the image. */
    "/insights/wrapped/**": ["./src/wrapped/designs/*/fonts/*.ttf"],
    /* --- end #160 --- */
  },

  /* THE TRACER PUTS THE SQLITE DRIVER BACK, AND khipu-private#149 DOES NOT STOP IT.

     This was measured, not reasoned about. khipu-private#149 moved `better-sqlite3` to
     devDependencies so that a production install omits it, and that holds for
     `npm ci --omit=dev --omit=optional`. It does nothing here: a standalone
     build needs the dev dependencies to build AT ALL, so the driver is present
     when the tracer runs, `src/storage/index.ts` reaches it through a dynamic
     `import()` — which the tracer DOES follow, unlike the static-graph walk in
     `adapter-boundaries.test.ts` — and `serverExternalPackages` above then
     guarantees it is copied as a real package rather than bundled away.
     Verified by building and looking: `.next/standalone/node_modules/
     better-sqlite3`, with a native `prebuilds/*.node` inside it.

     So the distroless image carried a native SQLite driver, which is the exact
     thing khipu-private#150's "no SQLite driver" criterion is about and the exact thing
     ADR-0004 claims excluding from the image makes unreachable. Pruning it in
     the Dockerfile was the alternative and is worse: distroless has no shell,
     so the `rm` has to happen in a builder stage, which puts a load-bearing
     correctness step in a place nobody reads and no test can see.

     EXCLUDING IT HERE IS SAFE BECAUSE PRODUCTION IS POSTGRES. The standalone
     output is the production artifact only; `npm run dev` and `next start` read
     `.next/` and the repository's own `node_modules`, so the SQLite adapter is
     untouched for development and for the test suite. A standalone build run
     with `DATABASE_ADAPTER=sqlite` would fail to load the adapter — correctly,
     and with the refusal `src/storage/sqlite/client.ts` already writes.

     `sharp` IS THE OTHER UNUSED NATIVE MODULE AND IT IS NOT LISTED HERE,
     because no exclusion reaches it. It is Next's own image-optimisation
     dependency, which nothing in this app uses — no component imports
     `next/image`; the only mention of the string in `src/` is a path in
     `proxy.ts`'s matcher — and AGENTS.md already records it as "an OPTIONAL
     dependency of Next that this app never invokes". But Next COPIES it into
     the standalone output by its own path rather than reaching it through the
     tracer, so it survives both `node_modules/@img/**` and
     `**\/node_modules/@img/**`; both were tried and the `.node` binary was
     still there afterwards.

     SO IT IS DELETED IN THE `Dockerfile`, WHICH IS THE ALTERNATIVE THIS BLOCK
     REJECTS FOUR PARAGRAPHS UP — and the difference is that for `sharp` there
     is no declarative option to prefer. `--omit=optional` at install time was
     the first attempt and it broke the build outright: omitting optional
     packages also drops `detect-libc`, so `prebuild-install` cannot pick a
     prebuilt `better-sqlite3` and the install falls back to node-gyp on a base
     image with no C toolchain. What the Dockerfile does instead is
     `rm -rf .next/standalone/node_modules/@img` in the SAME `RUN` as the
     build, followed by a `find` for `*.node` that fails the build if any
     native module survives.

     THAT GATE IS WHAT ANSWERS THE OBJECTION ABOVE. The complaint against
     pruning was "a place nobody reads and no test can see"; a prune whose
     result is asserted in the same layer cannot silently stop working, because
     the image does not build. */
  /* Route traces only. The proxy's trace is written without this list, and the
     proxy reaches the store for the sign-out cutoff, so the `Dockerfile` removes
     the driver from the standalone output as well; its native-module gate fails
     the build if either step ever stops working. */
  outputFileTracingExcludes: {
    "/**": ["node_modules/better-sqlite3/**"],
  },

  experimental: {
    /* A PLAN DOCUMENT IS BIGGER THAN A SERVER ACTION'S DEFAULT BODY.
       Next caps an action's payload at 1 MB, and `readPlanText` refuses at 8 MB
       — so a perfectly ordinary 3 MB contract failed somewhere between the two,
       with a framework error rather than the sentence this app wrote for it. The
       two numbers have to agree, and the app's own limit is the one that gets to
       explain itself.

       THE STATEMENT UPLOAD IS THE ONLY ONE NOW, AND THIS NUMBER IS DERIVED
       FROM IT (khipu-private#249). It said "8mb" while `previewStatement` refused at 10 MB, so
       a 9 MB export was stopped by the framework before any sentence of ours ran.
       The cap now comes from `MAX_UPLOAD_BODY_BYTES` — the Statement limit the
       Service and the API enforce plus a megabyte of multipart framing — so the
       two cannot drift. */
    serverActions: { bodySizeLimit: MAX_UPLOAD_BODY_BYTES },

    /* SECURITY RELEASES ONLY, when an agent-driven upgrade is offered. Set
       during the 16.4.1 -> 16.4.6 advisory fix: a finance app takes a patch
       that closes a hole, not a canary or a future default it did not ask for. */
    agentUpgrade: "security",
  },
  /* A PAGE THAT MOVED TO ANOTHER SECTION, from the one list in `lib/moved-routes.ts`
     (re-exported by `lib/navigation.ts`). Permanent, query string kept, answered
     before the proxy. Why here and not in a page or the proxy is argued there. */
  redirects: async () => movedRedirects(),
  // This app is local-only and reads private financial data.
  headers: async () => [
    { source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
  ],
};
export default config;
