# Command line

Every command is an `npm run` script in `package.json`, run from a checkout. A
container image has no npm, so for a deployment most of these are not available
and not needed: the app does its own syncing, and the migration job is a separate
image ([Deploying](../self-hosting/deploy.md)).

The scripts that write to the database name an Actor and go through the same
Operations as the app and the API, so what they change is audited like anything
else. Before running one against a database that holds your real data, take a
backup ([Backups](../self-hosting/backups.md)).

## Run it

| Command | What it does |
|---|---|
| `npm run dev` | Development server on port 3000. Asks for a login only when a sign-in provider is configured. |
| `npm run preview` | **The way to look at the app**: a production build on real data with no login and no automatic price or bank pulls. `PORT=3300 npm run preview` for a second one. |
| `npm run build` | Typecheck and production build. |
| `npm run start` | Serve a finished build. |
| `npm run mcp` | Build and start the [MCP server](api.md#the-mcp-server) on stdio. |

## Database

| Command | What it does |
|---|---|
| `npm run db:push` | Create or update the SQLite database from the schema, with a backup and a row-count check around it. Refuses `--force`. |
| `npm run seed:demo` | Fill an **empty** database with the invented demo household, through the Operations. Refuses any database that already has a user. See [the demo](../getting-started/demo.md). |
| `npm run db:studio` | Open Drizzle Studio on the database. |
| `npm run migrate:pg` | Apply the Postgres migration chain to the database the environment names. `-- --status` reads the version and changes nothing. |
| `npm run schema:check` | What the real SQLite database actually is, against what the schema says. |
| `npm run verify:snapshot -- --source <db> --restore <db>` | Compare two Postgres databases: row counts for every table and every sequence. Run it after a restore. |
| `npm run pg:up` / `pg:down` | Start or stop the local development Postgres from the root `compose.yaml`. |

## Getting data in and keeping it right

| Command | What it does |
|---|---|
| `npm run import -- --list` | List the source adapters. |
| `npm run import -- <adapter> [YYYY-MM-DD]` | Pull one connected source, by default the last 90 days, or from a date. The same importer the app uses. |
| `npm run backfill -- <sourceId>` | Pull a source's full history, ignoring the routine window. Slow and rate-limited. |
| `npm run prices` | Resolve, fetch and revalue: the usual market-data run. `-- list` shows what each security resolved to; `-- set <securityId> <symbol>` overrides a bad mapping. |
| `npm run rules` | List categorisation rules. `-- seed` installs the starter set, `-- add "<pattern>" "<Category>" [bucket]` adds one, `-- apply` re-runs all rules over history. |
| `npm run crypto:check` | Price a coin against the live exchange and a copy of the database, to confirm what no fixture can. |
| `npm run seed` / `npm run validate` | Seed from, or validate, a dashboard JSON file. Developer tools. |

## Sign-in

| Command | What it does |
|---|---|
| `npm run auth0:tenant` | Read the Auth0 tenant and print what would change; `-- --apply` applies it. [Auth0](../self-hosting/auth0.md). |
| `npm run auth0:branding`, `auth0:mfa` | Older single-purpose tenant scripts, `-- --dry` first. |
| `npm run passkeys:update` | Refresh the committed list that names each passkey's app. |

## Checks and tests

| Command | What it does |
|---|---|
| `npm run test:unit` | The fast loop: Node's test runner over `src/**/__tests__` on a throwaway SQLite file. No daemon. |
| `npm test` | Playwright smoke tests against a production build. |
| `npm run test:pg` | The unit suite on Postgres, by hand. Needs `npm run pg:up`. |
| `npm run screens` | Capture every page at two sizes in both themes into `tests/__screens__/`. Real balances end up in those images, so they are gitignored. |
| `npm run lint` | `oxlint` plus the OpenAPI lint. |
| `npm run api:check` | Lint the API spec and confirm the generated types match it. |
| `npm run migrations:check` | Apply the migration chain to an empty database and diff it against the schema. |
| `npm run hooks` | Install the Conventional Commits `commit-msg` hook. |

## One-off tools

`migrate:mt`, `migrate:fk`, `migrate:data` and `verify:data` (the historic move from
a single-tenant SQLite file to multi-tenant Postgres), `valuation:check` and
`plan:check` (a live call to the model for one property or plan document) and the
`migrations:generate` and `schema:parity` developer checks are described in the
header comment of each script under `scripts/`.
