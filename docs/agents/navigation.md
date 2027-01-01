# Navigation: a flat rail, and a section's readings as tabs at routes

> **Being revised by `docs/adr/0038-sources-is-where-data-gets-in-and-a-rule-lives-beside-its-queue.md`:**
> Sources replaces Accounts and Import, Settings moves behind the avatar, and the rail
> shows two counts that clear. This file describes what is built until those slices
> land. Categories and rules has landed: it is Transactions' third tab, see below.
> Sources has landed as a page (#103) and now has three tabs (#116), see "Sources is a
> row above the groups" and "Sources is three tabs".

> **Built (ADR-0030, khipu-private#407).** The rail lists sections only; a section's readings are
> a tab strip under its title, each tab its own route. The rules that survived the
> move: no third navigation, measure each reading after a split, a long table is
> fixed by page size, a long tree is paged by top-level entries, and what earns a
> tab is a reader arriving wanting it. The two it reversed, readings as a rail
> submenu and "neither carrier is a route", are replaced below, and their code
> (`?view=` and `#hash` carriers, the submenu, `useReading`, `subNavFor`) is deleted.

> Extracted verbatim from the repository root `AGENTS.md`, which keeps a short
> stub and a pointer here. Moved because it applies only in a specific
> situation, not on every change; keeping it out of the always-loaded
> `AGENTS.md` trims context without losing the reasoning.

### Navigation has exactly two levels, and both lists live in `lib/navigation.ts`

`NAV_GROUPS` is the first level: which part of the reader's money, drawn by
`chrome/sidebar.tsx` as group headings over flat rows, on every route, with no
chevron and nothing that opens under a row. `SUB_NAVS` is the second: which READING
of that part, drawn by the section's layout as `SectionTabs`, the first thing on the page.
A reading is a route (`/portfolio`, `/portfolio/returns`; the first tab is the bare
route); a filter that means the same on every tab is a query parameter named in the
nav's `carry`. The sidebar test asserts no submenu on any route in `PAGES`.

**One rail, and the arrangement it replaced is why that is a rule.** Sections were
a dropdown menu across the top and readings a rail down the left — two navigations
in two places in two shapes, and the rail rendered on two routes out of eleven, so
the frame appeared and vanished as the reader moved and the home page had no
navigation in it at all. A frame that is on two pages is not a frame.

**A third implementation is the thing to refuse.** Portfolio had grown a segmented
switcher inside its content column and Settings a nine-item list inside its own,
in two visual languages, neither visible from the other's page. Both are tab strips
now and both lists are data. When the next page gets long it gets a `SUB_NAVS`
entry, not a control of its own.

**Settings is a rail row AND an account-menu item, and that is a known cost.** It
became a rail destination only when the rail became the only navigation — a route
with no row has nowhere to list its own nine panels. The two doors are not the
sixty pixels apart that made the old settings gear a duplication, but if one goes
it is the menu item.

**A DYNAMIC ROUTE HAS READINGS TOO, and `SUB_NAVS` marks it `dynamic`.** `/property/12`
gets them; `/property` is a list of records and correctly gets none. Under ADR-0030
they are tabs NESTED UNDER THE RECORD (`/property/12`, `/property/12/costs`, ...): a
reading is never chosen before the property it is a reading of, which is the question
the old rail submenu could not answer from anywhere else. Three things to know before
adding another:

- `subHref`'s `on` argument is the record path, and `recordPath(nav, pathname)` reads it
  back out of the URL; `tabsFor` and `tabActive` accept only one segment past the record
  and only when it is a tab key, so `/property/12/nonsense` is no reading.
- The layout sits on the record's segment (`property/[id]/layout.tsx`) and renders
  `<SectionTabs section="property" />`; each tab is a page that names its reading to
  one shared server component, and the reading goes to the Service so the tab computes
  only what it shows. A legacy `?view=` redirect is `redirectLegacyTab(section, search, on)`.
- The tab pages are the first routes the page-contract loop walks that a static list
  cannot name: `CONTRACT_WALK` in `tests/smoke.spec.ts` carries `/property/:first/<tab>`
  and resolves the first record from the list route when it runs, skipping when none
  exists.

**MEASURE THE DYNAMIC ROUTES.** They used to escape the loop (it walked `PAGES`, static
routes only), so a property detail sat at 6.4 screens, the longest surface in the app,
with every guard green. Anything new that is a record with tabs joins `CONTRACT_WALK`.

**A SPLIT FIXES THE LEVEL IT IS APPLIED AT AND SAYS NOTHING ABOUT THE LEVEL BELOW.**
Portfolio was split into five readings, and two of the five — Holdings and Returns —
were each still several questions on one scroll at 2.8 screens. Having split a route,
measure its readings.

**A STRIP THAT IS TOO LONG FOR A PHONE GETS A MORE MENU, NOT A SCROLL (ADR-0038).** A
reading is marked `overflow: true` on its `SubSection` in `lib/navigation.ts`, and
`splitTabs` hands `SectionTabs` the tabs and the readings behind the last control.
Portfolio marks four (By month, Realised, Today, Crypto) and keeps Holdings, Returns and
Income as tabs; no other section marks any. **The menu is for a narrow screen.** From `lg` up
there is room for all seven, so the strip draws them all and the trigger is gone (ADR-0048). An overflow reading
keeps its route, its `?view=` link and its place in the page-contract loop, and while
it is active the trigger is the current tab and names it. The first reading is the bare
route and is never overflow (`section-tabs.test.ts` asserts it).

**And a long TABLE is a different defect with a different fix.** Its length is its
page size, not several questions, so `DEFAULT_PAGE_SIZE` is the lever and a split is
not: Realised at 3.8 screens and Transactions at 3.6 were one question each rendered
fifty rows at a time. Halving a record of sales into two records of sales would have
been inventing a question to match a measurement. Both open on 25 rows now.

**A long TREE is paged in top-level entries, never in rows** — `pageByTopLevel` in
`lib/category-tree.ts`, shared by Settings → Categories and by Budget. A child
without the parent above it says nothing about where it sits, which is what
`flatten` and the `depth` indent exist to show, so a page cut at row ten splits a
family and leaves the indent pointing at nothing. A page is therefore a range of
rows only incidentally, and the pager has to say what it counted: "1–10 of 31
top-level categories" beside thirteen drawn rows.

**A surface with no page size has no length — it has your data's length.** Both of
those trees crossed the 3.5-screen ceiling when the maintainer added FOUR categories,
which is the tell: nothing about either had changed. Measured at 1440×900,
Categories & rules went 3.58 → 2.51 screens and Budget 3.78 → 2.61. Expect the
ceilings to catch this again; a route whose length grows with rows needs a bound,
not a nudge.

`tests/smoke.spec.ts` § `SCROLL_CEILING` is the guard that was missing while those
two sat over three screens — 3.5 on desktop, 5.5 on a phone, because a screenful is
per device. **Read what it actually covers before trusting it:** the page-contract
loop is not `@responsive`, so on a phone only Portfolio's seven readings are
measured. Every static route is measured on desktop.

**What earns a tab is not length.** A reading earns an address when a reader would
arrive wanting it and nothing else. Net worth's emergency fund and idle cash are two
facts about one figure and stay on one page; Cashflow's Sankey, bars and table are
three drawings of one month and stay inside their card (the audit below). A section
with one reading has no strip, and a strip with one tab is furniture.

**Collapsed below the breakpoint is a DEFAULT, which is why the preference has
three values.** `auto` is the state of never having been asked and the only one the
measured breakpoint moves; `open` and `icon` are the reader's own answer and hold at
every width. A boolean cannot tell "never touched" from "deliberately opened on a
1024px laptop", and the version that used one had to hide the toggle below the
breakpoint to stop it looking broken.

**Every reading is a route, and the cost that rule refused is paid per tab.** A
reading used to be a `?view=` written with `history.pushState` or a `#hash` written
with an anchor, so that a click never reached the server: Portfolio's
`analysePerformance` is 331ms and every route is `force-dynamic`. The price was that
every visit built every reading, a hash could not be redirected or measured, and the
page-contract loop could not walk a reading that was not a route. A tab now reads
only what it shows (see Portfolio below), which is the 331ms paid by the two tabs
that need it. Old `?view=` links redirect on the server and old `#hash` links in the
browser (`legacyTabTarget`); both survive as redirects only, never as a carrier.

---

## Portfolio's readings are tabs (khipu-private#410), and the audit that decided it

**A tab is a reading someone arrives wanting, with its own figure; a switch
redraws the same data.** Audited against Portfolio's readings and every
control inside them:

| Control | Outcome | Why |
|---|---|---|
| Holdings, Returns, Income, By month, Realised, Today, Crypto | **tabs**, `/portfolio` and `/portfolio/<key>` | each answers a question a reader arrives with and has its own empty state |
| Returns chart range, Today's Day/Week/Month/Year | stay switches | same series, redrawn |
| Dividends by-payer / by-month | stays a switch | the same payments, grouped two ways |
| Positions column set | stays a switch | the same rows, other columns |
| Realised's year and page | stay query parameters on the Realised tab | a filter of that tab alone, so nothing is carried between tabs |

**The 331ms argument for `query` did not survive the split.** `getPortfolioPage`
takes the reading and reads only what it draws: Today needs the holdings and nothing else;
the performance walk is paid by Holdings (for the value line), Returns and By month; Income
reads dividends, Crypto and Realised the lot ledgers.
`services/__tests__/demo-fixture.test.ts` asserts the absence (a field never built
is `undefined`), because absence is the only way a test sees the work not done.
`performance: null` means "computed, no trades", so Realised's trade-history test
is `hasTrades`, from the ledgers, rather than from a performance walk it no longer
pays for.

**Own figure per tab.** Income leads with trailing-12-month dividends, Realised
with the net of the selection (labelled with the year when `?year=` is set,
because the totals are the selection's), Crypto and Today as before. Holdings, Returns and
By month keep the portfolio total, with its coverage notice.

**Allocation and Positions are one tab, Holdings (ADR-0048).** They were split because the
route was several questions on one scroll. These two were one question: what do I own? The
shape of it (by kind, region or broker, and how much the top three weigh) comes first and the
rows that make it are under it, at 2.1 screens. `/portfolio/positions` is a line in
`MOVED_ROUTES`, and `?view=allocation`, `?view=positions` and `?view=holdings` all land on the
bare route.

## Transactions is three tabs (khipu-private#414, ADR-0038)

`/transactions` is All, `/transactions/review` is To categorise (ADR-0049; it was labelled Review until
ADR-0048, a word for the reader's chore and not for what is in it), `/transactions/rules` is
Categories and rules (below). The ledger's filters
(`view`, `q`, `category`, `account`, `from`, `to`, `direction`, `kind`, `page`,
`size`) stay the All tab's query string, so an old `?view=uncategorised` link is
already the ledger with that filter; nothing is carried to To sort. The layout draws
the strip with a count on it (`SectionTabs`' `counts` prop), read through
`getNeedsReview({ countOnly })`, the same number both heroes quote.

### Settings and Account are tabs at routes (khipu-private#413)

Settings' three panels are `/settings` (Providers), `/settings/situation` (Your situation) and
`/settings/preferences`. Your situation was called Financial profile until it was renamed to
stop reading as a second Profile beside Account's; `/settings/financial-profile` redirects. Categories and rules was `/settings/rules` until ADR-0038 moved it
(see the next section), and Connections was the bare `/settings` until #116 moved it to
Sources (see "Sources is three tabs");
Account's three readings
are `/account`, `/account/security` and `/account/tokens`. `SectionTabs` draws the
strip and the rail draws nothing under either row.

- **Every tab is a title-led route and is named on `TITLE_ROUTES`.** The exemption is
  per route, so a new panel adds a line there beside its reason; the source guard in
  `design-system.test.ts` fails if a tab leads with a title and is not listed, or is
  listed and does not exist.
- **A tab reads only its own panel.** `getSettings(ctx, { panel })` runs that panel's
  reads and `expectPanel` narrows the result; the old single read built all five
  because a hash never reaches the server. `settings-cost.test.ts` scans every panel
  page for the expensive imports (`ruleDrift`, `listSecurities`).
- **`/settings#hash` still lands, for the panels that are still Settings'.** A
  fragment cannot be redirected on the server, so `SectionTabs` replaces it with the
  route in the browser. `#rules` names no Settings panel any more and is left where
  it is; the route `/settings/rules` redirects (below).
- **Security is a tab that may not apply.** Under OIDC or with no sign-in there is
  nothing to secure, so `/account/security` redirects to `/account` and the strip does
  not draw the tab (`hiddenAccountTabs`, passed to `SectionTabs` as `hide`): a tab that
  bounces looks broken. The Google-link
  return (`linkDestination`) lands on `/account/security?link=…`, where the methods are.

### Categories and rules is Transactions' third tab (ADR-0038)

A Rule is how the Review queue gets emptied, so it lives one tab from the queue and
the rows it filed: `/transactions`, `/transactions/review`, `/transactions/rules`,
in that order in `TRANSACTIONS_VIEWS`. It left `SETTINGS_PANELS` (Settings is
configuration only, ADR-0001) and its page moved, not copied.

- **The old route redirects from one table.** `/settings/rules` is a line in
  `MOVED_ROUTES` (`lib/moved-routes.ts`), answered with a 308 by `next.config.ts`
  before the proxy, with the reader's query carried. No page keeps the old path
  alive, and `moved-routes.test.ts` refuses a `from` that still has a page.
- **It leads with a figure, not a title.** The page was on `TITLE_ROUTES` as Settings
  configuration that reports nothing. Under Transactions it opens with its count of
  rules, so `/settings/rules` left that list and `/transactions/rules` is walked by
  the page-contract loop like the section's other tabs.
- **Its read is `getRulesPage`** (`services/rules.ts`), not a `getSettings` panel, so
  `getSettings` stays a read of configuration. `settings-cost.test.ts` still scans
  this page for `ruleDrift`, which `RulesPanel` fetches on mount.

## The audit that closed khipu-private#407: which switches stayed switches (khipu-private#415)

One test decides it: **a tab is a reading someone arrives wanting, with its own
figure; a switch redraws the same data and stays inside its card.** Outcomes:

| Section | Control | Outcome | Why |
|---|---|---|---|
| Cashflow | Bars / Cords / Table | stays a switch | one month's rollup drawn three ways (Sankey, ranked bars, table); no reading has a figure the others lack, and the month picker is shared state, so three routes would repeat one read |
| Portfolio | the seven readings | tabs (khipu-private#410) | each answers its own question and has its own empty state |
| Portfolio | Holdings by kind / region / broker, chart ranges, Today and Crypto ranges, Positions columns | stay switches | the same holdings or series, regrouped or redrawn |
| Equity | Grants / Employers | tabs (khipu-private#409) | two lists of different records, each with its own count |
| Equity | Grants award / vesting / scenario columns | stays a switch | the same grants, other columns |

Nothing in Cashflow's Bars / Cords / Table switch became a tab. Cashflow does have a strip
since ADR-0038 (below), for a different reason: Month, Trend and Committed are three questions
with three figures, not one month drawn three ways.

## Cashflow is Month, Trend and Committed (ADR-0038, #106)

`/cashflow` is Month, `/cashflow/trend` is Trend and `/cashflow/committed` is Committed, the
way Equity is wired: a `(tabs)` layout draws `SectionTabs`, each tab is a page that names its
reading to `getCashflow` (`reading: "month" | "trend" | "committed"`) so it builds only what it
draws. `CASHFLOW_NAV` is `carry: []`, because `?month=` describes one month and Trend (a window)
and Committed (the future) would silently ignore it.

- **Month opens on the last Closed month**, not the newest. `pickMonth` (`lib/cashflow-month.ts`)
  takes `closedThrough` from `baseline()`, the one definition of a closed month, so a bare
  `/cashflow` never lands on three days of spending whatever the date. A `?month=` that names a real
  month is honoured, the running one included; one that does not exist falls back to the closed month.
- **The month in progress is one line of pace** (`paceOf`): discretionary so far, and a projection only
  from day `PACE_MIN_DAY`, linking to `/cashflow?month=<running>`. Viewing the running month itself
  swaps the line for a notice that the figures are part of a month.
- **Trend's figure is the window's typical month** (`moneyFlow` over the score's twelve closed
  months, the same call the Overview makes) and Committed's is the typical committed month.
  Trend also holds where income comes from and where day-to-day money goes, over the same
  window; both were on the Overview until ADR-0048.

### Sources is a row above the groups, and its count is the page's figure (#103, ADR-0038)

`SOURCES` sits in the ungrouped head of the rail beside Overview (and beside Insights,
until #174 removed it), where Import was; Accounts (last in Money) is gone as a row and `/accounts` is a line in
`MOVED_ROUTES`. Import is not a rail row either: it is Sources' second tab (#116, below), so
`IMPORT` is gone from `navigation.ts` and the rail marks Sources on `/sources/import` through the
longest prefix. `frame.test.ts` holds the head of the rail as a named list.

**One function decides "stale", and two things read it.** `lib/source-freshness.ts`
takes each account's latest day, today and a threshold; the Sources hero reads its
`headline` (the oldest Source and its age, or "All current" with the latest day) and
`getFrame` reads its `stale.length` for the rail. Both reach it through the same
mapping (`freshnessAccount` in `lib/accounts.ts`), so they cannot be asked different
questions of the same accounts. The threshold depends on the Route:
`preferences.syncStaleDays` (default 7) for a Source on sync and
`preferences.fileStaleDays` (default 45) for one read from files, because a monthly
Statement is routinely a month old and a single fourteen-day threshold called it
stale for half of every month. A Source with any synced account is judged as sync.
Both are defaults, not laws (`DEFAULT_STALE_DAYS`).

**Rules inside it, each with its reason (the comments in the file carry the full argument):**

- A Source is stale, not an account: it is as current as its newest account, because
  one Statement or one sync covers the institution. Per account, a dormant pot would
  sit in the rail for ever.
- Stale means older than the threshold; exactly at it is current.
- An account added by hand is never stale. No Route is late for it, and the reader
  could only clear a count about it by inventing a transaction.
- A Source with no day at all has no age. It is named (`undated`) and left out of the
  count, rather than given an invented one.

**The rail's count costs one narrow read on every route**, memoised per request like the
Review count and run beside the frame's other reads: `scope.store.reports.accountActivity()`,
one row per account with its institution, source key and newest day (one subquery per
account; the Sources page's `accountOverview` is five). It reads no balance, position or
rate. It was `accountOverview` first, called lean in a comment and unmeasured, and a page's
read does not belong in every page's frame. If it ever shows up in a measurement, the fix is
a narrower store read or none, not a cache across requests (AGENTS.md § Models, on `cache.ts`).

**No balance is drawn on Sources.** The balance column, the converted and positions
lines and the "summed from" note left with it; Net worth is the one place a balance is
drawn. A route that carries a count needs its row in `RAIL_COUNT_ROWS`; Insights was never
in it, and #174 removed the row itself.

### Sources is three tabs: Accounts, Import and Connections (#116, ADR-0038)

`/sources` (Accounts, the table of every account with how it arrives and its latest day),
`/sources/import` (upload a Statement and the import history) and `/sources/connections` (what
Settings' first tab held), in `SOURCES_VIEWS`, one `SOURCES_NAV` entry in `SUB_NAVS`, a
`sources/(tabs)/layout.tsx` that draws the strip, and `carry: []`. The section is called Accounts
on screen and its first tab All accounts (ADR-0049): a strip reading "Accounts, Import,
Connections" under an Accounts heading is the section naming itself.

- **The old addresses redirect from one table.** `/import` to `/sources/import` is a line in
  `MOVED_ROUTES`, 308 with the query kept. So is `/settings/providers` to `/settings`: **when a
  section's first tab leaves, the first tab left takes the bare route** (`subHref` links the
  first tab as the section's own path), so Providers moved to `settings/(tabs)/page.tsx` and its
  old address is the moved one. `/settings` itself is not on the list, because it still has a
  page and `moved-routes.test.ts` refuses a `from` with one: a bookmark to it lands on
  Providers, not a 404.
- **Settings keeps exactly Providers, Your situation (then Financial profile) and Preferences**, all title-led, so
  `TITLE_ROUTES` lost `/settings/providers` (the page is gone). The Sources tabs lead with a
  figure and are not on it: Connections' is its count of live connections, which it can defend,
  so it is a `Hero` and not a `PageTitle`. Two source-reading tests hold the folders to the
  tables both ways (`frame.test.ts`).
- **The bank-consent callback is not a moved route.** `/banks/callback` is the redirect URI a
  reader registered at the vendor and it did not move, so nothing the reader configured at the
  vendor breaks. What moved is where the callback lands afterwards: `bankConsentReturnUrl` sends
  the reader to `/sources/connections?bank=…&reason=…` (it said `/settings`), where the result
  notice is, because on the bare `/settings` it would be on a tab that never draws it. Two
  tests pin the landing (`bank-consent-callback.test.ts`, `bank-connections.test.ts`). A Consent
  the native app started is forwarded to the app by `proxy.ts` and never reaches the route (ADR-0045).
- **The Providers step a bank needs is inline on Connections.** A bank is read through the
  reader's own application at a vendor (ADR-0016) and until it passes Test there is no list of
  banks to offer. `views/Connections.tsx` draws `BankApplicationCard`, the Providers panel's own
  component and not a copy, in the place the list of banks goes, until the application is
  `connected`; then it draws the list. The card stays on Providers, where it is managed. The
  source scan in `bank-connections-ui.test.tsx` still holds the vendor's name to that one file.
- **Links that said "Settings" and meant "connect a bank" now point at the tab**: the onboarding
  step, the empty states of the money pages, the Cockpit's sync gap. Links that meant a key or a
  model (stale prices, the unpriced portfolio) stay on `/settings`, which is Providers.

## The command palette reads the same table (#112)

⌘K or Ctrl+K anywhere, or the Search control at the top of the rail (a magnifier in a phone's bar), opens
`chrome/command-palette.tsx`. ADR-0038 left it out of the redesign because a search box that
did nothing was a claim the app could not keep; it is drawn now because every row in it goes
somewhere.

- **Its places are the navigation table**, built by `placeEntries` in `lib/command-palette.ts`:
  every rail row, the avatar's two doors, and every tab of a static section at the address
  `subHref` gives it. A record's readings (Property's) are left out, because they
  need a record the palette cannot name. `command-palette.test.ts` walks `SUB_NAVS` and fails
  if a tab is missing, so adding a tab adds it here with no list to edit.
- **Accounts and Sources come from the frame** (`Frame.directory`), from the same memoised
  `accountActivity` read as the stale count, so the palette costs no extra query. An account goes to
  `/transactions?account=…`, the All tab's own filter; a Source goes to `/sources`.
- **Searching transactions is a link, not a query.** The last row for any text is
  `/transactions?q=…`, which the All tab's server query already reads and paginates. The
  palette does not fetch rows, so there is no second search with its own ranking.
- **The trigger is the first thing in the rail**, above the places, because it is another way to
  the same places. There is no bar over the content to put it in (ADR-0048).
