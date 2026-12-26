# 43. Khipu calls no model; the MCP server is the AI interface

Date: 2026-12-26

Status: Accepted. Settled in a grilling session with the owner (spec #170).
Supersedes ADR-0006, ADR-0013, ADR-0031 and ADR-0037. Narrows ADR-0011 to its
first sentence. Implemented in [#182](https://github.com/italolelis/khipu/pull/182), which carries #170's sub-issues (the model
calls removed in #178–#180; migration 000045 drops what was stored for them).

## Context

Khipu calls a model in many places. It proposes Rules, Categories and structure
(`sortUncategorised`, `suggestRules`, `suggestCategories`, `suggestStructure`),
Budget plans, Goals (ADR-0013), work expenses (ADR-0037), Tax classifications,
property valuation rates, notice periods and financing news, and it writes cached
advice for `/insights` (ADR-0006). Each of those comes with provider settings, a
stored model key, a validator for the model's reply, a cache that goes stale, and
an `Assist` button above the fold on the page that hosts it.

Meanwhile the public API and the MCP server (ADR-0009, ADR-0012) grew to cover
nearly every read and write, with `dry_run` before each write. An agent the reader
connects there can chain steps and reason across the whole record. Khipu's own
calls are narrow and one-shot, so they are weaker than what the reader already
has, and they cost the most to keep correct: the non-negotiables about Categories,
Buckets and arithmetic exist almost entirely to fence them in.

## Decision

**Khipu makes no model call, and the MCP server is the only way AI interacts
with a reader's record.** A reader who wants help points their own agent at the
MCP server, which hands it finished, deterministic tables. Khipu chooses no
model, holds no model key, and caches no model output.

1. **Every in-app model call goes**, with everything that exists only to serve
   one: the client and its configuration, task definitions and prompt templates,
   advice and its cache, the reply validators, the AI provider settings and the
   stored model credentials, and the `Assist` component.
2. **Every Operation and MCP tool that exists only to call a model goes.** On
   MCP that is `suggest_rules`, `suggest_categories`, `accept_rule_suggestions`
   and `accept_category_suggestions`. A Service that mixes AI and non-AI work
   loses only its AI Operations. Permissions that only removed Operations used,
   such as `khipu.ai.write`, are retired: a stored token that grants one stays
   valid, and the retired Permission grants nothing.
3. **What was computed stays.** Budget suggestions (a trimmed mean) and their
   acceptance, and the findings engine in `src/lib/signals.ts`, call no model and
   are kept. The findings remain reachable through the `signals` Operation and
   `get_signals`.
4. **A Category still comes from a Rule or the reader's hand.** With no model
   inside Khipu, the only writer besides the reader is whatever holds the
   reader's token, and ADR-0011 already says what that is.
5. **The page contract loses its `assist` slot**: hero, notices, stats,
   sections.
6. **An import-graph guard enforces it.** No module imports a model client or an
   AI provider SDK, and no AI provider package is a dependency. "Khipu calls no
   model" is a test, not a habit.

## What this supersedes

- **ADR-0006** (Insights is the one observation surface). There is no narration
  to place, and the `/insights` page itself is removed (spec #170). The roadmap
  entry "Insights, rebuilt" starts again from `signals`.
- **ADR-0013** (a model may propose Goals). Goals leave core (ADR-0044) and no
  model proposes anything.
- **ADR-0031** (a Category always comes from a Rule, and the model may write
  Rules). Its first half stands as point 4 above. Its second half has nothing
  left to describe: no model writes a Rule, so the `author` and `confirmed`
  columns on `rules` lose the only writer that set them to anything but the
  reader's defaults. Whether they are dropped is the schema ticket's call.
- **ADR-0037** (work expenses proposed by a model). Work expenses leave with Tax
  (ADR-0044).

## ADR-0011 now reads only "a token is its owner"

ADR-0011 said two things: whatever holds the owner's token is the owner, and the
non-negotiable binds Khipu's own model calls. The second half has nothing left to
bind. The first half stands unchanged.

**No "a model wrote this" provenance is added** to Rules, Categories or any write.
Khipu cannot tell who holds a token, so any such mark would be a guess presented
as a fact. The `api_audit` row already names the token behind every write, and
that answers "which token did this" without claiming to know what was behind it.

## Rejected

**Keeping the in-app calls beside MCP.** Two AI paths means two sets of
guarantees to keep, and the in-app one is the weaker product. Every proposal it
makes, an agent over MCP can make with more context and a preview.

**Keeping a provider abstraction "for later".** A port written for calls that no
longer exist is code nobody exercises, and it would be rebuilt during the backend
rewrite anyway (ADR-0005).

## Consequences

- AGENTS.md § Non-negotiables: the rows "A Category comes from a Rule or the
  reader's hand, never from a model directly" and "The model is never asked for a
  Bucket" become one row, "Khipu calls no model", and "Arithmetic is never done by
  a model" folds into it. The Models traps that describe only Khipu's own calls
  go.
- A reader without an agent loses the proposals. That is the trade: the
  deterministic parts (budget suggestions, findings, Rules applied over history)
  remain, and nothing a model invented reaches their figures.
- The migration deletes stored model credentials and AI caches, so the record no
  longer holds a key for a service Khipu does not call.
- Removed code stays in git history.
