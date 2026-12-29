# 17. Syncing is the reader's act

Date: 2026-10-15

Status: Accepted and built (spec #73, ticket #78). Reversed the page-load trigger
argued in `src/lib/sources/freshness.ts`, which is deleted. `AGENTS.md` § Code now
names one background trigger, `/internal/prices/refresh`.

Built as decided, with two things the decision did not spell out. The daily health
snapshot (ADR-0008) rode the removed trigger's call, so it moved onto
`considerPriceRefresh`, which still runs on every page load. And `SyncRequest` lost
its `since` and `reason` inputs, which only the automatic caller used: a reader's
sync is a named range (`recent`, `ytd`, `year`, `all`), as it was.

On 2026-12-29 prices gained a schedule beside the page load (#215,
`src/services/price-schedule.ts`), because a reader on the phone or the API loads no
page. It asks `considerPriceRefresh` the same question. Sources still sync only when the
reader starts it.

## Context

Khipu has no scheduler. `/internal/sources/refresh` fires on every page load and syncs
the stalest Connection that is at least six hours old, one per page load. It exists
because "a bank connection went a week without a pull while the settings page said
'connected' and every cashflow figure quietly aged" (`freshness.ts`).

An Aggregator (ADR-0016) brings rules about fetching while the reader is away.
PSD2's RTS 2018/389 Art. 36(5) allows four fetches a day unless the user "is actively
requesting such information". Enable Banking tells the two apart by `Psu-*` headers,
sent only when a person started the fetch. Whether its free terms' clause on automated
use covers an unattended sync is unanswered. Some vendors sell background refresh only
on their dearest plan.

## Decision

**Every Connection syncs only when the reader starts it.** The page-load trigger for
Sources goes. "Sync now" stays, and for an Aggregator Connection it carries the
headers that mark the reader as present. One rule for every Connection, so the reader
updates when they choose.

**Market prices keep refreshing on page load.** No consent and no fetch limit apply
to them, and nothing here was about them.

**An Aggregator may hold a copy that is already a day old** (proposed 2026-12-29, with
ADR-0046; not built). Meu Pluggy reads the bank every 24 hours on its own schedule, so
there "Sync" fetches Pluggy's latest copy, and the screen says when Pluggy last read the
bank. The rule is unchanged: Khipu fetches only when the reader presses.

## Considered options

- **Keep the page-load trigger, capped at three a day for Aggregator Connections**,
  with "Sync now" as the explicit request. It keeps figures fresh with no effort. It
  was rejected for two Routes behaving differently and a cap to manage, in favour of
  one rule.
- **Sync on demand for Aggregator Connections only.** It answers the regulation and
  leaves the rest of the app as it was, at the cost of two behaviours to explain.

## Consequences

**The problem that produced the trigger comes back, now visible.** Figures age until
the reader presses. Freshness is on screen, and a month stays open until every Source
has synced past it, so a stale month is named rather than averaged in.

**History can be lost at the bank.** Many banks give full history for about an hour
after consent and only 90 days after that. A Connection nobody syncs for more than
about 90 days loses that gap at the bank. A Statement can still fill it, because
ADR-0015 lets a newcomer Route fill days no Route delivered.

**There is no fetch limit to manage and no rate-limit retry logic, and the question
of whether Enable Banking's terms allow unattended use no longer arises.**
`freshness.ts`'s cadence logic and `/internal/sources/refresh` went when this was built.
