# Commits, releases and versions

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a short
> stub and a pointer here. Moved because it applies only in a specific
> situation, not on every change; keeping it out of the always-loaded
> `AGENTS.md` trims context without losing the reasoning.

## Commits, releases and versions

**Every release is a SemVer tag with notes, and every commit says what kind of
change it is.** Those two sentences are one rule, because the second is what
makes the first possible without anybody keeping a changelog by hand.

### Conventional Commits, and why a finance app cares

`<type>(<optional scope>): <description>`, per
[conventionalcommits.org v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/).
The types in use here:

| Type | For |
|---|---|
| `feat` | something the reader can now do that they could not |
| `fix` | behaviour that was wrong — **including a figure that was wrong** |
| `perf` | same behaviour, measurably cheaper. Its own type because it is its own kind of risk |
| `refactor` | same behaviour, same cost, better shape |
| `docs` `test` `build` `ci` `chore` `style` `revert` | the rest, in the usual senses |

- **Scope is the area, lower-case**: `settings`, `prices`, `sql`, `db`, `ai`,
  `cashflow`. It is a hint to a reader of the notes, not a taxonomy to argue
  about.
- **A breaking change is `!` before the colon AND a `BREAKING CHANGE:` footer
  saying what breaks.** That footer is the only thing that decides a MAJOR
  bump, so a breaking change with no footer is a version number that lies.
- **72 characters, because these subjects BECOME the release notes.** GitHub
  truncates past that, and a sentence a reader cannot finish is worse than a
  shorter one.
- `.githooks/commit-msg` refuses anything else. Install the hooks:
  `npm run hooks`. Merges, reverts and fixups are skipped — git wrote those.

**What a type is NOT is a severity.** A one-character `fix` to a rule pattern
can change every month's savings rate, and a `feat` can touch nothing that is
already on screen. The body is where that is said.

### Semantic versioning, against what exactly

[SemVer 2.0.0](https://semver.org). **The public surface this project versions
is the thing an OPERATOR depends on**, because there is no published library:

- **MAJOR** — an upgrade that cannot be done by pulling the image. A schema
  migration that is not backwards compatible with the previous app version, a
  renamed or removed environment variable, a changed database adapter contract,
  a removed route or endpoint.
- **MINOR** — new capability, new adapter, new panel, new setting, and any
  migration that an older app version could still run against.
- **PATCH** — a wrong figure made right, a crash fixed, a page made faster.

**A corrected FIGURE is a PATCH and it is still the most important line in the
notes.** Say what the figure was, what it is now, and who should re-read a
number they acted on. The whole project exists so nobody acts on a wrong one;
a release that silently fixes one has told them nothing.

`package.json`'s `version` and the tag are the same number, `v` in front of the
tag: `0.1.0` and `v0.1.0`. **Bump the version in the release commit**, so the
tag has something to point at and the running app can report what it is.

### The notes are generated, and `.github/release.yml` shapes them

GitHub's own "generate release notes" walks the pull requests merged since the
previous tag and groups them by LABEL, following
[`.github/release.yml`](../../.github/release.yml) — the convention this repo follows
rather than inventing a changelog format. So:

- **A pull request carries one of the release-note labels**: `enhancement`,
  `bug`, `performance`, `documentation`, `dependencies`, `security`. Anything
  unlabelled lands under "Other changes", which is visible rather than silent.
  These are NOT the triage labels in `docs/agents/triage-labels.md` — those say
  who should pick an issue up, and grouping notes by that helps no reader.
- **Never hand-maintain a CHANGELOG file.** It is a second source of truth
  beside `git log` and goes stale in exactly the way this project refuses
  everywhere else — the same argument `db/queries.ts` makes about derived
  figures: derive it, do not store it.
- **Write the paragraph the generator cannot.** Generated sections are WHAT
  merged; the top of the notes says what the release IS, what an operator must
  do (a migration, a new variable), and which figures moved. A release that
  changes a number a reader has acted on says so in the first paragraph.

### A one-off data upgrade is a step the notes name

A release that corrects stored figures for rows an older version wrote has an
upgrade step beyond pulling the image, and the first paragraph of the notes says
so. Today's: **`npx tsx scripts/rebuild-internal-flags.ts`** (ADR-0026), run per
user after migration 000017. It is a dry run until `--apply`, it prints counts
and never amounts, and a second `--apply` writes nothing, so it is safe to repeat.
Rehearse it on a `VACUUM INTO` copy first and put the rehearsal's counts in the
notes beside the figures that move: income, spending, the savings rate. Name the
cost the ADR records, too: a flag set by hand before the audit log existed
(migration 000004) cannot be told from netting and is cleared, so that row
reappears as income or spending until it is flagged again.

### A release is not how main gets deployed

Every push to main that passes all checks publishes `main-<run number>-<commit>` for the
three images (`main-build` in `ci.yml`), and the owner's own deployment follows those tags.
So cut a release when there is something to tell other operators, not to ship a change.
**A merge to main reaches real data within minutes**: a migration there cannot wait for a
release to be rehearsed.

### Cutting one

```bash
# the version is part of the release commit, not of the tag
npm version <major|minor|patch> --no-git-tag-version
# on a MINOR or MAJOR bump, also move the default tag in deploy/compose.yaml
# (`${KHIPU_VERSION:-0.9}`): new installs copy that file, so a stale default
# quietly starts everyone on the previous minor
git commit -am "chore(release): v0.2.0"

# verify before tagging: the tag is the thing people pull
npm run build && npm run test:unit && npm test

git tag -a v0.2.0 -m "v0.2.0"
git push origin main --follow-tags
gh release create v0.2.0 --generate-notes --notes-start-tag v0.1.0 \
  --title "v0.2.0 — <what this release is>"
```

**Tag what you tested, and only after it is green.** A tag is the one reference
an operator pulls by name; moving one after the fact means two machines can
hold different code under one version, which is the same class of failure as a
stored aggregate disagreeing with its own transactions.
