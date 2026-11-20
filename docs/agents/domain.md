# Domain Docs

How the engineering skills should consume this repo's domain documentation when
exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root — the glossary.
- **`docs/adr/`** — read the ADRs that touch the area you're about to work in.
- **`AGENTS.md`** and **`docs/concepts/design.md`** — they carry the decisions made before
  `docs/adr/` existed; see "Decisions that live outside `docs/adr/`" below.

If any of these files don't exist, **proceed silently**. Don't flag their absence;
don't suggest creating them upfront. The `/domain-modeling` skill (reached via
`/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when
terms or decisions actually get resolved.

## Decisions that live outside `docs/adr/`

The decisions made before `docs/adr/` existed are written down elsewhere, at length,
and they are load-bearing. Read them before working in the areas they cover:

- **`AGENTS.md` § Non-negotiables** — the table of rules that, broken, produce a
  wrong number nobody notices for months. Transactions are the grain; aggregates are
  derived on read, never stored. Arithmetic is never done by a model. Currency
  travels with every price.
- **`AGENTS.md` § A paginated table is paginated by the DATABASE** — and the growth
  test that decides which tables it applies to. Ask what makes one row, not how big
  the table is today.
- **`AGENTS.md` § Every page opens with its figure** — the enforcement half of the
  page contract.
- **`AGENTS.md` § Schema changes: never against the real database** — five rules,
  each of which would have prevented the incident that produced them.
- **`docs/concepts/design.md` § The page contract** — the slot order every screen obeys, and why.

Treat these as ADRs for the purposes of the rule below: if your output contradicts
one, surface it explicitly rather than silently overriding it.

> _Contradicts AGENTS.md § A paginated table is paginated by the DATABASE — but worth
> reopening because…_

The git history is the other place reasoning lives. Commit messages in this repo are
long and carry the *why*, including defects found and how they nearly escaped their
tests. `git log` with full messages is a legitimate source when working in an area
you don't know.

## File structure

Single-context repo (this one):

```
/
├── GLOSSARY.md
├── docs/adr/            ← numbered ADRs
└── src/
```

Multi-context repos put a `GLOSSARY-MAP.md` at the root pointing at one `GLOSSARY.md`
per context, with context-scoped decisions under `src/<context>/docs/adr/`. This repo
is not one of those and there is no reason to make it one.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a
hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to
synonyms the glossary explicitly avoids — several terms carry an explicit _Avoid_
list, and they are there because the synonym is the one that hides a distinction.

If the concept you need isn't in the glossary yet, that's a signal — either you're
inventing language the project doesn't use (reconsider) or there's a real gap (note
it for `/domain-modeling`).

**`GLOSSARY.md` is a glossary and stays one.** Terms and the distinctions between
them, no implementation detail. Add terms to it; never turn it into a spec.

## Flag ADR conflicts

If your output contradicts an existing ADR — or one of the `AGENTS.md` / `docs/concepts/design.md`
sections listed above — surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders) — but worth reopening because…_
