# 1. Settings is configuration only, and the reader is named

Date: 2026-08-30

Status: Accepted

## Context

The Settings page carried **1,934 words** (1,045 of them visible on arrival) across
nine rail panels. The Sources panel alone was 559, and 281 of those were resting
prose on the panel the rail lands on by default. Measured at 1440×900 against the
real database, that panel put **236 words above the fold**.

`docs/concepts/design.md` opens by explaining that the overview was rebuilt because it *"carried
240 words above the fold before a single figure about the reader's own money"*. So
Settings sat at the number that document exists to condemn, and broke no rule
doing it.

**Because the only word budget in the repo is scoped to `/`.** An audit of
`docs/concepts/design.md` and `AGENTS.md` found three quantitative rules (160 words above the
fold, 2.5 screens on the overview, a 3.5-screen ceiling everywhere) and two
positional ones (a caveat goes under its figure; AI output never above the
figures). It found **no rule of any kind about who the reader is**, their
expertise, or what vocabulary they may be assumed to know. The word "reader"
appears about a dozen times in `docs/concepts/design.md`, always as the subject of a
measurement, never as a defined audience.

That absence is the root cause. Nine panels of accurate, carefully written,
developer-voiced prose passed every check there was, because every check measured
quantity and none measured register.

Two further findings shaped the decision:

- **The vocabulary was never agreed.** `GLOSSARY.md` defined the language for
  money, markets, crypto, equity, property, saving and spending, and had no entry
  for Source, Connection, Statement or Import. With no shared words, each card
  defined its own terms in place — which is the mechanism behind the word count,
  not merely a coincidence alongside it.
- **The beginner-friendly writing already existed and was unreachable.** Every
  *file* adapter's `description` and `setupHint` is passed to `ImportFile`, which
  reads only `id` and `name`. Five adapters' worth of plain-English, per-bank
  export instructions were dead code, while all of the rendered developer-facing
  copy came from the two API adapters. The jargon shipped; the help did not.

## Decision

**The reader is named, per surface.** Connections and Import are beginner-first:
they assume no knowledge, and explanation is earned by asking for it. The
remaining configuration panels are owner-first, where density beats
approachability. One voice was never going to fit both a first upload and a
preferences form.

**The word budget binds every route, not just `/`.** 160 words above the fold, one
number, no per-surface exceptions. `docs/concepts/design.md` already records what happened when
the *height* rule was scoped to one page — *"for a year it was tested on this page
only, which is how two paged tables came to sit at 3.6 and 3.8 screens with
nothing saying so"* — and the word rule had the same shape. Only Sources exceeds
160 today, so this costs one panel now and guards the other eight for good.

Settings' rail panels are **readings** in `docs/concepts/design.md`'s existing sense — their own
tiles, their own empty state — so the budget applies per reading. The rail is a
client component, so the test must click each one; measuring only the default hash
is how eight panels went unmeasured.

**Settings reports nothing, so it renders no hero card.** `docs/concepts/design.md` § *"The two
exceptions"* already grants Settings an exemption from the figure rule. That
exception licensed *no figure* and was silently read as *an empty card*: a
bordered box most of a phone wide, containing the word already printed in the
sidebar and again in the app bar. The hero card exists to stop a caveat being
scrolled away from the claim it qualifies; with no claim there is nothing to bind.
The page contract becomes: a route leads with a hero card, **or** with a
`PageTitle` and no card, the second branch being a named list so a page cannot
drift into it.

**Two panels are not settings and leave.** Accounts is a table you read, and moves
to `/accounts` in the MONEY group. Activity is import history, and becomes a
reading on the new `/import` route so that "bring data in" and "what happened when
I did" are one place. Account moves behind the avatar menu, where `docs/concepts/design.md` § 4
already says it belongs. Market data and AI analysis merge into one Providers
reading, being the same shape of thing. Five configuration readings remain.

**Import is a route, not a panel.** Five of seven adapters are file-based and the
only reliably working API source is one broker, so upload is the primary data
path — and it sat three levels deep while "Sync every connected source" was one
click from anywhere in the app bar. `/import` gets its own nav entry above the
groups, because it is not "money", it is how money gets in. It also becomes a step
in the existing `onboarding.ts` checklist, and it renders the `setupHint` of the
detected institution — one hint, on demand — which makes that field honest instead
of decorative.

## Consequences

The vocabulary in `GLOSSARY.md § How data gets in` has to land before the copy is
rewritten, because the cuts depend on the remaining words carrying meaning. The
hero-contract change has to land before Settings loses its card. Those are real
ordering constraints and the reason this became a spec with blocking edges rather
than one pass.

Conditional copy — setup hints, field helps, preview strings, 889 words of it — is
deliberately **out** of the budget. Explanation behind a click is where explanation
belongs, and Q17 adds one on purpose; a budget there would penalise the pattern
chosen as the answer.

Deferred, with reasons rather than silence:

- **A real guided setup.** The checklist exists and is adequate; a designed
  first-run experience is its own effort.
- **`STARTER_PACKS`.** Documented in `rules.ts` as *"offered per country during
  setup"*, offered nowhere, reachable only from a CLI. Reviving it at `/import`
  would turn a copy-and-layout change into a categorisation feature. Filed
  instead — including the point that a comment claiming a behaviour which does not
  exist is the same defect as the `AGENTS.md` non-negotiable corrected in khipu-private#95.

The risk being accepted: naming two readers means two voices in one product, and
voices drift. The mitigation is that the budget is one number for both, so drift
shows up as a failing test on whichever surface grew.
