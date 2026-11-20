<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/khipu-lockup-dark.svg">
    <img alt="Khipu" src="public/brand/khipu-lockup.svg" height="72">
  </picture>
</p>

# Khipu

**A self-hosted wealth-management app that never shows a number it cannot defend.**
It pulls your accounts from your banks and brokers, keeps one honest record of your
cashflow, net worth and portfolio, and tells you what to do about it, on a machine
you control.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.png">
  <img alt="The Khipu overview: net worth, then what is worth acting on" src="docs/assets/screenshots/overview-light.png">
</picture>
</p>

<table>
  <tr>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/cashflow-dark.png">
  <img alt="Cashflow: where the money goes, by category" src="docs/assets/screenshots/cashflow-light.png">
</picture></td>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/portfolio-dark.png">
  <img alt="Portfolio: market value against cost basis, and returns" src="docs/assets/screenshots/portfolio-light.png">
</picture></td>
  </tr>
  <tr>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/transactions-dark.png">
  <img alt="Transactions, filtered and categorised by rules" src="docs/assets/screenshots/transactions-light.png">
</picture></td>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/insights-dark.png">
  <img alt="Insights: what the numbers say, ranked" src="docs/assets/screenshots/insights-light.png">
</picture></td>
  </tr>
</table>

## What it does

- **Cashflow.** Income, spending by category and bucket, a savings rate, and a
  typical month that ignores a month still being filled in.
- **Net worth.** Accounts, investments, crypto, property and loans in one figure,
  converted into your currency at the rate on the date of each valuation.
- **Portfolio.** Allocation, concentration, dividends, and time-weighted and
  money-weighted returns, computed from your trade history.
- **Everything else you would expect to need:** budgets, goals, subscriptions with the
  last day you can cancel, property, employee equity, and a jurisdiction pack per
  country for tax.
- **An API and an MCP server**, so your own scripts and agents can read the same
  figures, with exactly the permissions you grant.

## What it refuses to do

A wrong figure in a finance app is worse than a missing one, because you act on it.
So Khipu is built around saying "I do not know" out loud.

- **It tells a gap in the data from a gap in the finances.** "We have not imported
  that account" and "you have none" are different facts, and the page says which.
- **It shows a conflict instead of resolving it.** If a manual valuation and a
  computed one disagree by 10%, something is wrong with the inputs. Picking one hides
  it.
- **It withholds a return until it can defend it.** A portfolio return needs every
  position priced and the trade history behind it. A dash always comes with the reason.
- **It says nothing about a country it does not know.** Left to guess a tax regime, a
  model reaches for the one it knows best and is confident about an allowance you do
  not have.
- **It never lets a model do arithmetic or categorise your transactions.** Allocation,
  returns and drawdown are computed in code. A model may propose a rule you approve once;
  from then on a plain pattern match does the work, the same way every time, so the same
  data always gives the same totals.

The reasoning, and the incidents behind each rule, are in
[docs/concepts/architecture.md](docs/concepts/architecture.md).

## Try it in 2 minutes

Load an invented household (eighteen months of accounts, a card, a broker, crypto,
two properties, equity, pensions and goals) and look around before connecting
anything of your own. You need Node 22 and npm.

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu
npm install
npm run seed:demo        # creates data/khipu.db with the demo household
npm run dev              # http://localhost:3000
```

The demo loads only into an empty database, so it can never mix with real data. To
keep it beside a real database, use `KHIPU_DB=data/demo.db` for both commands.
[More on the demo](docs/getting-started/demo.md).

## Run it for real

You need Docker with Compose. The example file starts the published app image, a
Postgres and the migration job:

```bash
git clone https://github.com/italolelis/khipu.git
cd khipu

mkdir -p deploy/secrets
openssl rand -hex 24 > deploy/secrets/db_password
chmod 0644 deploy/secrets/db_password

docker compose -f deploy/compose.yaml up -d      # http://localhost:3000
```

It starts in **single-user mode**: no login page, and whoever can reach the port is
the reader. That is right for a laptop, a home server or anything behind a VPN, so the
port is published on loopback only. To let others in, or to reach it without a VPN,
[configure sign-in](docs/self-hosting/oidc.md) with an OIDC provider you already run
(Authelia, Keycloak, Authentik) or with [Auth0](docs/self-hosting/auth0.md).

**Where the data lives.** Khipu has two storage adapters, chosen with `DATABASE_ADAPTER`:
`sqlite` (one file, `data/khipu.db`) for local use and development, and `postgres` for
production. The published images run on Postgres only. Why there are two, and what that
costs, is [ADR-0004](docs/adr/0004-postgres-is-production-and-sqlite-is-the-test-store.md).

Then [import your first account](docs/getting-started/first-import.md). Back up the
database and the encryption key together ([backups](docs/self-hosting/backups.md)),
and read [deploying](docs/self-hosting/deploy.md) before you put it on a network.

## Supported banks and brokers

Where an institution offers a connection, use it: set it up once under **Settings,
Connections** and Khipu stays current. Otherwise, download a statement and drop it on
the **Import** page; Khipu works out which institution it came from. Re-importing an
overlapping file never double-counts.

| Institution | Route | Guide |
|---|---|---|
| bunq | Connect | [bunq](docs/guides/import/bunq.md) |
| Trading 212 | Connect | [Trading 212](docs/guides/import/trading-212.md) |
| Kraken | Connect | [Kraken](docs/guides/import/kraken.md) |
| Binance | Connect | none yet |
| Wise | Statement file | [Wise](docs/guides/import/wise.md) |
| ING (Germany) | Statement file | [ING](docs/guides/import/ing.md) |
| N26 | Statement file | [N26](docs/guides/import/n26.md) |
| American Express | Statement file | [American Express](docs/guides/import/american-express.md) |
| Trade Republic | Statement file | [Trade Republic](docs/guides/import/trade-republic.md) |
| Degiro | Statement file | none yet |
| Nubank | Statement file | [Nubank](docs/guides/import/nubank.md) |
| bunq crypto | Statement file | [bunq crypto](docs/guides/import/bunq-crypto.md) |
| A pension plan | A simple CSV Khipu defines | none yet |

Missing yours? Adding an institution is one adapter file plus one registry line
([CONTRIBUTING.md](CONTRIBUTING.md#adding-a-bank-or-broker)), and you can
[ask for one](https://github.com/italolelis/khipu/issues/new/choose).

## AI is optional, and you can see what leaves

Khipu runs without any model. The AI features (a review of your portfolio, proposing
categorisation rules and savings goals) are opt-in, and Settings shows the exact text
of a request before you send it. Nothing else is sent anywhere except what a feature
you turned on needs:

| Service | What is sent | Needed for |
|---|---|---|
| Your banks and brokers | Your credentials, to their own official API | Importing accounts and transactions |
| Yahoo Finance | Instrument symbols | Daily prices and history |
| openFIGI | ISINs | Matching an instrument to its listing |
| Frankfurter (ECB) | Currency pairs | Exchange rates |
| OpenRouter | Aggregate figures, and instrument names for portfolio review | The AI features, which are optional |

The app runs on a machine you control and has no third-party backend, but it is not
offline: price and exchange-rate lookups are what make a portfolio worth looking at.
Stored credentials are encrypted at rest with AES-256-GCM, with the key beside the
database, which protects against a stray copy and not against someone who already has
your machine ([encryption](docs/self-hosting/encryption.md)).

## Documentation

Start at [docs/README.md](docs/README.md). The short map:

| I want to | Read |
|---|---|
| Install it, try the demo, import my first account | [Getting started](docs/getting-started/install.md) |
| Run it properly: deploy, sign-in, backups | [Self-hosting](docs/self-hosting/deploy.md) |
| Look up an environment variable, a command, the API | [Reference](docs/reference/environment.md) |
| Understand why it is built this way | [Concepts](docs/concepts/architecture.md) and the [decision records](docs/adr/) |
| Know what is not built yet | [Roadmap](docs/roadmap.md) |

## Contributing and developing

Contributions are welcome, from a bug report with a sample file to a new bank adapter.
[CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the test loop and the commit rules;
read [AGENTS.md](AGENTS.md) before a first change, because it carries the reasons behind
the rules. Security issues go through [SECURITY.md](SECURITY.md), not a public issue.

Built with Next.js 16, React 19, TypeScript, Tailwind, EvilCharts on Recharts, Drizzle,
and SQLite or Postgres.

## License

[AGPL-3.0-or-later](LICENSE). You can run, study and change Khipu freely. If you offer a
modified version to others over a network, you must share your changes under the same
license.

## Why the name

A *khipu* was the knotted-cord record the Inca kept accounts on: quantities, stores and
tribute, held in a form only a trained keeper could read back. The *khipukamayuq* was the
one who kept it. That is the job here: take what is scattered across banks and brokers
and hold one legible record of it, your cashflow, your net worth and your portfolio, in
one honest picture.
