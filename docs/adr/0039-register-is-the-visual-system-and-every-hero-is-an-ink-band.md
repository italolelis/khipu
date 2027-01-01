# 39. Register is the visual system, and every hero is an ink band

Date: 2026-12-10

Status: Superseded by [ADR-0048](0048-one-question-one-figure-one-picture.md): white ground, one
face, colours that belong to things. Previously: Accepted. Settled in a grilling session
after three directions were mocked
on the demo household's Overview, Cashflow and Transactions. Revises
`docs/concepts/design.md` § Typography and colour (the serif hero, the small-caps
label) and the comment in `src/app/globals.css` that keeps the display face a
system stack; revises the maintainer's earlier instruction, recorded in
`docs/concepts/design.md` § The overview's top, that the health score is the
Overview's hero. Not yet implemented.

## Context

The page contract, the withheld figure and the Insights ranking hold up, and none
of them read as generated. What did: labels set in tracked capitals above every
figure, the most common tell of a machine-made screen and in Insights' severities
the loudest text in the list; a serif hero beside system sans everywhere else; and
three heroes (Transactions, Accounts, Import) that were counts rather than the
figure their page exists to report.

## Decision

**Register is the system, light and dark.** Warm paper, green-black ink and a deep
green for identity, taken from Hallmark's Dose theme for its palette, faces and
radius, and never its plastic, grain or motion. Dark mode keeps a night palette
derived from it. The chart slots do not move, and gains and losses stay the
validated green and red: Dose's "never red" is a rule about missed doses and
cannot hold for money. Every palette change goes through
`dataviz/scripts/validate_palette.js`, both modes.

**Three faces, each with one job, vendored.** Schibsted Grotesk sets headings and
figures, with tabular numerals. Instrument Sans sets prose, labels and the amounts
in a table. DM Mono sets dates and provenance lines, the "this was measured" voice
the monospace meta line already has, and never an amount. The `woff2` files and
their OFL licences are committed and loaded with `next/font/local`, so the build
needs no network and the page makes no request, which is the way `globals.css`
already names for "a specific face wanted badly enough".

**Labels are sentence case**, in the label face a step smaller, untracked. The
figure still ends the reading, because the label sits above it.

**Every hero is the ink band.** The `Page` template's hero card becomes a band of
green-black ink with the figure in paper white and its stat row inside it, on every
route with a figure; a title route has none. In dark mode the band is a raised
surface two steps above the ground, never inverted, since a white slab would be the
loudest thing on the screen.

**What three pages lead with changes:**

- **Overview leads with Left over** (`GLOSSARY.md`), the money given no job in a
  typical month, with the health score beside it on the band. Left over is checked
  by subtracting and moves with the timeframe; the score does not move with it and
  can only be explained. One timeframe drives every card that looks back.
- **Transactions leads with what is left to sort**, with the Review card inline,
  while the queue has rows; when it is empty, with the filtered set's count and net.
- **Budget leads with what is unplanned each month**: expected income, less what
  is budgeted, less the typical spend of Categories with no Budget. Today's "left
  to allocate" counts only the budgeted Categories, and the warning under it took
  the figure back.

## Considered options

- **Refine the current system** (the serif hero, teal identity, same faces). The
  lowest risk, and it keeps the tells.
- **A dark ledger with a to-do rail on every page.** It sets figures as a ledger
  well, but the rail puts observation on every route, against ADR-0006.

## Consequences

- `globals.css`, `ui/tone.ts`, `Hero`, `Stat` and `Page` change in one slice, since
  the tokens are global; the page-contract, word-budget and figure-audit guards are
  what prove that slice, so it runs Playwright and `npm run screens`.
- The Cashflow Sankey's "Unallocated surplus" is renamed Left over.
- `docs/concepts/design.md` § Typography and colour and § The overview's top are
  rewritten when the slice that builds them lands, so they describe what is built.
