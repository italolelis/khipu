# 31. A Category always comes from a Rule, and the model may write Rules

Date: 2026-11-15

Status: Superseded by [ADR-0043](0043-khipu-calls-no-model-and-the-mcp-server-is-the-ai-interface.md): Khipu calls no model, so no model writes a Rule.
A Category still comes from a Rule or the reader's hand. Previously: Accepted.
Settled in the same grilling session as ADR-0030. Replaces the
non-negotiable "The model proposes; it never assigns" in `AGENTS.md`, and with it
the reading of that rule in ADR-0011. "The model is never asked for a Bucket"
stands unchanged. Not yet implemented.

## Context

Today a Category reaches a Transaction by hand or through a Rule a person
approved. The model may only propose: `SuggestRules` shows patterns and the reader
accepts them. The rule exists for one reason: a model classifying Transactions
directly makes aggregates irreproducible, and nothing in the audit trail explains
why a total moved.

The cost is the first run. A new reader imports two thousand Transactions and
meets two thousand uncategorised rows, and the proposals have to be accepted one
batch at a time before any spending figure means anything. MyCFO's answer, as its
author describes it, is to sort confidently and ask only about the few it is unsure
of, because a reader who opens the app to a wall of review does not come back.

The two concerns are separable. Reproducibility comes from Categories being
assigned by PATTERNS, not from a person having clicked each pattern. A Rule the
model wrote matches identically on every run, can be read, and can be deleted.

## Decision

**Every Category on a Transaction comes from a Rule or from the reader's own
hand, never from a model directly. The model may create Rules without asking,
within two limits, and every Rule records who wrote it.**

- **The existing Rule is reused.** No second mechanism: a Rule gains an author
  (`reader` or `model`) and, for a model's Rule, whether the reader has confirmed
  it. Confirming, editing or deleting one is the reader's act.
- **The reader outranks the model.** When a reader's Rule and a model's Rule match
  the same Transaction, the reader's wins, whatever the priorities. A Category set
  by hand still outranks every Rule.
- **The model only fills gaps.** A Rule the model creates by itself applies only to
  Transactions that are uncategorised. A pattern that would re-file a Transaction
  already categorised, by a Rule or by hand, stays a proposal the reader approves.
  An automatic step therefore never restates a past month the reader has already
  seen.
- **Needs review is where the model's work is shown.** It holds uncategorised
  Transactions and the model's unconfirmed Rules, both grouped by merchant, each
  Rule with the count and the money it filed. It lives at `/transactions/review`
  (ADR-0030).
- **The model is still never asked for a Bucket**, and a Rule never creates a
  Category: it files into Categories that exist.

## Considered options

- **Keep human approval for every Rule.** Rejected: it is the first-run wall, and
  it buys nothing that confirmation after the fact does not, given the gap-only
  limit.
- **Let the model categorise Transactions directly.** Rejected: that is the
  irreproducibility the original rule was written against. The same data could give
  different totals on different days.

## Consequences

- The `rules` table needs an author and a confirmed state, in both schemas and both
  migration chains. Existing Rules are the reader's and confirmed: every one was
  approved by a person.
- The rule engine's ordering becomes reader before model, then priority.
- The audit trail records the model's Rules as written by SYSTEM (ADR-0009), so
  "why is this Transaction in Groceries" always has an answer.
- A confidence threshold decides when the model writes a Rule rather than proposing
  one. It is a preference with a default, not a constant.
- Re-parenting and Bucket changes are untouched: they restate history and were
  never the model's to make.

Generated with Claude AI — please review before distribution.
