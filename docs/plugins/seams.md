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
