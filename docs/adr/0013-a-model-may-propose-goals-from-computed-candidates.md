# 13. A model may propose Goals, by choosing among computed candidates

Date: 2026-10-10

Status: Superseded by [ADR-0043](0043-khipu-calls-no-model-and-the-mcp-server-is-the-ai-interface.md) (Khipu calls no model) and [ADR-0044](0044-core-is-the-money-record-and-tax-goals-and-insurance-leave-it.md)
(Goals leave core). Previously: Accepted. Qualifies the decision in khipu-private#55 to keep models out of Goals, and applies
`AGENTS.md` § Non-negotiables ("The model proposes; it never assigns", "Arithmetic is never
done by a model") to a new object.

## Context

Goals (khipu-private#55) answer "am I going to get where I am trying to get" for Goals the reader has
already recorded. They cannot say which Goals the reader should have, and the most common
mistake, investing before there is an emergency fund, is exactly what a blank page does not
prevent. khipu-private#55 kept models out of Goals on purpose: a Goal is an amount, a date and a funding
source, all of them figures, and a figure from a model is a figure nobody can defend.

ROADMAP 2.4 asks for recommendations anyway. Three answers were weighed: no model at all
(a fixed rule table picks and orders the candidates); a model that sizes and names Goals
freely; and a model that chooses among candidates Khipu has already sized.

## Decision

**A model may propose Goals. It chooses among computed candidates, orders them and explains.
It neither sizes nor assigns.**

- **Khipu computes the candidates** (`goalLadder`, `src/lib/goals/ladder.ts`): the emergency
  fund, tax-advantaged space only where the jurisdiction pack dates a savings wrapper, and
  long-horizon saving from what is left. Each carries its figure and what the figure rests
  on. The model is handed that finished table and the profile (risk tolerance, horizon,
  dependants).
- **The response schema has no field for a figure.** It names a candidate by `id`, an enum of
  the ids sent, with a reason. The order of the list is the order proposed. An invented
  candidate or an invented number cannot be expressed.
- **A deterministic validator has the last word** (`checkGoalProposals`,
  `src/lib/goals/proposals.ts`). It drops an unknown id, a duplicate, a proposal that
  duplicates an existing Goal, and one that echoes a figure differing from its candidate's.
  Every figure that leaves is copied from the candidate, never read from the reply.
- **The emergency fund is first, or the set is rejected.** Capacity is not tolerance: a reader
  with an aggressive appetite and no buffer still builds the buffer first. A set that omits
  it or ranks it second is refused whole with a stated reason. It is not reordered, because a
  silent reorder would show a reason written to justify an order the model did not give.
- **Nothing is created by the model.** Accepting a proposal is one click that calls
  `createGoal` with the candidate's name, target and date and no funding source. The click is
  the approval, as a Rule's approval is for a Category.

This is ADR-0011's boundary, not a change to it. The non-negotiable binds Khipu's own model
calls, and `suggestGoals` is one: it proposes and a human approves. A token's holder who calls
`createGoal` is the owner and is answered by the audit trail.

## Consequences

- **The model's contribution is judgement, not arithmetic:** which candidates suit this reader,
  in what order, said plainly. The figures are as reproducible as the ladder, which is pure and
  tested with no model and no database.
- **A rejected set is a result, not an error.** The job finishes with `rejected` set, nothing is
  stored, and the previous accepted set (if any) is kept. The reader can ask again.
- **Results are cached against a hash of the candidates and the profile.** The hash is stored
  with the result in the `advice` table under its own scope (one row per user and scope,
  replaced whole, which is the shape a cache has); no new table. The hash omits the candidates'
  dates, which move daily. `GET /goal-suggestions` recomputes the ladder, compares hashes and
  reports `stale`; it never calls a model, so nothing generates on page load. Asking again with
  unchanged inputs returns the stored set and bills nothing.
- **A refusal comes before a job.** AI switched off, no key, or no ladder to propose from (no
  closed month of cashflow, nothing left to propose) each answer `422` saying what is missing.
- **What leaves the machine** is described under Amendment (khipu-private#292) below.
- **The way back is cheap.** Dropping the feature removes one Operation, one table-free cache
  row and one prompt; no Goal depends on a proposal having been made.

## Amendment (khipu-private#292, khipu-private#291): the model now sees the whole picture

Date: 2026-10-11

**What changed.** The prompt used to carry the candidate table and three profile fields, and a
model choosing among them saw nothing else about the reader's finances. It now also carries
(1) the kinds the ladder considered and did not offer, each with its reason (`notApplicable`,
returned by `goalLadder` beside `candidates`, so the model does not suggest what was ruled out)
and (2) the advice snapshot: the text `previewAdvicePrompt` returns, which is the text Insights
already sends and Settings already discloses. It is the same function, not a variant, so the
disclosure cannot drift from what is sent. No new data leaves the machine; the earlier "narrow"
claim no longer holds, and the Assist says before the press that the snapshot is sent and that it
is the one Settings shows.

**What did not change.** The rule this ADR records. The model still never sizes and never assigns:
the schema has no figure field, the validator copies every figure from the candidate, and the
snapshot is context for judging fit, not a source of targets.

**The rules a larger context makes necessary.**

- **At least three, where three apply.** The schema asks for `min(3, candidates)` proposals
  (`minItems`, which not every provider honours) and `checkGoalProposals` refuses a set with fewer
  surviving its checks. A thinner list is never padded: the reader sees why each other kind does
  not apply instead. A set whose proposals were dropped for an invented id or figure can therefore
  be refused whole, which is the model's mistake made visible.
- **High-interest debt before idle cash, tax-advantaged space and long-horizon saving**, joining
  "emergency before everything". A set that breaks it, including by omitting a debt candidate
  while proposing a later kind, is refused with the reason and never reordered, for the same
  reason the emergency rule gives.
- **Staleness hashes the candidates exactly plus the snapshot's own input hash**
  (`adviceInputsHash`, the key a plan is written with), so a set is stale when either half moved.
  The hash is computed only when a job runs or a stored set is checked, never on a Goals page
  with nothing stored, so the snapshot read costs the page nothing.

## Amendment (khipu-private#301): the model may point at example funds from a list, and nowhere else

Date: 2026-10-11

**What changed.** The idle-cash candidate now carries a computed plan (`lib/goals/idle-plan.ts`):
the brokerage account the reader already holds the most matching funds in (or "a brokerage
account" when there is none), a split into shares, bonds and cash from their risk tolerance, the
funds they already hold in each class at market value, and a concentration note (property share
of everything owned, largest single holding) only above a named threshold. Every amount is
computed in code and the parts add up to the idle amount to the cent. The proposal may also
carry `exampleFunds`: ids from a curated allowlist of broad, low-cost UCITS index ETFs
(`lib/goals/example-funds.ts`), each with an ISIN resolved once through Khipu's own resolver to a
euro listing.

**The rule is the one this ADR already records, applied one level further down.** The model
picks example funds from a list exactly as it picks candidates from the ladder, and it never
introduces an instrument:

- the schema's `exampleFunds` items are an enum of the allowlist ids, offered only when a plan
  exists, so a fund outside the list cannot be expressed;
- `checkGoalProposals` keeps an id only on an idle-cash proposal whose plan includes that class,
  and shows the list's own entry (name, ISIN), never the model's words;
- a reason that contains a ticker-like or ISIN-like token that is not on the list, or names a coin,
  drops its proposal rather than being edited. The pattern is conservative and cannot see a
  company named in ordinary case; the prompt forbids it, and no single stock, coin or property
  is ever offered, because the list holds none and the plan only offers funds to add to;
- residual, stated plainly: a company named in ordinary prose with no "shares", "stock" or
  "equity" beside it passes the check, and is guarded only by the prompt;
- every example is labelled "Examples to consider, not a recommendation" on screen.

**What a model is sent.** The plan's classes and percentages and the allowlist's ids, names and
classes. Not the reader's account, their holdings or the sized amounts, which the screen shows and
the model is told not to restate.

**Why the split is a table in code.** The shares-to-bonds mix follows the equity weights of
Vanguard's LifeStrategy funds (40, 60 and 80 percent); the cash slice is Khipu's own and says so.
A model asked to choose a split would produce one that differs day to day for the same reader.
