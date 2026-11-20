# 30. The rail lists sections, and a section's readings are tabs at their own routes

Date: 2026-11-15

Status: Accepted. Settled in a grilling session over a UI and information
architecture review, against MyCFO's onboarding and transactions screens and
OpenRouter's Activity page. Supersedes "Navigation has exactly two levels, ONE
rail" in `AGENTS.md` and the rules in `docs/agents/navigation.md` that readings
are a submenu in the rail and that "neither carrier is a route". Not yet
implemented. Built in khipu-private#407; the tests, the navigation doc and AGENTS.md describe the built state.

## Context

The rail draws two levels: `NAV_GROUPS` (which part of the reader's money) and,
nested under the current row, `SUB_NAVS` (which reading of it). The rule that put
both in one rail fixed a real defect: sections in a top menu, readings in a rail
that showed on two routes of eleven, and two in-content switchers in two visual
languages.

What it cost is visible now that five sections have readings. A reading is found
by opening a chevron in the rail, away from the content it changes; the rail
grows and shrinks as the reader moves; and a reading of a record (`/property/12`
→ Loans) is a submenu that refuses to open until the record is chosen. OpenRouter's
Activity page answers the same need with a flat rail and a tab strip under the
page title (Overview, Trends, Explore, Guardrails), each tab its own route
(`/activity/trends`) with the filters in the query string.

## Decision

**The rail lists sections only. A section's readings are a tab strip under its
title, and each tab is a route.**

- **Rail.** Group headings (Money, Wealth, Plan) over flat rows, plus the loose
  rows (Overview, Insights, Import, Settings, Account). No chevrons, no submenus,
  nothing that opens under a row. It is the same on every route.
- **Tabs.** Drawn by the section's layout, under the page title. A section's bare
  URL shows its first tab (`/portfolio` is Allocation). A record's readings are
  tabs on the record (`/property/12/loans`); the list route has none.
- **Routes for readings, query string for filters.** `/portfolio/positions`,
  `/settings/rules`, `/transactions/review`. A date range, an account or a search
  is a query parameter on whichever tab is open. Settings' `#hash` readings move to
  routes like the rest.
- **The page contract holds per tab.** Title and tab strip are frame; below them,
  each tab is a complete reading: hero, notices, stats, assist, sections. A tab
  with its own figure leads with it. `TITLE_ROUTES` covers the tabs of `/settings`
  and `/account`.
- **Tab or toggle.** A tab is a reading a person would arrive wanting, and
  nothing else: it has a URL and its own figure. A `ViewSwitch` redraws the SAME
  data another way (chart or table, by month or by year) and stays inside its
  card. Which of today's switches become tabs is the spec's audit, not this ADR's.
- **Transactions has two tabs.** Review (`/transactions/review`), the queue
  defined in ADR-0031, and All (`/transactions`), the ledger. Today's
  uncategorised / all / internal tabs become filters on All.

## Considered options

- **Keep readings in the rail.** Rejected for the reasons above: the control is
  far from what it changes, and the rail's shape depends on where the reader is.
- **Tabs as `?view=` or `#hash` in one payload.** This is what "neither carrier is
  a route" protected: Portfolio's readings arrive in one payload, so switching
  costs no server work. Rejected because it makes every visit pay for every
  reading, and because the page-contract loop cannot walk a reading that is not a
  route. Dynamic routes' readings went unmeasured for exactly that reason.

## Consequences

- **A tab click is a server render, so each tab must compute only what it shows.**
  This is the trade the old rule refused: Portfolio's `analysePerformance` is about
  330ms, and today it is paid once per visit for all eight readings. With routes it
  is paid by the tabs that need it and by no other. A tab that reads the whole
  model to show one table has reintroduced the cost without the benefit. The
  per-request memo in `lib/cache.ts` still applies; a cross-request cache is still
  the trap `AGENTS.md` describes.
- `SUB_NAVS` stops being drawn by `sidebar.tsx`; it becomes the data a section
  layout reads to draw its tabs, and `subHref` builds paths, not `?view=` or `#`.
- `PAGES` in the smoke suite gains every tab route, which closes the hole that let a
  property detail sit at 6.4 screens with every guard green.
- Old `?view=` and `#hash` links must redirect to the new routes, or bookmarks
  break.
- The word budget and scroll ceiling apply per tab, as they did per reading.
- The rule against a THIRD navigation stands: tabs replace the rail submenu, they
  do not sit beside it.

Generated with Claude AI — please review before distribution.
