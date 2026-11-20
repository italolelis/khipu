# 33. A setting one page reads is edited on that page; Settings holds what several share

Date: 2026-11-19

Status: Accepted. Settled in a grilling session on the Financial profile tab.
Not yet implemented.

## Context

Settings → Financial profile had grown to about thirty fields in one form behind
one Save. Its owner found it "not helpful and confusing". A map of what each
field changed showed why. Three were read by nothing at all: the dashboard
subtitle, which the dashboard never showed, `incomeFloor` and `driftTolerance`.
"Number format" changed only the dates in Import history. And five, the
retirement assumptions, were already tried out unsaved on Goals → Retirement,
beside the projection they move, so the reader adjusted them in one place and
saved them in another.

A setting kept away from the figure it moves can only be explained in words,
which is why the form had an info icon under almost every field. A setting kept
beside its figure shows what it does when it is changed.

## Decision

**A setting read by exactly one page is edited on that page, beside the figure
it moves.** The retirement assumptions (date, expected real return, monthly
pension funding, target income, withdrawal rate) are saved from Goals →
Retirement, and Settings keeps only a link to them.

**A setting several pages read stays in Settings**, grouped by kind:

- **About you**: residence and tax status, income, dependants, take-home pay
  and risk tolerance. Each is a fact, shown read-first as a summary that opens
  to edit.
- **What you're aiming for**: the Targets, savings rate and emergency months,
  which the health score, signals, budgets and the goal ladder all read.
- **When to flag**: the Thresholds. Only those changed from their defaults are
  listed, and the rest sit behind "Adjust".

Display settings (reporting currency, date format) are Preferences, not the
financial profile.

A setting no code reads is deleted, not relabelled.

## Considered options

- **Keep one form, regroup it and add headings.** Rejected because it keeps
  the single Save, under which an invalid drift threshold blocked saving an
  income, and it keeps the retirement fields away from the projection that
  explains them.
- **Move every setting to the page that reads it.** Rejected because the
  savings-rate Target is read by five surfaces, so it has no single home, and
  editing it from Budget would surprise a reader who meets its effect on the
  health score.

## Consequences

- A field that gains a second reader moves to Settings, and one that loses its
  last reader is deleted. Its placement is a fact about its readers, so it is
  checked whenever they change.
- Removing `note`, `income_floor` and `drift_tolerance` from the public API is
  a breaking change, released as one.
- An investment horizon is derived from a saved retirement date where there is
  one, and asked for only where there is not.
