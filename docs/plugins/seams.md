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

### Tax classification of securities

Removed in #176. Code last present at 9e922e2.

- **Core reads.** The reader's Securities through `readerSecurities`
  (`src/lib/prices/sync.ts`), with the asset class their own imports filed in
  `security_labels` (ADR-0041) and, failing that, their holding's
  (`scope.store.holdings.list`); the ISIN and name from the shared Security
  catalogue (`scope.shared.securities`); which Securities are the reader's at
  all, from their trades (`loadTrades`, `src/lib/performance.ts`) and the
  Security each dividend was paid on (`scope.store.reports.taxIncome`). For the
  model's proposals, the OpenRouter key and models (`getAiConfig`,
  `src/lib/ai/config.ts`), call accounting (`recordCall`) and the Jobs table
  (`defineJobOperation`, `src/services/jobs.ts`).
- **Events reacted to.** None. Classifications were read on request, when a Tax
  year's pack was built. Proposals ran only when the reader pressed the button,
  as a Job.
- **Core figures contributed to.** None. It decided only Tax figures: each
  fund's type split the Anlage KAP-INV lines and set the partial exemption on
  Zeile 7 at a German bank, and a year-end finding named funds with no type.
- **Notes.** Securities are shared across readers and a classification is one
  reader's statement about one, so it was stored per reader, keyed by Security
  and country (`tax_classifications`). A Source's asset class was read through
  the country's own map as a proposal, never as the classification: a broker's
  `equity-etf` says "fund" and not which statutory type. The model needed web
  search and a citation for each answer. With the table gone, the German pack
  reads every fund's type as unknown and withholds those lines, offering the
  reader the line itself to type from the fund's documents.
