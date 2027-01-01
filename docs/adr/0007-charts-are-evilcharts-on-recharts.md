# 7. Charts are EvilCharts on Recharts, drawn in the browser

Date: 2026-10-03

Status: Accepted, narrowed by [ADR-0048](0048-one-question-one-figure-one-picture.md): the Sankey is
the one chart still drawn by the library; the rest are drawn from pure models. Supersedes the rule in `AGENTS.md` that charts were
hand-written SVG with no chart library.

## Context

Every chart in the app was hand-drawn: two SVG charts (the value/index line and
the cashflow Sankey) and five built from divs (ranked bars, the composition bar,
budget bars, monthly spend, committed spend). The server rendered each one in
full. That arrangement had real reasons behind it — fixed palette slots, one axis,
a Sankey whose columns shared a px-per-euro scale — and it had a real cost: the
charts looked like what they were, careful diagrams with no motion and no
polish, and every new kind of chart was a component written from nothing.

The maintainer wanted the charts to look and move like the ones a charting library
produces, and pointed at [EvilCharts](https://evilcharts.com): Recharts (and
optionally ECharts) styled on shadcn, with Motion for the entrances. Asked
directly, the maintainer's call was that drawing charts on the server is not worth
keeping — let the browser draw them.

## Decision

**All seven charts are EvilCharts' Recharts components**, vendored into
`src/components/evilcharts/` (MIT) the way shadcn components are, and wrapped by
the app's own components in `src/components/charts/` with the same props as
before, so no view changed shape.

| Chart | EvilCharts component |
|---|---|
| Value / index over time | area chart — gradient area, dashed unfilled area, reference line |
| Spend by month | composed chart — stacked bars, income line, partial month hatched |
| Committed spend | bar chart — deadline pins as reference dots |
| Ranked rows | horizontal bar chart, one series per row so each keeps its colour |
| Composition | horizontal stacked bar, one row |
| Budget | horizontal bar against 1.5× budget, budget as a reference line |
| Cashflow flow | Sankey, `sort={false}` so the buckets keep their order |

**The wrappers own the rules the library does not know.** One axis, palette slots
through `ChartConfig`, `niceDomain` for ranges and ticks, spend anchored at zero
and value lines not. `AGENTS.md` § *Charts are EvilCharts on Recharts* lists them.

## What it cost, and what was done about each

- **The server no longer draws the chart.** Recharts measures its container in the
  browser, so the server's markup holds no geometry and no labels, and a chart
  appears after hydration rather than with the page. Accepted as the maintainer's call.
  Two consequences were not acceptable and were fixed:
  - *A reader with a screen reader got nothing* — the old Sankey was `role="img"`
    with an `aria-label`, and Recharts' SVG is no better. Charts a reader needs
    to read now carry an `sr-only` list of what they show.
  - *Tests that counted SVG geometry had nothing to count.* The Sankey's shape —
    which nodes exist and what flows into what — moved into a pure
    `charts/sankey-model.ts` with its own tests, and the view tests read the
    accessible list instead of `<rect x=…>`.
- **Recharts' Sankey lays out its own nodes.** The hand-drawn one existed because
  generic layouts "resolve ties differently and drift". Recharts keeps one scale
  across columns, `align="justify"` puts every category in the last column, and
  `sort={false}` stops it interleaving the buckets to save crossings. The labels
  are one line each, with the figure on the label's own line, because two-line
  labels collided wherever several small categories sat together.
- **About 7,400 lines of vendored code.** It is not edited lightly: the README in
  that folder lists every change, each marked `KHIPU:` in the source, so a later
  re-vendor can carry them forward.
- **A larger client bundle: about 205 KB gzipped**, measured at the change —
  every client chunk together went from 513 KB to 719 KB, and almost all of the
  difference is the one shared chunk that carries Recharts and Motion (213 KB),
  loaded by any route with a chart. The largest single cost of this decision,
  and accepted with it.

## Rejected

- **CSS motion over the hand-drawn charts.** Built first, and it gave the
  entrances, but not the look; the maintainer wanted the library.
- **Recharts without EvilCharts.** The polish asked for — gradients, the reveal
  masks, tooltip cards, hatched bars — is EvilCharts' work, and writing it again
  would be the hand-drawn approach with a dependency added.
- **Keeping the hand-drawn Sankey alone.** It would have left one chart in a
  different visual language beside six others, which is the drift the design
  system exists to prevent.
