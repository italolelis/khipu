# Dependencies, overrides and the bots that update them

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a short
> stub and a pointer here. Moved because it applies only in a specific
> situation, not on every change; keeping it out of the always-loaded
> `AGENTS.md` trims context without losing the reasoning.

These were bullets under `AGENTS.md` § Traps → Environment.

- **`package.json` has an `overrides` block, and it is not decoration.** Next
  vendors its own `postcss` — 8.4.31, still, in the latest 16.2.x — which
  carries two high advisories, so upgrading Next does not clear them and only
  an override does. `sharp` is the same shape one step further: an OPTIONAL
  dependency of Next that this app never invokes, because nothing here uses
  `next/image`. Neither was exploitable (postcss only ever sees the app's own
  CSS at build time), and both were pinned anyway — five open alerts train a
  reader to ignore the sixth. If a CSS build ever behaves oddly, this is the
  first thing to suspect and the easiest to test by deleting.

  **The `openapi-typescript` → `typescript` override (khipu-private#239) is a peer-range
  override, not a security one.** `openapi-typescript` declares `typescript ^5.x`
  as a peer and this repo is on `~6.0`, so `npm install` refuses with ERESOLVE.
  The override (`"typescript": "$typescript"`) tells npm to use the repo's own
  version for that package. It is safe because the tool only prints type syntax
  to a committed file, and it is checked by `npm run api:check`: if a TypeScript
  bump makes the generator misbehave, the drift check or the output fails. Drop
  the override once `openapi-typescript` widens its peer range to 6.

  **`esbuild` 0.18.20 is deliberately still there.** It arrives under
  `@esbuild-kit/core-utils`, a deprecated package that `drizzle-kit` still
  depends on at its own latest version, so no upgrade removes it. The advisory
  is about esbuild's DEV SERVER, which nothing here runs, and forcing a
  seven-minor jump on a dev-only transitive to silence a moderate alert is a
  worse trade than the alert.

  **SO THE ALERT IS DISMISSED AS `not_used`, WHICH IS THE OTHER HALF OF THAT
  DECIDING.** An advisory nothing will ever act on is not a reminder, it is
  noise — and the paragraph above already says five open alerts train a reader
  to ignore the sixth, which is an argument against leaving one standing
  permanently. **Re-open it if either premise fails**: if `drizzle-kit` drops
  `@esbuild-kit/core-utils` (then an upgrade exists and the trade changes), or
  if anything here ever runs `esbuild serve` (then the vulnerable surface is
  reachable and the dismissal is false). The reason is recorded on the alert
  itself, not only here.

  **Renovate raises the updates and merges its own PRs when CI is green**, so
  both decisions above are written into `renovate.json5` rather than left to be
  re-argued weekly: `postcss` and `sharp` are never grouped into a batch
  somebody skims, and `esbuild` is disabled outright. **Three things it will
  never merge on its own** — a major, because a green suite only proves nothing
  broke that somebody wrote a test for; anything under `better-sqlite3`, `pg`,
  `drizzle-orm` or `drizzle-kit`, because ADR-0004 keeps Postgres out of CI and
  a green tick says nothing about the adapter production runs (`npm run test:pg`
  before merging one); and nothing at all until the branch reports success,
  which is why `platformAutomerge` is off — this repository has no branch
  protection, so GitHub's own auto-merge would merge before CI had started.

  **DEPENDABOT'S UPDATES ARE OFF AND ITS ALERTS ARE ON, AND THAT SPLIT IS THE
  POINT.** Renovate reads the alert feed — `vulnerabilityAlerts` raises a fix
  with no schedule and no release-age delay — so leaving Dependabot's automated
  security updates enabled meant two bots opening the same PR against the same
  advisory, and a reader deciding which one to trust. Turning the ALERTS off
  instead would have been the wrong half: it is the input Renovate's security
  path runs on. `gh api /repos/<owner>/<repo>/automated-security-fixes` reports
  the state of the half that is off.
