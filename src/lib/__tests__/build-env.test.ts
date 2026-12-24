import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/* ---------------------------------------------------------------------------
   Two things about producing a correct build, asserted here because the only
   honest loop for either is a slow build whose complaint points somewhere else.

   ── ONE ──────────────────────────────────────────────────────────────────────

   A production build must not inherit NODE_ENV from whoever started it.

   THIS BUG WAS FOUND, WORKED AROUND, AND LEFT IN PLACE. The owner's shell
   exports `NODE_ENV=development`. `next build` then warns "You are using a
   non-standard NODE_ENV value" and carries on, React resolves its development
   build where the server renderer expects the production one, the dispatcher
   comes out null, and prerendering Next's OWN default error pages dies on:

     Error occurred prerendering page "/_global-error"
     TypeError: Cannot read properties of null (reading 'useContext')

   The failure names a page this repo does not contain, blames React internals,
   and disappears entirely on any machine whose shell is clean — which is why
   the first fix was `NODE_ENV: ""` in `.github/workflows/ci.yml`, with a
   comment saying it "means CI and a laptop agree". It did not. CI went green
   and the laptop stayed broken, so `npm test` could not run at all locally:
   the Playwright suite builds first, and the build was the thing failing. Two
   tickets shipped with their browser assertions unverified before anyone
   traced it back here.

   So the pin belongs to the BUILD, not to one caller of it. A build is a
   production build by definition; inheriting the ambient value is never what
   was wanted, and the version of this rule that lives in CI config is a version
   that only protects the machine that was already fine.

   ASSERTED HERE BECAUSE THE REAL LOOP IS TOO SLOW AND TOO LATE. Reproducing it
   properly means an eleven-second build in a polluted shell, which no unit
   suite is going to run — and the symptom it produces points at everything
   except the cause. A grep over the scripts costs a millisecond and fails in
   the one place that says what to do about it.
--------------------------------------------------------------------------- */

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
};

/** Does this command hand a `next build`/`next start` a pinned NODE_ENV? */
const pins = (cmd: string) => /\bNODE_ENV=production\b/.test(cmd);

test("EVERY PRODUCTION BUILD PINS NODE_ENV, so a developer's shell cannot change what is built", () => {
  const offenders = Object.entries(pkg.scripts)
    .filter(([, cmd]) => /\bnext (build|start)\b/.test(cmd))
    .filter(([, cmd]) => !pins(cmd))
    .map(([name, cmd]) => `${name}: ${cmd}`);

  assert.deepEqual(offenders, [],
    "a build or start script takes NODE_ENV from the shell, which is how "
    + `"/_global-error … useContext of null" comes back:\n${offenders.join("\n")}`);
});

test("and `dev` does NOT pin it, because a pinned dev server is a production one", () => {
  /* The over-correction, and it would be worse than the bug: `next dev` under
     NODE_ENV=production loses fast refresh and the development warnings, and
     nothing would say so. Pin the build; leave the dev server to Next. */
  assert.ok(pkg.scripts.dev, "no dev script");
  assert.ok(!pins(pkg.scripts.dev!), "the dev server must not be pinned to production");
});

test("THE BROWSER SUITE BUILDS AND SERVES UNDER THE SAME PIN, or it tests something else", () => {
  /* `playwright.config.ts` starts its own server — `npm run build` for the
     build, which the pin above covers, and then a BARE `next start`, which it
     does not. A production build served by a runtime that believes it is in
     development is the same mismatch one step later, and this is the suite
     whose whole point is running against a production build. */
  /* The pin lives in `scripts/preview-env.ts`, shared with `npm run preview`,
     so both halves are checked: the config spreads it, and it pins. */
  const config = readFileSync(join(ROOT, "playwright.config.ts"), "utf8");
  const webServer = config.slice(config.indexOf("webServer:"));
  assert.ok(webServer, "no webServer block in playwright.config.ts");
  assert.match(webServer, /\.\.\.PREVIEW_ENV/,
    "the Playwright web server does not spread PREVIEW_ENV, so it inherits the shell's NODE_ENV");
  const previewEnv = readFileSync(join(ROOT, "scripts", "preview-env.ts"), "utf8");
  assert.match(previewEnv, /NODE_ENV:\s*"production"/,
    "PREVIEW_ENV does not pin NODE_ENV, so both servers inherit the shell's");
});

test("A LOCAL PRODUCTION SERVER DOES NOT WRITE TO THE REAL DATABASE BY ITSELF", async () => {
  /* Both servers run against `data/khipu.db` unless told otherwise, and the app
     asks for a price pull on every page load. The flag is what turns that into
     a no-op; dropping it from a hand-typed command is how a look at a page
     becomes a sync. A bank sync is only ever the reader's act (ADR-0017). */
  const { PREVIEW_ENV } = await import("../../../scripts/preview-env");
  assert.equal(PREVIEW_ENV.KHIPU_NO_AUTO_PRICES, "1");
  assert.equal("KHIPU_NO_AUTO_SYNC" in PREVIEW_ENV, false, "the flag went with the trigger it switched off");
  assert.equal(pkg.scripts.preview, "tsx scripts/preview.ts",
    "`npm run preview` is the documented way to look at the app; it must use PREVIEW_ENV");
});

/* ---------------------------------------------------------------------------
   ── TWO ──────────────────────────────────────────────────────────────────────

   A RUNTIME DATA PATH MUST NOT BE HANDED TO THE FILE TRACER.

   Turbopack reads `fs` calls statically to work out which files a route needs
   shipped with it. Given `process.env.KHIPU_KEYFILE ?? "./data/.keyfile"` it
   cannot evaluate the branch, gives up, and traces the ENTIRE PROJECT into that
   route's deployment bundle. It says so only obliquely — "Encountered
   unexpected file in NFT list", naming `next.config.ts`, a file nothing in the
   trace imports — and it says it as a WARNING, so the build stays green and CI
   never notices. It sat there unnoticed until someone read the build output.

   `turbopackIgnore` is the right answer and not a silencing: a keyfile and a
   bunq session context are state this code CREATES at runtime, absent on a
   fresh install, and never build inputs. There is nothing there to trace.

   The rule is mechanical, so a grep can hold it: an `fs` call given anything
   other than a string literal is a path the tracer will try to resolve, and it
   must say not to.
--------------------------------------------------------------------------- */

const SRC = join(ROOT, "src");
const FS_CALLS = /\b(existsSync|readFileSync|writeFileSync|mkdirSync|chmodSync|readdirSync|statSync)\s*\(/g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      /* `__live__` is excluded for the same reason `__tests__` is, and it was
         missed because it did not exist when this scan was written: nothing in
         either directory is reachable from a route, so Turbopack never traces
         them and an unresolvable path in one cannot pull the project into a
         deployment bundle. They open scratch databases by computed path, which
         is exactly what the rule forbids in code that ships. */
      if (entry !== "__tests__" && entry !== "__live__") sourceFiles(path, out);
    } else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

test("AN FS PATH THE TRACER CANNOT RESOLVE SAYS SO, or it traces the whole project", () => {
  const offenders: string[] = [];

  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(FS_CALLS)) {
      // The first argument, up to the comma or the closing paren.
      const from = m.index + m[0].length;
      const arg = text.slice(from, from + 120).split(/,|\)/)[0]!.trim();
      // A literal is resolvable, so the tracer is right to look at it.
      if (/^["'`]/.test(arg)) continue;
      if (arg.includes("turbopackIgnore")) continue;
      offenders.push(`${file.replace(SRC, "src")}: ${m[1]}(${arg}…`);
    }
  }

  assert.deepEqual(offenders, [],
    "an fs call takes a path Turbopack cannot resolve and does not tell it to skip, "
    + `so the whole project lands in that route's trace:\n${offenders.join("\n")}`);
});
