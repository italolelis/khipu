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

### The budget plan request

Removed in #179. Code last present at `9e922e2`.

- **Core reads.** The budget summary (expected income, target savings rate,
  currency) through `budgetSummary` and each Category's observed spend through
  `categoryStats`, both in `src/lib/categories.ts`; the profile brief through
  `profileBrief` in `src/lib/profile.ts`.
- **Events reacted to.** None, read on request (`requestBudgetPlan`).
- **Core figures contributed to.** None directly. Its proposals reached Budgets
  only through `acceptBudgets`, which stays, beside `suggestBudgets`' trimmed mean.
- **Notes.** Its checker (`validateBudgetPlan`) re-derived whether a plan fit the
  income and flagged a parent capped below its own children. A plugin proposing
  budgets needs the same Category tree with parents, which `getBudgets` returns.

### Property valuation research

Removed in #179. Code last present at `9e922e2`.

- **Core reads.** The property and its recorded valuations through
  `listProperties` (`src/lib/property`); the profile brief through `profileBrief`.
- **Events reacted to.** None, read on request (`requestValuationResearch`).
- **Core figures contributed to.** None. A researched figure was recorded as a
  `model` valuation through `saveResearchedValuation` and was never counted as an
  asset value until the reader chose it with `chooseValuation`. Those rows stay,
  with their `model` method, and still take part in the valuation conflicts.
- **Notes.** The model was asked for a rate per square metre and the
  multiplication by area happened in the app (`valuation-rate.ts`). A plugin that
  estimates value can write through `saveValuation`, which forces
  `useForNetWorth` off whoever calls it.

### Financing news

Removed in #179. Code last present at `9e922e2`. Dropped the `financing_events`
table and the `employers.watch_news` and `employers.news_checked_at` columns.

- **Core reads.** The employer's name through `listEmployers`
  (`src/lib/equity-records.ts`), and nothing else: the prompt was the name alone.
- **Events reacted to.** None, read on request (`requestNewsCheck`), gated on a
  per-employer consent (`setNewsWatch`).
- **Core figures contributed to.** The grant page's stale-price notice, which named
  a round announced after the price on file, and the price dialog, which a stated
  valuation could prefill. The notice now rests on the price's age alone
  (`src/lib/equity-staleness.ts`).
- **Notes.** It needed a per-company consent stored on the employer row and a
  place to keep what it found, both of which core no longer has. A plugin bringing
  it back owns that storage; core gives it the employer's name and the price's date.

### Subscription terms lookup

Removed in #179. Code last present at `9e922e2`.

- **Core reads.** Subscriptions (name, kind, domain) through `listSubscriptions`;
  the residence country through `getProfile`, because terms differ by country.
- **Events reacted to.** None, read on request (`lookUpTerms`).
- **Core figures contributed to.** The notice deadline, but only after the reader
  applied the terms. Applying stays: `applyTerms` re-checks what any caller sends
  (`src/lib/subscriptions/terms.ts`, moved out of `lib/ai/validate.ts`) and marks
  it `assistant`, unconfirmed, until `confirmTerms`.
- **Notes.** The cancellation link is only kept when it is on the provider's own
  domain, and only the owner's own session may set one. An agent applying terms
  over the API meets both rules.

### The AI snapshots and the portfolio brief

Removed in #179. Code last present at `9e922e2`.

- **Core reads.** The whole read model through `getFinanceData`, the portfolio
  analysis (`analysePortfolio`, `analyseDividends`) and the profile brief, built
  into text by `src/lib/ai/portfolio-brief.ts` and `previewAdvicePrompt`.
- **Events reacted to.** None, read on request (`previewSnapshot`,
  `previewPortfolioSnapshot`, `/internal/ai/snapshot`).
- **Core figures contributed to.** None. They printed what a model call would
  send, for Settings' disclosure.
- **Notes.** `portfolio-brief.ts` is still imported by the advice module, which
  #174 removes; it goes with it. An agent reading the same picture today uses the
  MCP portfolio and net-worth tools, which return finished tables.
