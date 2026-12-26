# 44. Core is the money record; Tax, Goals and Insurance leave it

Date: 2026-12-26

Status: Accepted. Settled in a grilling session with the owner (spec #170).
Supersedes ADR-0036. Companion to ADR-0043. Implemented in [#182](https://github.com/italolelis/khipu/pull/182), which carries
#170's sub-issues; each records what it needed from core in
[`docs/plugins/seams.md`](../plugins/seams.md).

## Context

Khipu has grown past the record a reader came for. Beside the money record it now
carries Tax years and Form inputs (ADR-0036), work expenses (ADR-0037), Goals and
Retirement, and a placeholder Insurance section.

Tax and Goals are the most opinionated, jurisdiction-specific parts of the app,
and they do not stay in their folders. Profile, Property, Wrapped and `signals`
all read the tax module, so a new country or a rule change touches code the money
record depends on. Goals reach into Net worth and `signals` the same way.

The longer-term direction is a plugin system, built after the backend rewrite
(ADR-0005), through which the core team and third parties add features, including
a whole new country. A plugin interface can only be drawn around a core that is
small and named. Today neither is true.

## Decision

**Core is the money record, and nothing else lives in it by default.** Core is:

- Sources and imports, including Aggregators (ADR-0016)
- Transactions
- Budgets
- Categories and Rules
- Cashflow
- account management (`/account`) and Settings
- the Overview and Net worth

**Tax, Goals (including Retirement) and Insurance leave core**, with their
routes, API Operations, MCP tools, signal producers and stored data. Their routes
redirect to `/`. The whole tax module goes, including the jurisdiction packs, the
`XX` fallback and the registry, rather than shrinking to a minimal port: a port
written in TypeScript now would be rebuilt during the rewrite. With Goals and
Insurance gone, the Plan navigation group goes too.

**Portfolio, Property, Subscriptions and Equity stay, pending the plugin
decision.** They are not core by this decision and they are not removed by it.
They lose their AI parts (ADR-0043) and Property loses its tax-aware parts, so it
says nothing about tax rather than guessing. Whether each becomes a plugin is
decided later, from the seams document.

**Net worth adds up accounts, and the features that hold assets add theirs.**
Net worth is core; the investments, properties and equity in it are contributed
by Portfolio, Property and Equity. Removing Tax and Goals changes no figure on the
Net worth page. Only the Goals-derived content beside the figures goes.

**The profile keeps every field.** Residence, risk tolerance, horizon, dependants
and retirement date stay stored and editable in Settings, so the data is there
when a later feature needs it. Residence becomes a plain profile field; core uses
country data for banks independently of any tax module.

**Each removal writes down what it needed from core** in `docs/plugins/seams.md`:
which core reads it made, which events it reacted to, and which core figures it
contributed to. That document is the evidence the plugin design starts from.

## What this supersedes

**ADR-0036** (a Tax pack prepares Form inputs, never a liability). There is no Tax
pack in core to prepare anything. Its reasoning, that Khipu prepares inputs and
never computes a liability, is the right starting point for a Tax plugin, and it
stays in git history with the code.

## Rejected

**Keeping a minimal tax port in core.** The marginal-rate interface and the `XX`
fallback are small, but they keep the dependency from Property, Wrapped and
profile on a tax abstraction alive, and a TypeScript port would be redesigned
during the rewrite anyway.

**Hiding the features behind a setting.** Hidden code still runs its signals,
still reads the profile, and still has to be migrated with every schema change.
It keeps every cost and removes only the benefit.

**Deciding Portfolio, Property, Subscriptions and Equity now.** They feed Net
worth, and moving them before a plugin interface exists would mean inventing one
under pressure. They wait for the seams document to show what they need.

## Consequences

- One forward migration per dialect drops the removed features' tables. Every
  other table's rows are untouched. The release is breaking and tells the reader
  to back up first (`docs/self-hosting/backups.md`).
- A rental shows no tax treatment, and new Wrapped years carry no country
  benchmarks. Years already wrapped keep what they froze (ADR-0042).
- AGENTS.md § Jurisdiction packs is removed, and the goal "be generic" is now
  kept by having no jurisdiction in core rather than a pack per country.
- Removed code stays in git history. A plugin that brings a feature back starts
  from the seams document and that history.
