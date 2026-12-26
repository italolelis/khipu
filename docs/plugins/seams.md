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

### AI categorisation

Removed in #178. Code last present at `9e922e2` (the base of
`core-split/178-remove-ai-categorisation`).

What went: the rule, category and structure suggestion jobs
(`requestRuleSuggestions`, `requestCategorySuggestions`, `requestStructureSuggestions`),
their acceptances (`acceptRuleProposals`, `acceptCategorySuggestions`,
`acceptStructureProposals`), the model's sorting of the uncategorised tail
(`sortUncategorised`, its held proposals and `resolveHeldProposals`), the MCP tools
`suggest_rules`, `suggest_categories`, `accept_rule_suggestions` and
`accept_category_suggestions`, the Transactions and Review panels, and the
`autoRuleConfidence` preference (`auto_rule_confidence` on the profile).

- **Core reads.** The uncategorised, non-internal tail, grouped by merchant
  (counterparty, else description), through `store.reports.uncategorisedTransactions`.
  The whole corpus of transaction text, to count what a proposed pattern would match,
  through `store.reports.transactionText` (removed with it) and `store.transactions.list`.
  The Categories with their Buckets and parents, through `store.reports.categoryRows`
  and `listCategories` (`src/lib/categories.ts`). The existing Rules and their
  patterns, through `store.rules.list`, and the broker-row guard through
  `readRuleGuard` (`src/lib/rules.ts`). The profile's `aiEnabled` and
  `autoRuleConfidence` through `getProfile` (`src/lib/profile.ts`), and the stored
  model key through `getCredentials`.
- **Core writes.** Not a read, but the next designer needs it: it wrote Rules through
  `store.rules.create` (as `author: "model"`, `confirmed: false`, at
  `MODEL_RULE_PRIORITY`), filed rows through `applyRules` and
  `store.transactions.applyCategories`, re-ran the ruleset through `refile`, created
  Categories through `upsertCategoryByName`, re-parented them through
  `applyStructure`, and filed rows by hand through `store.transactions.reclassify`
  with `manualCategory`. Every one of those is a core write a plugin would have to be
  granted, and the Rule writes went through the same matcher as the reader's.
- **Events reacted to.** A committed import (`commitStagedImport`) and a finished
  Source sync (the `requestSync` job) both started a sort in the background
  (`sortAfterSync`), as SYSTEM, only when AI was on, a key was stored, something was
  uncategorised, and the Actor that caused the import held `khipu.rules.write`,
  `khipu.ai.write` and the reads. It never failed the import.
- **Core figures contributed to.** The Review tab's count and the Transactions hero's
  "to review" (`reviewQueueCount`): unconfirmed model Rules are added to the
  uncategorised rows. Indirectly every Category-based figure (Cashflow, Budgets, the
  savings rate), because a Rule it wrote filed rows.
- **Notes.**
  - `rules.author` and `rules.confirmed` are KEPT, and so is their precedence
    (`MODEL_RULE_PRIORITY` 60 against the reader's 50) and the Review tab's "Rules to
    confirm" list. No model writes a Rule any more, so no new unconfirmed Rule
    appears, and dropping the columns would change how existing Rules rank. Follow-up,
    not a change: decide whether to drop them once existing model Rules have drained
    (ADR-0043 left it to the schema ticket; the build kept them).
  - No table is dropped. The feature owned none: suggestion results and the held
    proposals lived in `jobs` rows (kinds `ai-rules`, `ai-categories`,
    `ai-structure`, `ai-sort`), and the threshold in the profile's preferences JSON,
    where a stored key is now inert. Old job rows of those kinds fall to the
    `khipu.read` fallback in `JOB_KIND_ACCESS`.
  - Its job was to file the tail, and a plugin or agent doing it needs only
    `create_rule` (and `reapply_rules`), which stay unchanged. The pattern checks it
    ran (`validateProposal`: matches something, not more than a quarter of the corpus,
    not catastrophic) were a model-output validator; `checkPattern` still guards
    every Rule written.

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
### Insights and advice

Removed in #174. Code last present at `0a86872`.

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


### Tax years and the jurisdiction packs

Removed in #177. Code last present at `0a86872` (`src/lib/tax/`,
`src/services/tax.ts`, `src/api/handlers/tax.ts`, `src/components/tax/`,
`src/views/Tax*.tsx`, `src/lib/property/detect.ts`, `packages/mcp/src/tools/tax.ts`).

- **Core reads.**
  - The profile (`src/lib/profile.ts`, `store.meta.read`): residence, tax notes,
    occupation, and the base currency. Residence picked the pack.
  - Transactions marked as tax paid (`taxOf`, `taxCountry`, `paidOn`) and dividend and
    interest income by year, through `store.reports.taxIncome` (`tax-income.sql`, one
    per dialect). That read had no other caller and was removed with it.
  - Trades and lots, through `loadTrades` (`src/lib/performance.ts`), with FX at the
    trade date (`loadFxRates`, `convert`), each Source adapter's declared capabilities
    (`getAdapter`), and the reader's own security classes (`readerSecurities`), to
    build the year's disposal ledger and decide what counted as crypto.
  - Holdings and accounts (`store.holdings.list`, `store.accounts.list`), including
    each account's `ownership_share` and joint flag, to split a joint figure per person.
  - Loans (`store.loans.list`), and properties and their costs
    (`store.properties.list`, `store.properties.costs`), for the property and rental
    facts.
  - The span of transactions (`store.reports.transactionSpan`), to list the years.
  - The cash position (`src/lib/signals.ts`) for the allowance and year-end findings.
  - Writes of its own only: `tax_residences`, `tax_line_marks`, `tax_document_marks`,
    `tax_filed_snapshots` and `tax_occupations`, plus the profile's `marginal_rate`,
    `marginal_rate_source` and `tax_inputs` columns.
- **Events reacted to.** None, read on request. A year's figures were recomputed from
  the record on every read, so an import, a sync, a Rule change or a price sync moved
  them without an event. The one stored result, a filed snapshot, was written only
  when the reader marked a year filed, and nothing refreshed it.
- **Core figures contributed to.**
  - Signals: an allowance finding and the year-end findings, under the `tax` domain,
    in the Overview's attention cards and `get_signals`. Both producers
    are gone and the domain with them.
  - The profile: an estimated marginal rate from the pack's questions, shown in
    Settings and handed to the advice prompt (which left with #174).
  - Property: local cost-kind names, regions, priced cost suggestions, statutory-word
    cost detection with its `acceptCostProposal` Operation, the holding-period
    milestone and treaty notice, the default currency from the country, and a link to
    the year's property line. Each figure Property shows is unchanged: a cost's kind
    and purpose were always core.
  - Portfolio: the crypto lots' holding-period date (§23 EStG and its US equivalent).
    The lots keep their date and days held.
  - Wrapped: the household-saving-rate benchmark beside the reader's own rate. A year
    wrapped before #177 keeps the benchmark it stored; a new wrap stores none.
  - The Tax section in the navigation, its print sheet and its CSV export.
- **Notes.**
  - Residence, tax notes and occupation stay as profile fields. Settings now offers
    every ISO country (`src/lib/countries.ts`) rather than the few with a pack.
  - Kept on purpose: `transactions.tax_of`, `tax_country` and `paid_on` are part of
    the record; accounts' `ownership_share` is the reader's own data and still edited,
    though nothing reads it now.
  - `store.reports.unclaimedAllocations` lost its only caller, Property's cost
    detection. It is left on the port for whoever removes it deliberately.
  - The `khipu.tax.*` Permission family was retired. A token that carries it stays
    valid and the Permission grants nothing.
  - `/tax` and every path below it redirect to `/` (`MOVED_ROUTES`' new `collapse`).
  - A Tax plugin needs, at minimum: the profile's residence, trades with their lots and
    FX at the trade date, income rows by year, holdings and accounts with ownership,
    properties with their costs and loans, and a way to add a finding to the signals
    report and a line to Property.

### The model client, its settings and the Assist slot

Removed in #180. Code last present at `74740a8`.

- **Core reads.** The stored OpenRouter key, a `connections` row with `source_id`
  `openrouter`, read through `getCredentials` (`src/lib/sources/credentials.ts`)
  behind the "AI analysis" preference (`preferences.aiEnabled`, checked by
  `assertAiEnabled` in `src/services/ai-switch.ts`). The model selection, a JSON blob
  under the `ai.config` key in `app_settings` (`scope.store.settings`, read by
  `src/lib/ai/config.ts`). The spend meter, `ai_calls`, written by `recordCall` and
  summed by `reports.aiSpend` for the Settings hint. The job queue, through the
  `guarded` and `awaitJobResult` helpers in `src/services/ai.ts`. Nothing else: every
  feature that read core figures for a model went before this (#174, #176, #178, #179).
- **Events reacted to.** None. The client ran only when a feature called it, and
  every such feature is gone.
- **Core figures contributed to.** None. Two surfaces only: the Settings providers
  hint showed the model spend in dollars, the app's own bill and the one privacy-mode
  exemption (`ai-spend`), and the page contract carried an `assist` slot between the
  stats and the sections.
- **Notes.**
  - Migration 000045 drops `ai_calls` and DELETES the stored key and the model
    selection, rather than leaving a credential nothing can use. The down migration
    recreates an empty `ai_calls` only.
  - The `khipu.ai.*` Permission family was retired. A token that carries it stays
    valid and the Permission grants nothing.
  - The model client called OpenRouter with plain `fetch`, no SDK, so the guard that
    keeps it out (`src/services/__tests__/no-model.test.ts`) checks provider API hosts
    in source as well as imports and dependencies.
  - FOLLOW-UP, NOT A CHANGE: `rules.author` and `rules.confirmed` (left open by
    ADR-0043) are kept, with their precedence unchanged. No model writes a Rule inside
    Khipu now, so no new unconfirmed Rule appears; dropping the columns would change
    how Rules a model wrote before #178 rank against the reader's. Whether an agent's
    Rules written through the API should carry an author of their own is for the
    plugin design to decide.
  - A plugin that brings a model back needs: a credential store scoped to the reader,
    the job queue with its result storage, and a way to state on a page what pressing
    a model's button will do, which was the Assist's `promise`.
