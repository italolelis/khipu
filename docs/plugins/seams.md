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

None yet.
