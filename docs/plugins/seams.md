# Seams: what core gives a feature that left it

> Created by #172 because #171 had not landed on its base; #171 owns this file's
> purpose and format, and the merger reconciles the two.

One entry per feature the core split (#170) touches. Each entry names the feature,
what it reads from core, the events it reacts to, and the core figures it
contributes to.

## Wrapped (#172) — moved, stays in core

- **Where it went:** from Insights to Account's fourth tab. The list is
  `/account/wrapped`, a year's story `/account/wrapped/{year}`, its share image
  `/account/wrapped/{year}/share`. `/insights/wrapped/**` redirects to the same path
  (`MOVED_ROUTES`, a `subtree` move).
- **Core reads:** the Wrapped Service (`getWrappedYears`, `getWrapped`,
  `getWrapReadiness`, `getWrappedShare`), unchanged. `GET /wrapped/{year}` and the
  `get_wrapped` / `wrap_year` MCP tools are unaffected.
- **Events reacted to:** none new. Wrapping still starts with a sync the reader
  presses for.
- **Core figures contributed to:** none. It reads the frozen snapshot.
