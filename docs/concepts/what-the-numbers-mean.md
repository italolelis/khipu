# What the numbers mean

This is what the words on the pages refer to. For the vocabulary of the whole app,
see the [glossary](../../GLOSSARY.md).

Derived metrics live in `src/lib/selectors.ts`, outside the components, so each
definition is stated once and is testable:

- **Contractual floor** — `fixed`. What you owe next month no matter what.
- **Committed** — `fixed + invest`. Includes deliberate saving, stoppable in an
  emergency but not spare.
- **Discretionary** — `variable`.
- **Savings rate** — `invest ÷ net income`.
- **Emergency runway** — liquid assets ÷ living costs (fixed + day-to-day) a month.
- **Financial health score** — 0 to 100, the sum of nine checks in three areas
  (safety net 30, monthly flow 35, investing 35). Each check scores partially and
  says what it found; one without its data is left out, not zeroed. The formula
  and every threshold are in `src/lib/health-score.ts`.
- **A typical month** — what the Overview's figures use: the median of the last
  three *closed* months. A month is closed once it has ended and every connected
  bank has synced past it, so a broken sync never reads as spending less. See
  `src/lib/baseline.ts`.
- **Time-weighted return** — strips out contribution timing. The figure to
  compare against an index.
- **Money-weighted return (XIRR)** — includes contribution timing. Your actual
  experience.
- **Max drawdown** — measured on the return index, never on portfolio value: a
  portfolio taking monthly contributions can fall 30% while its balance rises.

Default thresholds are named constants at the top of that file.

