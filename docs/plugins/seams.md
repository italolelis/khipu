# Seams: what each removed feature needed from core

Khipu's core is the money record (ADR-0044). Tax, Goals, Insurance, Insights and
every in-app model call leave it (ADR-0043, ADR-0044). Before each one goes, its
removal writes down here what it needed from core.

This document is the evidence a plugin interface will be designed from, after the
backend rewrite. It records **needs, not designs**: what a feature read, what it
reacted to and what it added to, in core's own terms. How a plugin should get
those things is a later decision, and it is not made here.

## How to add an entry

One entry per removed feature, appended by the change that removes it. Name the
Operation, module or table, so a reader can find it in git history. Leave a field
as "none" rather than dropping it: "it reacted to nothing" is a finding.

```markdown
### <Removed feature>

Removed in #<issue>. Code last present at <commit or tag>.

- **Core reads.** What it read from core, each with the Operation or module that
  served it (for example, Transactions by Category through `listTransactions`;
  the profile's residence through `src/lib/profile.ts`).
- **Events reacted to.** Which core events it refreshed on: an import, a sync, a
  Rule or Category change, a setting change, a price sync. "None, read on
  request" is an answer.
- **Core figures contributed to.** Which core figures or surfaces it added to (for
  example, goals shown beside net worth; a finding in the Overview's Attention
  cards). "None" is an answer.
- **Notes.** Anything the next designer would otherwise rediscover: a read that
  was expensive, a dependency that ran the other way, a figure it could not have
  computed without core internals.
```

## Entries

### Goals, Retirement and the Insurance placeholder

Removed in #173. Code last present at `9e922e2` (`src/lib/goals/`,
`src/services/goals.ts`, `src/services/goal-suggestions.ts`, `src/views/Goals.tsx`,
`src/views/Retirement.tsx`, `src/components/goals/`).

- **Core reads.**
  - The read model, `getFinanceData` (`src/db/queries.ts`), memoised per request in
    `lib/goals/read.ts`: accounts and their reported or derived balances (a Goal's
    progress was the balance of its funding accounts, never stored), holdings, and
    Reported pensions with pension-kind accounts (the Retirement provision).
  - Credits into the funding accounts over a window, `reports.fundingCredits`, and
    each account's first transaction, `reports.firstTransactions`, for a Goal's pace.
    `fundingCredits` had no other caller and was removed with it.
  - The cashflow baseline and the cash position, `computeCashPosition`
    (`src/lib/signals.ts`): living costs, emergency runway and idle cash, for the
    goal ladder and the emergency-fund candidate.
  - Commitments ahead: `listSubscriptions`, `forecast`
    (`src/lib/subscriptions/deadlines.ts`) and property costs and instalments
    (`store.properties.costs`, `store.properties.instalments`), for sinking funds and
    known payments.
  - The portfolio, `analysePortfolio` (`src/lib/portfolio.ts`), for the idle-cash plan.
  - The profile (`src/lib/profile.ts`): reporting currency, dependants, risk
    tolerance, horizon, retirement date, expected real return, retirement monthly
    funding, target retirement income, withdrawal rate and the high-interest-rate
    threshold. Credit accounts' `interest_rate` for the debt rung.
  - The tax module's jurisdiction pack (`src/lib/tax/registry.ts`, `Jurisdiction`
    type) for the ladder's tax-advantaged rung. This read ran from Goals into Tax,
    not into core.
  - Writes of its own only: `goals`, `goal_funding`, `state_provisions`.
- **Events reacted to.** None, read on request. Progress, pace and the projected pot
  were computed from the read model on each page load, so an import, a sync or a
  price sync moved them without any event; nothing was stored to refresh.
- **Core figures contributed to.**
  - Signals: a Goal falling behind (`lib/goals/signal.ts`) and a retirement shortfall
    (`lib/goals/retirement-signal.ts`, the `retirement` domain) in the Overview's
    attention cards, `/insights` and `get_signals`. Both producers are gone and the
    `retirement` domain with them.
  - Net worth: no figure. The Retirement reading listed provision that was already
    inside Net worth's Pensions total; Goals added nothing to any total.
  - The Plan navigation group, and the Insurance placeholder in it, which read nothing.
- **Notes.**
  - Reported pensions STAYED: their `pensions` table is counted by `netWorth`, so
    dropping it would have changed a core figure. Their Operations moved to
    `src/services/pensions.ts` with the same endpoints (`/reported-pensions`), their
    Permission moved from `khipu.goals.write` to `khipu.accounts.write`, and the list
    and dialog moved to the Net worth page. The double-count check between a Reported
    and a Funded pension moved to `src/lib/pensions/conflicts.ts`.
  - State provision was income from a date with no pot, never in net worth, and had
    no reader but Retirement, so its table went.
  - The retirement date and the other retirement assumptions stay as profile fields.
    The date is now edited in Settings' About you; the four other assumptions are
    editable over `PATCH /profile` only, since the projected-pot card that edited them
    is gone. `effectiveHorizon` still derives the horizon from the date.
  - The `khipu.goals.*` Permission family was retired. A token that carries it stays
    valid and the Permission grants nothing.
  - A Goal plugin needs, at minimum: account balances by id, credits into a set of
    accounts over a window, the cashflow baseline, upcoming commitments, and a way to
    add a finding to the signals report.
