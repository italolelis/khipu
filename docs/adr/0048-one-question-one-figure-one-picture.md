# 48. A page answers one question, with one figure and one picture

Date: 2026-12-31

Status: Accepted. Agreed with the project owner from a design canvas of every main page, in
light, dark and at phone width. Supersedes [ADR-0039](0039-register-is-the-visual-system-and-every-hero-is-an-ink-band.md)
(Register). Narrows [ADR-0007](0007-charts-are-evilcharts-on-recharts.md): the chart library
now draws the Sankey only. Revises [ADR-0038](0038-sources-is-where-data-gets-in-and-a-rule-lives-beside-its-queue.md) where it
gives Portfolio both an Allocation and a Positions tab, and removes the bar across the top.

## Context

The page contract held, and the pages were still hard to read. Four things were measured or
seen on every screen:

- **Everything had a box.** A card held tiles, a tile held a figure, a callout sat in a
  bordered block inside the card. Boxes separate; when everything is separated nothing is.
- **Three faces and twenty-four font sizes**, from 8px to 46px, many half a pixel
  apart. A reader cannot use a difference that small, and it reads as noise.
- **Colour was assigned by position.** `--chart-3` was day-to-day spending on one page and
  the third-largest broker on the next. Green was the brand, a gain, a bar inside its
  budget and a vested unit.
- **The chart library drew everything after the page had loaded**, so a chart could not be
  read, selected, tested or printed from the page itself.

## Decision

**One question, one figure, one picture.** Each page opens on the figure that answers its
question, and the drawing that explains it is the next thing. A heading is the finding where
there is one ("Dec ends €552 over a typical month"), and the subject where there is not.

**White ground, no boxes.** A page is one surface. Questions are separated by space (64px, 40
on a phone) and rows by a one-pixel line. A tint, `--surface-2`, is for the few things that
are not the page: the rail, a notice, the merchant being sorted. The ink band goes.

**One face, five sizes.** Hanken Grotesk, vendored, at 400, 500 and 600. Sizes are 14, 16, 20,
28 and 64. The monospace stack is for identifiers a reader copies, never for a date or an
amount. The annual Wrapped keeps the faces it was published with, because an old year must
not change its look.

**A colour belongs to a thing.** Fixed is grey, because it was decided before the month began.
Day-to-day is cochineal, invested is indigo, left over is lake blue. What is owned is one
indigo ramp, darker the longer it takes to reach. Green, red and amber are status and nothing
else. There is no numbered palette, so a new chart has to say what its colour means.
**Indigo is Khipu's own colour**, in place of the green that a gain also wore.

**A chart is drawn from a pure model, in the server's markup.** HTML and SVG, all of it inside
`components/charts/`, with the geometry in a `*-model.ts` that a test can call. Labels are
text. The Sankey stays on EvilCharts, because laying out a graph is work a library is for.

**What has not happened is outlined, never solid.** A payment due and a dividend expected are
the colour of their kind, as an outline with a tint (`ahead` in `AheadColumns.tsx`).

**Four changes of place:**

- **The health score is three bars**, not three rings: length can be compared, and an angle
  cannot. It keeps its number and stays beside Left over.
- **Allocation and Positions are one Holdings tab**, the shape first and then the rows that
  make it. `/portfolio/positions` redirects there.
- **There is no bar across the top.** Sync and upload are on Sources, beside the age they
  change. Hiding amounts and the theme are in the account menu. A phone keeps a slim bar
  with the logo, the state of the data, search and the account.
- **Where income comes from and where day-to-day money goes are on Cashflow's Trend tab.**
  They were the sixth and seventh question on a page that answers five.

## Considered options

- **Keep Register and fix the sizes.** It would have kept the boxes and the numbered colours,
  which are what made the pages hard to read.
- **Restyle the chart library.** Its labels, its layout after load and its one tooltip style
  are what was being worked around in seven wrappers already.

## Consequences

- `--chart-1` to `--chart-8`, `--band*` and `--neg-text` are gone, and so are the Schibsted
  Grotesk, Instrument Sans and DM Mono styles outside Wrapped.
- `lib/buckets.ts` holds the four colours of money that moved, `ui/tone.ts` the colours of
  money that is owned, and `design-system.test.ts` refuses a size, a face or a colour that is
  not one of these.
- A new kind of chart is a model and a component, written by hand. That is more work than a
  library call, and it is the price of a chart that is part of the page.
- The palettes pass the validator in both modes. Fixed grey fails its chroma floor on purpose:
  it is context, it always carries its name and its amount, and it is separated from the
  three hues by more than the colour-blind target.
