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

