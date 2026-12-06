# Contributing to Khipu

Thanks for helping. Khipu is a self-hosted wealth-management app whose first rule is
that it never shows a number it cannot defend, so most review comes down to one
question: could this change make a figure confidently wrong? Bug reports with a
sample file, a new bank adapter and a fix to a docs page are all welcome.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). A security
problem goes through [SECURITY.md](SECURITY.md), never a public issue.

## Read this first

**[AGENTS.md](AGENTS.md) before a first change.** It is long on purpose: every rule in
it carries the incident that caused it, because a rule without its reason gets deleted
the first time it is inconvenient. The architecture in one page is in
[docs/concepts/architecture.md](docs/concepts/architecture.md), the vocabulary is in
[GLOSSARY.md](GLOSSARY.md), and the decisions are numbered records in
[docs/adr/](docs/adr/). If a change goes against one, say so in the pull request and
write the new ADR.

## Set up

You need Node 22 and npm. Docker is needed only for the Postgres test run.

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu
npm install
npm run hooks            # install the git hooks: commit format, secret scan
```

Then a database to work against. For development, use the demo household, so you never
touch real finances:

```bash
KHIPU_DB=data/demo.db npm run seed:demo
KHIPU_DB=data/demo.db npm run dev        # http://localhost:3000
```

`npm run dev` is the development server (slow to start, and it leaks memory over a long
session; that is Next, not Khipu). **`npm run preview` is the way to look at a change**:
a production build on port 3200 with no login and no automatic bank or price pulls.
`KHIPU_DB=data/demo.db npm run preview`.

No sign-in provider configured means single-user mode, so there is no login to set up.

## The test loop

```bash
npm run test:unit        # the loop: node:test on SQLite, about a minute, no daemon
npm run lint             # oxlint plus the OpenAPI lint
npm run build            # typecheck and production build
npm test                 # Playwright smoke tests against a build, about 90 seconds
```

Before you open a pull request, `test:unit`, `lint` and `build` pass. `npm test` runs
in CI and is worth running locally if you touched a page.

`npm run test:pg` runs the unit suite on Postgres and needs `npm run pg:up` (Docker).
It is optional locally and worth running when you touched `src/storage/`, a SQL file or
a migration, because the two databases disagree in quiet ways (NULL ordering, integer
types) that a SQLite-only run cannot see.

Tests assert **structure, not figures**: the page renders, the order holds, no
placeholder reaches the screen where a value belongs. A test that pins a specific net
worth fails tomorrow for a reason that is not a bug.

## Rules that are easy to break

- **Never commit anything from `data/`**, and never a screenshot of real data. `data/` is
  one person's whole financial life. `npm run screens` writes real balances into
  `tests/__screens__/`, which is gitignored. Before you commit, confirm no `.db`,
  `.keyfile` or `.env.local` is staged.
- **No real figures, account names, IBANs or personal details** in code, comments,
  commit messages, tests, fixtures or docs. Invent them. "Found in testing" is enough;
  the amount is not needed to make the point.
- **Never run a schema change or a bulk write against a real database** without a
  `VACUUM INTO` backup and a row count before and after. AGENTS.md § Schema changes
  explains the incident. Use `npm run db:push`, never `drizzle-kit --force`.
- **A schema change is two declarations and a migration**: `src/db/schema.ts`,
  `src/db/schema.pg.ts` and the chain under `migrations/`. Do not hand-write a baseline;
  `npm run migrations:generate` derives it, and `npm run migrations:check` proves it.
- **Reuse the primitives** in `src/components/ui/` instead of hand-rolling a card or a
  table, and open every page with its figure ([docs/concepts/design.md](docs/concepts/design.md)).
- **A figure Khipu cannot defend is withheld with a reason**, not shown as zero or a dash.

## Commits and pull requests

Every commit subject is a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/),
at most 72 characters:

    <type>(<optional scope>): <description>

    Why the old behaviour was wrong, and how it hid.

The types are `feat fix perf refactor docs test build ci chore style revert`. The
`.githooks/commit-msg` hook enforces it locally, and CI checks the **pull request title**
the same way, because a squash merge puts the title on `main`. A breaking change is
`!` before the colon plus a `BREAKING CHANGE:` footer. The body explains the reasoning,
not the diff: what was wrong, why it was hard to see, what invariant the fix protects.

Every pull request carries **one release-note label**, which decides where it lands in
the notes: `enhancement`, `bug`, `performance`, `documentation`, `dependencies` or
`security`. A corrected figure is a `fix`, a patch release, and leads the notes. If you
cannot set a label yourself, say which one you mean and a maintainer will. The release
rules are in [docs/agents/releases.md](docs/agents/releases.md).

Keep a pull request to one change that can be reviewed in one sitting. A review that
costs more than the change has failed even if every finding is real, so send blockers
first and file the rest ([docs/agents/reviewing.md](docs/agents/reviewing.md)).

## Adding a bank or broker

One adapter file plus one registry line. Nothing else changes; if supporting your
institution makes you touch the importer, push that into the adapter.

1. Read the port, `src/lib/sources/types.ts`, and a neighbouring adapter of the same
   kind: `kind: "csv"` for a statement file, `"api"` for a connection.
2. Write `src/lib/sources/adapters/<institution>.ts` with `detect()` and `parse()` (files)
   or `test()` and `fetch()` (APIs). Return raw accounts, transactions and holdings;
   persistence, categorisation and idempotency live once, in the importer.
3. Give every row a **stable external id** from the export itself. Never one made from
   the row index: a different export range shifts every index and double-counts.
4. Check the raw payload before you sign a quantity. Brokers usually export sells already
   negative, and signing twice turns every disposal into a purchase.
5. Register it in `src/lib/sources/registry.ts`. Mind the order: `detectAdapter` takes
   the first match, so a loose detector can claim another institution's file.
6. Test it with an **invented** statement in the real format, never your own. Test the
   refusals too: a file it must reject, a row it must skip with a reason.
7. Add a guide under `docs/guides/import/` in the institution's own wording, and a row to
   [docs/guides/README.md](docs/guides/README.md).

If you cannot write the adapter but can describe the export, open an
[institution request](https://github.com/italolelis/khipu/issues/new/choose) with an
**anonymised** sample. Never attach a real statement.

## Declaring a country's tax forms

A Tax pack is a country's official forms, line by line, with the figure Khipu can
defend for each ([ADR-0036](docs/adr/0036-a-tax-pack-prepares-form-inputs-never-a-liability.md)).
A country's forms are declarations in its jurisdiction pack, `src/lib/tax/jurisdictions.ts`,
under `forms` (the type is `FormsPack` in `src/lib/tax/types.ts`). The Tax service,
the API and the pages read whatever a pack declares; adding a country, a form or a
line touches none of them.

1. Declare the **forms**: a stable key, the form's own untranslated name, a plain
   label, and whether it reads investments or property.
2. Declare each **line** once, independent of the year: its form, a plain label, an
   explanation, its kind, and a **rule** naming the statute or ruling it follows. A
   rule derives a Form input from the facts it is handed, or withholds it with the
   condition that would fill it. It never states the tax owed, and it never guesses.
3. Map each line to its **number and official label per year** (`lineMaps`). The forms
   are renumbered most years; a year with no map shows the line with no number rather
   than last year's.
4. Date every figure the statute sets (`rates`), and name the **documents** a line
   rests on, keyed by what the reader holds or does.
5. A rule needing a fact Khipu does not yet hand over adds a method to `TaxFacts` and
   its read in `taxFacts` (`src/services/tax.ts`), so the rule stays pure.
6. Test the rules as facts in, Form inputs out, with **invented** figures, and a
   worked example from the authority where one exists.

## Documentation

Docs live in `docs/`, indexed in [docs/README.md](docs/README.md). Match the house
style: **say why, not just what**, and name the alternative that was rejected. Plain
punctuation, no emojis. If a rule has a reason, the reason goes beside it.

## Questions

Open a [discussion or an issue](https://github.com/italolelis/khipu/issues). For a design
question, the numbered records in [docs/adr/](docs/adr/) usually already answer it.
