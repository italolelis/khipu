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

### Work expenses

Removed in #175. Code last present at `9e922e2`.

- **Core reads.** A Transaction by id (`scope.store.transactions.find`), for its
  date, sign, amount and currency, when one was marked or confirmed. The Transactions
  page, to show a marker on each row (`listTransactions` joined
  `workExpenses.confirmedAmong` onto the page) and a control in the drawer. A
  Tax year's debits with their merchant and Category name, not yet accounted for
  (`reports.workExpenseCandidates`), for the model's proposal. Which Transactions a
  Property claimed, through the `transaction_allocations` view
  (`reports.propertyClaimedAmong`), so a claimed purchase was refused. FX rates at
  each purchase's own date (`loadFxRates`). The profile's occupation
  (`meta.occupation`, `src/lib/profile.ts`), offered per Tax year. Outside core: the
  Tax year's residence, occupation and pack, a model client and the job queue (job
  kind `ai-work-expenses`).
- **Events reacted to.** None, read on request; a proposal ran only when the reader
  pressed for one. A Transaction deleted by a re-import took its row with it (foreign
  key `ON DELETE CASCADE`), and a date moved by an import was picked up because the
  year was read from `transactions.date` on every read, never from the stored copy.
- **Core figures contributed to.** None. A Work expense stayed in spending by design.
  It added a marker to a Transactions row ("Work expense 2025") and a control to the
  Transaction drawer, and its only figures were Anlage N's work-item lines on the Tax
  year.
- **Notes.** The dependency also ran the other way: Property, which stays in core,
  called into work expenses on every write that links a Transaction (a cost, an
  instalment's payment, a loan event, an accepted series) to refuse claiming one. A
  plugin that needs "this Transaction is taken" will need core to ask it, or a claim
  core owns. The occupation's storage (`meta.occupation`, `tax_occupations`,
  `updateTaxOccupation`, `tax_filings.occupation`) stays: the profile field is kept
  as #170 decides for every profile field, and the rest is Tax year state that #177
  removes. The Tax year's Employment reading and its Anlage N went with this, since
  every line on it derived from Work expenses; `/tax/{year}/employment` now 404s
  until #177 redirects all of `/tax`.

### Insights and advice

Removed in #174. Code last present at `fe6a6b0`.

- **Core reads.** The ranked findings, `computeSignals` (`src/lib/signals.ts`), which
  stays in core and is still served by `getSignals` (`GET /signals`, MCP `get_signals`).
  For the model's written advice, the whole read model through `computeOverview` and
  `getFinanceData` (`src/db/queries.ts`): net worth, the month's cashflow, the runway
  and every finding. The holdings with their market values (`portfolioHoldings`,
  `analysePortfolio`), turned into an allocation table by `src/lib/ai/portfolio-brief.ts`.
  The profile's currency, residence, risk tolerance and thresholds (`getProfile`,
  `profileBrief`, `src/lib/profile.ts`), the tax pack's brief for the residence
  (`taxBrief`), the reader's own-transfer note (`ownTransfersNote`), and whether
  OpenRouter was connected (`hasCredentials`). Outside core: the model client, the
  spend meter (`ai_calls`), the job queue (job kind `advice`) and the `advice` table,
  one cached row per reader keyed on a hash of the findings it was written from.
- **Events reacted to.** An import or a sync: `refreshAdviceAfterSync` ran at the end
  of every API sync (`src/lib/sources/run.ts`), aggregator sync
  (`src/lib/sources/bank-run.ts`) and committed upload (`commitStagedImport`), and
  regenerated the advice when AI was on, a key was saved and the findings' hash had
  moved. Otherwise read on request: the page compared the stored hash with today's and
  marked the advice stale.
- **Core figures contributed to.** None. The advice was prose beside the findings and
  wrote no figure back. The page itself drew the findings, which stay: the Overview's
  Attention banner still shows the ones worth a card, and Subscriptions shows its own.
- **Notes.** The health score's daily snapshot rode `refreshAdviceAfterSync`: it
  recorded the score first, whether or not AI was on. The three sync paths now call
  `recordHealthScore(scope, "sync")` directly, so that write is unchanged; old
  `health_scores` rows may still carry `advice` as their trigger. Goal suggestions
  (#173) cached their own row in the `advice` table under the scope
  `goal-suggestions` and reused the advice snapshot and its hash, so the table could
  only go once they had. Two Overview links pointed at `/insights`: the banner's "All
  N on Insights" and the fallback for a finding that names no page; a card with no
  page is now a card and not a link. Portfolio's Allocation reading counted the
  flagged overlaps and linked there; the count stays, the link went. A plugin that
  narrates the findings needs `computeSignals`' report and an event after each import
  and sync, which is the hook the health score uses.
