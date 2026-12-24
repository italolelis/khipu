# Product

<!-- impeccable:product-schema 1 -->

The product truth design work reads first. It points at the documents that own
each subject rather than restating them: `AGENTS.md` for the rules and why they
exist, `docs/concepts/design.md` for the measured design reasoning, ADR-0039 for
the visual system, and `GLOSSARY.md` for the words.

## Platform

web

## Users

A technical self-hoster: one person, or one household, running Khipu on their
own machine or home server with Docker, to see their whole financial life in one
place. They hold money across many banks, cards, brokers and crypto exchanges,
often in more than one currency, and today live in Germany or Brazil. The app
calls them **the reader**.

The job: know where the money goes and what they own, and decide what to do
about it, from figures they can trust and trace back.

## Product Purpose

Khipu pulls a person's accounts in from their banks and brokers, by statement
file or a connection they make once, sorts the transactions, and keeps one honest
record of cashflow, net worth and portfolio. Success is a reader who acts on a
figure without second-guessing it, because the app either defends the number or
says plainly that it cannot.

## Positioning

Honesty first, self-hosting second.

1. **It never shows a number it cannot defend.** A partially known figure says
   which part; a missing one shows a dash with the reason; two sources that
   disagree are shown disagreeing. "We haven't imported that account" and "you
   spent nothing" look different. All arithmetic is code, so the same data gives
   the same totals every time; a model may propose a rule or a goal for the
   reader to approve, never compute a figure.
2. **The data stays on the reader's server.** Khipu only reaches out to the
   reader's own institutions, an aggregator the reader configures, price and FX
   feeds (instrument and currency codes only), and an AI model only when the
   reader turns it on and after showing the exact text it would send.

## Operating Context

- Self-hosted web app, opened in a desktop browser most of the time; phones are
  supported (screens are checked at 1440px and 412px, both themes).
- Ritual use: a sync the reader starts by pressing Sync, a monthly look at
  cashflow and budgets, an occasional portfolio and net-worth check, and
  statement imports when a bank has no connection.
- Works beside: bank and broker statement exports (CSV, PDF), a bank's own consent
  screen for aggregator connections, an OIDC provider or none on a home network,
  and agents that call the REST API or MCP server with the reader's token.
- Privacy mode hides amounts on screen, for a reader looking at their finances
  where others can see.

## Capabilities and Constraints

- Spending: transactions categorised by rules the reader writes once, budgets,
  savings rate, a typical month, subscriptions with their last cancellation day.
- Wealth: net worth across banks, brokers, crypto, property and loans; portfolio
  allocation, dividends, returns from actual trades; FX converted at the rate on
  the day; employee equity, pensions, goals, retirement projection.
- Sources: statement import and direct connections; re-importing never counts
  twice. Insights is the one surface where the app narrates; AI elsewhere only
  writes (a rule, a budget, a goal) and says what it will change first.
- A REST API and an MCP server, scoped tokens; a command palette (Cmd/Ctrl K).
- Every page follows the page contract (hero, notices, stats, assist, sections)
  and a word budget above the fold; both are enforced by tests. Navigation is two
  levels: a section in the rail, its readings as tabs at their own routes.
- Must stay generic: nothing may assume one person, country, currency or bank.
  Germany and Brazil are what is supported today, not what the design may assume.
- Terminology is fixed by `GLOSSARY.md` (Source, Connection, Consent, Rule,
  Category, Bucket, Reading, and the rest). Use its words in copy.

## Brand Commitments

- Name: Khipu. The mark and lockup are in `public/brand/` (light and dark); the
  accessible name is "Khipu", never a description of the shapes.
- Voice: plain, specific, British spelling ("categorised"). A sentence names the
  condition, not the absence ("needs money in and money out", never
  "Unavailable"). No engagement metrics.
- The visual system is decided in ADR-0039 and owned by the code and
  `docs/concepts/design.md`; it is not restated here.

## Evidence on Hand

- An invented demo household with eighteen months of history: `npm run seed:demo`
  (`docs/getting-started/demo.md`).
- Screenshots of the demo household, light and dark: `docs/assets/screenshots/`.
- Supported institutions, named in the README and `docs/guides/import/`.
- Absent, and never to be invented: user counts, testimonials, customer logos,
  benchmarks, or any real balance, account name or personal detail. Everything in
  `data/` is one person's real finances and never appears in design work.

## Product Principles

1. Be right, or say you don't know. A wrong figure is worse than a missing one.
2. Be legible: every number traces to something the reader can check, and a
   figure Khipu worked out says so.
3. Be actionable: ranked, quantified, few.
4. Be generic: built against one real portfolio, assuming nobody's country,
   currency or bank.
5. Be pleasant: it should feel like a product, not a generated dashboard.

## Accessibility & Inclusion

WCAG 2.2 AA: contrast in both themes (palettes are validated by script, never by
eye), visible keyboard focus, full keyboard use, and a reduced-motion fallback
for every animation.

<!-- Generated with Claude AI; please review before distribution. -->
