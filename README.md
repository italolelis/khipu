<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/khipu-lockup-dark.svg">
    <img alt="Khipu" src="public/brand/khipu-lockup.svg" height="72">
  </picture>
</p>

<p align="center">
  <b>Your whole financial life, on your own server.</b><br>
  Bank accounts, cards, investments, crypto and property, all in one place.
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="docs/getting-started/demo.md">Try the demo</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/github/license/italolelis/khipu"></a>
  <a href="https://github.com/italolelis/khipu/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/italolelis/khipu"></a>
  <a href="https://github.com/italolelis/khipu/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/italolelis/khipu/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/overview-dark.png">
    <img alt="The Khipu overview page" src="docs/assets/screenshots/overview-light.png">
  </picture>
</p>

Khipu pulls in your bank, card, broker and crypto accounts, sorts the
transactions, and shows you where your money goes and what you own. It runs on
your machine, and your financial data stays in your own database.

> [!NOTE]
> Khipu supports **Germany and Brazil** for now. The bank integrations, tax
> rules and property features are built for those two countries. Want yours?
> [Open an issue](https://github.com/italolelis/khipu/issues/new/choose) or
> [help add it](CONTRIBUTING.md).

## Features

**Spending**

- Every transaction, categorised by rules you write once
- Budgets, a savings rate, and what a typical month costs you
- Subscriptions, with the last day you can still cancel each one

**Wealth**

- Net worth across bank accounts, brokers, crypto, property and loans
- Portfolio allocation, dividends, and returns worked out from your actual trades
- Foreign currencies converted at the rate on the day, not today's
- Employee equity, pensions, goals and a retirement projection

**Everything else**

- Import a statement file, or connect an account once and it stays current
- Re-importing the same file never counts anything twice
- A REST API and an MCP server, with tokens you can limit
- Sign in through your own OIDC provider, through Auth0, or not at all on a home network
- A command palette on ⌘K or Ctrl K: jump to any page or account, or search every transaction
- Light and dark themes, and a privacy mode that hides the amounts on screen

## Khipu shows a dash before it shows a wrong number

A finance app that guesses is worse than one that admits it doesn't know,
because you make decisions on what it tells you. So:

- If one holding has no price yet, Khipu holds back your portfolio return
  instead of quietly computing it from the rest.
- "We haven't imported that account" and "you spent nothing" look different on
  screen.
- All the maths is plain code, so the same data gives the same totals every
  time. AI can suggest a categorisation rule or a savings goal for you to
  approve, but it never calculates a figure.

The longer version is in [what the numbers mean](docs/concepts/what-the-numbers-mean.md).

## Get started

You need Docker with Compose.

```bash
mkdir khipu && cd khipu
curl -o compose.yaml https://raw.githubusercontent.com/italolelis/khipu/main/deploy/compose.yaml
mkdir -m 700 secrets && openssl rand -hex 24 > secrets/db_password && chmod 644 secrets/db_password
docker compose up -d
```

Khipu is now running at <http://localhost:3000>. Open **Sources → Import** and drop
in a statement from your bank, or connect an account under **Sources →
Connections**. The
[first import guide](docs/getting-started/first-import.md) walks through it.

Out of the box there is no login, and the port only listens on your own
machine. That suits a laptop or a home server. Before you open it up to
anything else, [set up sign-in](docs/self-hosting/oidc.md) and read the
[deployment guide](docs/self-hosting/deploy.md).

> [!IMPORTANT]
> Khipu holds your whole financial picture and the credentials it uses to fetch
> it. Bank credentials are encrypted, but the key sits next to the database, so
> anyone with access to the server can read them. Run it on a machine you trust,
> and [back up](docs/self-hosting/backups.md) the database and the key together.

**Want to look around first?** Load an invented household with eighteen months
of history: see [the demo](docs/getting-started/demo.md). It needs Node.js
instead of Docker.

## Works with

bunq, Trading 212, Kraken and Binance connect directly. Wise, ING, N26,
American Express, Trade Republic, Degiro, Nubank and bunq crypto import from
their statement files. Each has a [step-by-step guide](docs/guides/import/).

All of these are banks and brokers used in Germany and Brazil. Your bank isn't
there? Adding one is a single file, and you can
[ask for it](https://github.com/italolelis/khipu/issues/new/choose) with an
anonymised sample export.

## Your data

Your accounts and transactions stay in your database. Khipu only reaches out
to:

- your banks and brokers, to fetch your own data
- Enable Banking, only for a bank you connect through your own bank application:
  account data flows from the bank to your Khipu through it, read-only, under a
  consent you give at the bank and can withdraw there. Its key is generated on your
  server and never leaves it
- Yahoo Finance, openFIGI and the European Central Bank, for prices and exchange
  rates (only instrument and currency codes are sent)
- an AI model through OpenRouter, only if you turn the AI features on, and you
  can read the exact text it would send before you send it

## More screenshots

<table>
  <tr>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/cashflow-dark.png">
      <img alt="Cashflow: one month, and where every euro went" src="docs/assets/screenshots/cashflow-light.png">
    </picture><br><sub><b>Cashflow</b>: one month, and where every euro went</sub></td>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/portfolio-dark.png">
      <img alt="Portfolio: allocation, priced to the day" src="docs/assets/screenshots/portfolio-light.png">
    </picture><br><sub><b>Portfolio</b>: allocation, priced to the day</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/transactions-dark.png">
      <img alt="Transactions: what is left to sort, one merchant at a time" src="docs/assets/screenshots/transactions-light.png">
    </picture><br><sub><b>Transactions</b>: what is left to sort, one merchant at a time</sub></td>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/insights-dark.png">
      <img alt="Insights: what is worth acting on, ranked by what it costs you" src="docs/assets/screenshots/insights-light.png">
    </picture><br><sub><b>Insights</b>: what is worth acting on, ranked by what it costs you</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/sources-dark.png">
      <img alt="Sources: every account, how it arrives and how fresh it is" src="docs/assets/screenshots/sources-light.png">
    </picture><br><sub><b>Sources</b>: every account, how it arrives and how fresh it is</sub></td>
    <td width="50%" valign="top"><picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/palette-dark.png">
      <img alt="The command palette: any page, account or search, from the keyboard" src="docs/assets/screenshots/palette-light.png">
    </picture><br><sub><b>The command palette</b>: any page, account or search, from the keyboard</sub></td>
  </tr>
</table>

Every figure in these is from the [demo household](docs/getting-started/demo.md), which is invented.

## Documentation

- [Getting started](docs/getting-started/install.md): install, the demo, your first import
- [Self-hosting](docs/self-hosting/deploy.md): deployment, sign-in, backups, encryption
- [Reference](docs/reference/environment.md): environment variables, commands, the API
- [How it's built](docs/concepts/architecture.md) and the [decision records](docs/adr/)
- [Roadmap](docs/roadmap.md)

## Contributing

**Found a bug?** [Open an issue](https://github.com/italolelis/khipu/issues/new/choose).
A sample file that shows it, with your own details removed, helps a lot.

**Want to add your bank or fix something?** Start with
[CONTRIBUTING.md](CONTRIBUTING.md). Read [AGENTS.md](AGENTS.md) before your first
change: it explains why the rules are what they are, for humans and coding
agents alike.

**Found a security problem?** Please don't open a public issue. See
[SECURITY.md](SECURITY.md).

## License

[AGPL-3.0-or-later](LICENSE). You can run, change and share Khipu freely. If you
offer a modified version to others over a network, you share your changes too.

## Why "Khipu"?

A khipu is a cord of knotted strings the Inca used to keep accounts: harvests,
stores, taxes. The keeper who could read it back was the *khipukamayuq*. This
app does the same job for your money.
