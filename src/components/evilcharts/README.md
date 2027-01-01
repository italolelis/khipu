# EvilCharts, vendored

[EvilCharts](https://evilcharts.com) (MIT, `LICENSE` here), copied from
`github.com/legions-developer/evilcharts` at commit `ecbd6a5db7b2` — the way
shadcn components are copied rather than installed. Only the Recharts engine, and since
ADR-0048 **only the Sankey** and the UI pieces it imports. The area, bar, composed and pie
charts were here too, until the app's other charts were drawn from pure models.

**Do not build a chart from these.** `src/components/charts/Sankey.tsx` wraps this one and is
where the app's rules live: our colours, an accessible list.
`docs/adr/0048-one-question-one-figure-one-picture.md` is why there is no second.

## What was changed from upstream

Imports were rewritten from `@/registry/ui/` to `@/components/evilcharts/ui/`.
Beyond that, every change is marked `KHIPU:` in the source, so a re-vendor can
find and carry them:

| File | Change | Why |
|---|---|---|
| `ui/recharts-tooltip.tsx` | `valueFormatter` prop | values printed with `toLocaleString()` had no currency |
| `ui/recharts-tooltip.tsx` | skip entries whose value is null | stacked one-series-per-row charts listed every row on every row |
| `charts/recharts-sankey-chart.tsx` | `Tooltip` passes `valueFormatter` and `labelFormatter` through | the formatters had no way in |
| `charts/recharts-sankey-chart.tsx` | `initialDimension` prop | at Recharts' default 320×200 a dense Sankey's padding exceeds its height and the first frame draws negative heights — console errors on every load |
| `ui/recharts-tooltip.tsx` | `linkLabel`: a link named `"n0 - n20"` reads as its two ends' labels | the Sankey's nodes are named by id, and a ribbon's tooltip printed the ids |
| `charts/recharts-sankey-chart.tsx` | `NodeLabel inline` | two-line labels collided wherever small categories sat together |
| `ui/recharts-tooltip.tsx`, `charts/recharts-sankey-chart.tsx` | amounts use the page's face where upstream used `font-mono` | an amount is never set in the mono (ADR-0048) |

## Lint and the colour guard

Excluded from `oxlint` (vendored code is not reformatted to house rules) and from
the colour-literal guard in `react-hazards.test.ts`, whose comment says why: its
literals are mask alphas and a selector, not colours on screen.
