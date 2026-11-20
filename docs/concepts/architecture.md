# Architecture in one page

This is the short version, for someone deciding whether to trust Khipu or to
change it. The long version, with the reasoning behind every rule and the incident
that taught it, is [`AGENTS.md`](../../AGENTS.md); the decisions are numbered in
[`docs/adr/`](../adr/).

## The one rule

**Never show a number you cannot defend.** A wrong figure in a finance app is worse
than a missing one, because the reader acts on it. Everything else is a consequence:

- If a figure is partly known, Khipu says which part. A portfolio return is withheld
  until every position is priced, because a part-priced total against a full cost
  base is simply wrong.
- If two sources disagree, Khipu **shows the conflict** instead of picking one.
- If a country, currency or history is unknown, Khipu says nothing about it. Silence
  is a valid answer.
- It distinguishes **a gap in the data** (we have not imported it) from **a gap in
  the finances** (you really have none), in those words.
- A dash always comes with a reason. `NaN`, `undefined` and `Infinity` never reach
  the screen.
- **A model never does arithmetic**, and it never assigns a category directly. It
  may propose a rule, which does the work identically forever once you approve it.

## How data flows

```
institutions ─→ source adapters ─→ importer ─→ database ─→ selectors ─→ views
                                                   │            │
price providers ──────────────────────────────────┘            └─→ signals ─→ advice (a model interprets)
```

- **Transactions are the grain.** Everything else is derived from them, on read or
  precomputed by the events that change its inputs (an import, a sync, a rule change)
  and rebuildable at any time. Change a rule and every past month updates.
- **Import is idempotent**, keyed on `(account, external id)`, so re-importing an
  overlapping export cannot double-count.
- **Nothing below `signals` calls a model**, and the model never writes a figure back.

## The three ports

Each exists because the alternative was a growing `if (bank === ...)`.

| Port | Where | What it isolates |
|---|---|---|
| **Source adapters** | `src/lib/sources/` | A bank or broker. One file plus a registry line adds an institution; nothing else changes. Adapters return raw accounts, transactions and holdings; persistence, categorisation and idempotency live once, in the importer. |
| **Price providers** | `src/lib/prices/` | Market data. Resolving an ISIN to a ticker is a separate, fallible step, stored and overridable by hand. Two providers that do not compete: one for securities, one for crypto. |
| **Jurisdiction packs** | `src/lib/tax/` | A country. Each pack declares the few figures worth naming and the questions to ask, so adding a country adds no UI. The fallback pack says nothing about tax. |

## The service layer

Every way in (the app's server actions, the public API, internal routes, scripts)
reaches Khipu's logic only through a **Service**, one module per feature
(`src/services/`). Each Operation takes a context and an input, and is declared in
one place that checks Permissions, opens the transaction, honours `dry_run` and an
`Idempotency-Key`, and writes the audit row. Tests keep it that way: an adapter that
imports storage around a Service fails the build. The public API
([reference](../reference/api.md)) is spec-first and speaks bearer tokens only.

## Storage

Two adapters behind one port: **SQLite** for local use, development and the unit
tests, **Postgres** for production and the published images. The domain layer imports
nothing from storage, which is what lets either adapter, or a future rewrite, sit
underneath. Every table carries a `userId` and every query is scoped through a
`Scope`, so readers on one instance cannot see each other's data
([multi-tenancy](multi-tenancy.md)). Why two adapters, and what that costs:
[ADR-0004](../adr/0004-postgres-is-production-and-sqlite-is-the-test-store.md).

## Where to read next

| If you want to | Read |
|---|---|
| Change code | [`CONTRIBUTING.md`](../../CONTRIBUTING.md), then [`AGENTS.md`](../../AGENTS.md) in full |
| Know what a word means | [`GLOSSARY.md`](../../GLOSSARY.md) |
| Know why a decision was made | [`docs/adr/`](../adr/) |
| Build or change a screen | [Design](design.md) |
| See what is unbuilt | [Roadmap](../roadmap.md) |
