# 6. Insights is the one observation surface, and writing AI stays where it writes

Date: 2026-09-20

Status: Superseded by [ADR-0043](0043-khipu-calls-no-model-and-the-mcp-server-is-the-ai-interface.md): Khipu calls no model, and the `/insights` page
is removed. Previously: Accepted.

## Context

`docs/concepts/design.md` § *"Nobody puts generated prose at the top. Not one app."* settled
**where** a model's output may sit, and `components/ui/assist.tsx` made it
structural: below the figures, one shape, one per page, with a required
`promise` naming what pressing it does to the reader's data.

Nothing ever settled **how many**. Measured September 2026, the app carried
roughly **twenty AI-touching surfaces across eight of its seventeen routes** —
six `Assist` slots, three surfaces outside the slot, three places rendering
stored model output on load, and the Settings card. Every one of them obeyed the
rule. The rule was not the problem; the count was.

It was already costing something measurable. `OVER_BUDGET` in
`tests/smoke.spec.ts` records that 23 of `/budget`'s 219 above-fold words are the
mandatory `Assist` promise — copy the page is not allowed to cut, on a route that
is over budget.

Meanwhile the best findings machinery in the app was buried. `lib/signals.ts` has
produced ranked deterministic findings — each with a detail, a suggested action,
an annual value or a severity, and a `basedOn` list so any claim can be checked —
since the overview was rebuilt. They rendered as **two shut sections at the bottom
of `/`**, below the onboarding card. And a second, incompatible findings engine in
`lib/subscriptions/insights.ts` reached exactly one page, so "€150 a year you
could cancel" was invisible to the view reporting a €40 allowance gap.

## Decision

**An AI affordance that WRITES to the reader's data belongs to the page that owns
that data. An affordance that only OBSERVES belongs on `/insights`.**

This is the line that makes the consolidation a rule rather than a tidy-up.
Drafting a categorisation rule, proposing budgets, filling in a notice period,
reading a plan document, researching a valuation — these remove work, which is the
Copilot Money case `docs/concepts/design.md` § 1 already admires, and the object being edited is
on the page. Narration has no such claim.

**`FinancingNews` stays, and classifying it is what sharpened the rule.** It looks
like an observer and is not: `checkFinancingNews` calls `recordNewsCheck`, which
inserts `financing_events` rows and stamps `employers.news_checked_at`. Its output
is durable data about one employer, the grant page's stale-price callout is
downstream of it, and its consent gate is per-employer — *"Turn this on for X"* —
which means nothing on a cross-domain page.

**The portfolio review folds into the advice call rather than moving beside it.**
`Page` has one `assist` slot and `/insights` spends it on the plan, so the review
could not simply move; the alternatives were a rail submenu on the page meant to be
the quick answer, or one call. One call also fixes something that was wrong
independently: the standalone review had **no cache at all**, so every press billed
again for an unchanged portfolio, while the advice beside it had been
inputs-hashed since it was written.

**`/insights` leads with `totalOnTheTable`, and refuses `€0` in one of its three
states.** `verdict.ts` already argues why: the total sums the *monetary* findings,
so a report of pure concerns has a total of zero, and "€0 on the table" printed
above a real concern reads as the concern being worthless. That case withholds the
figure and says what is missing. The all-clear case does print `€0`, under the
verdict's own sentence, because silence means "not checked" nowhere.

**A shut row states its claim; only the reasoning folds.** The first cut hid
`detail` entirely to win the word budget, and the rows it left read *"Cash
earning nothing"* — a label, not a finding. That threw away the one thing the
comparable products all get right: every row is a complete claim **with its
number in it**. The split is by sentence instead — `detail` is written as *what
is true* then *why it matters*, the first carries the figure and stays, the
second folds.

**The page is one card, and the lists are not cards.** Four panels of
near-identical weight stacked down the column said "these are peers" about a
figure, a plan and two ranked lists. Rows already sit on `surface-2`, so
wrapping them in a `Card` put a filled block inside a filled block and the two
greys read as one muddy area. `Group` is the primitive the system was missing:
a small-caps label, meta pushed right, rows directly on the page background.
`Section` is for a thing whose body reads as a unit; `Group` is for a list whose
ROWS are the units and whose heading is a label rather than a lid.

**The one control sits beside the figure.** It lived in the plan's header for
two rounds and read, correctly, as applying to the plan — which stopped being
true when the portfolio review folded into the same call. `Hero`'s children slot
is documented for controls that say *which figure this is*; this deviates, and
deliberately. What that rule defends is that nothing PRECEDES the figure and
that the hero card binds a claim to its caveats — a right-aligned action on the
label row does neither. The `Assist` contract's substantive half is kept: the
consequences are stated before it is pressed, and with no key configured the
group says to connect one.

**And this route is over the word budget, with the measurement recorded.** 172
words at 1440×900, allowed 190. It is the first entry in `OVER_BUDGET` that is
over because of the reader's own findings rather than because of copy another
rule requires: about 130 of those words are five ranked claims. The budget was
derived against the opposite case — the old overview carried 240 words *before a
single figure about the reader's own money*. Here the figure is at y=106 and
everything after it was asked for. Hiding the claims again measured 67 words and
produced the labels described above, so the alternative was tried and is worse.

**The two findings engines become one, and which side a finding lands on is the
care.** Commitment findings enter `worthMoney` only where the figure is a per-year
one by construction — `price-rose`, `annual-cheaper`, `trial-ending`. A
`notice-due` carries one lock-in term, which may be two years; annualising it
would be exactly the faked comparability `signals.ts` refuses by name. Deadlines
become severity rather than a second ordering key, so the urgency is expressed in
the ranking that already exists.

## Consequences

**`/portfolio` and `/` lose their AI panels.** The overview keeps its hero, its
deterministic verdict sentence, its two tiles and its charts; it went from 1.77 to
1.47 screens. The verdict's money line — *"€4,000 a year across 5 findings"* — is
now the link to `/insights`, which also repairs an argument that would otherwise
have gone stale: `VerdictLine` truncates its provenance to three items on the
grounds that the full list is "a row further down this page", and after the move
it is a navigation instead of a scroll.

**The third model lane is gone.** `portfolioModels` was configurable in Settings
and, once the review folded in, used by nothing. A setting that silently does
nothing is worse than one that is absent, so it and `DEFAULT_MODELS.portfolio`
were removed. The combined call runs on the `advise` lane, whose models were
chosen for being wrong expensively.

**Two guards were found missing rather than added by this work.** The advice path
had no validation at all: `validateAction` existed, and its only caller was the
dead `NextBestActions` surface. It is replaced by `groundAdvice`, which drops any
signal id the report does not contain before the payload is stored — a stronger
check than digit-matching prose, because an id either is in the report or is not.
And the Settings disclosure promising *"exactly what gets sent"* was printing a
figures brief that was sent nowhere, because the surface that used it was the same
dead code; it now previews the real prompt. Both were pre-existing and neither was
visible until the dead surface was deleted.

**`components/ai/` now holds only the three transactions tools**, which is a
directory name that describes nothing under the new rule. Folding it into
`components/transactions/` is consistent and is a separate change.
