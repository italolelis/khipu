# 11. An agent holding your token acts as you

Date: 2026-10-05

Status: Accepted. Narrowed by [ADR-0043](0043-khipu-calls-no-model-and-the-mcp-server-is-the-ai-interface.md): Khipu makes no model calls, so this now
reads only "a token is its owner". Narrows the non-negotiable "The model proposes; it never
assigns" in `AGENTS.md` to Khipu's own model calls.

## Context

`AGENTS.md` says a Category lands on a Transaction only through a Rule a human
approved, because "direct LLM classification makes aggregates irreproducible: the
same data yields different totals on different days and no audit trail explains
why."

ADR-0009 opens every UI action to a bearer token, and the token's holder will often
be a model. Read literally, the non-negotiable would forbid an agent from calling
`PATCH /transactions/{id}` or `POST /rules`, and every write that touches a
Category would have to come back as a proposal for a human to approve.

Three answers were weighed: the API is the owner's own capability; writes that
change Categories land as proposals; or agents may not write at all.

## Decision

**The API is the owner's capability. Whatever holds the owner's token is the
owner.** An agent recategorising a Transaction through the API is the owner
recategorising it, by an instrument they chose and authorised. It is no different
from a click.

**The non-negotiable binds Khipu's own model calls**: `suggestRules`,
`suggestCategories`, `suggestStructure` and the rest of `lib/ai`. Those still only
propose, a human still approves, and none of this changes them.
"The model is never asked for a Bucket" and "arithmetic is never done by a model"
stand as written. The second is the reason ADR-0009 makes every figure a resource.

## Consequences

**Reproducibility is kept by the audit trail, not by the approval step.** The
original rule's real objection was "no audit trail explains why". ADR-0010's
`api_audit` answers it: every write records the token that made it. The audit row
is the record of which token created or changed a Rule or a categorisation (actor +
`actorId` + target), not a column on the row; that answers "which token did this"
without a migration and keeps one place to look. A total that changed overnight
traces to the token that changed it, and revoking that token lists what it did.

**The owner's guard against a misbehaving agent is the token.** Permissions limit
what it can touch, the expiry limits how long, and `dry_run` lets a careful agent
look first. Giving an agent only `khipu.read` is the read-only MCP that ROADMAP
§ 3.2 asked for, as a configuration rather than a limitation of the API.

**If agents ever propose rather than act**, that is a new Operation, such as a
proposal queue an agent writes to and the UI approves. It is not a restriction to
add to the existing ones. Nothing here prevents building it.
