# Khipu Wrapped — a proposal

What this is: the design for a yearly story of the reader's money, told in
cards, like Spotify Wrapped. Nothing here is built. It was settled in a grilling
session with the owner on 2026-12-23 and checked against a clickable prototype
on the `prototype/wrapped-designs` branch (`prototypes/wrapped/`, an invented
household). The decision to freeze each year is ADR-0042.

It is written to be approved, amended or refused before code. Section 13 records
the questions settled after the session, and section 14 is the build order.

---

## 1. What it is

Once a year, after a cutoff date the instance owner sets, each reader can wrap
their year. Khipu does one last sync, computes the year's facts from the grain,
freezes them, and plays them back as ten full-screen cards: what came in and
went out, where it went, the place they went most, where they paid, the months,
subscriptions, investments, a money personality, and a summary. Four of the
cards can be shared as an image that carries ratios, ranks and counts, never an
amount.

The story lives at `/insights/wrapped/2026`. It is observation, so it belongs
to Insights (ADR-0006), and it carries no model output in v1.

## 2. Decisions already made

| # | Decision | Why |
|---|---|---|
| 1 | **Frozen once wrapped, never recomputed** (ADR-0042) | A story a reader shared must still say the same thing later. |
| 2 | **One cutoff per instance**, `KHIPU_WRAPPED_CUTOFF=MM-DD`, default `12-22` | Spotify cuts off before the holidays so the story can arrive before the year ends. The owner sets it, not the code. |
| 3 | **A surprise**: no countdown, no announcement, and the year's route does not exist before the cutoff | It is meant to arrive, not be waited for. |
| 4 | **The reader wraps**, any day after the cutoff | Syncing is the reader's act (ADR-0017), and the last sync is part of wrapping. |
| 5 | **The window is 1 January to the cutoff**, by transaction date | The same window every year, so years compare. |
| 6 | **December is partial and says so**: it is drawn but never ranked | A 22-day month would always win "quietest". |
| 7 | **No date in the story** | The story is about the year, not about when it was cut. The cutoff is stored, not shown. |
| 8 | **Wrapped exists from 2026 on.** Earlier years are only a comparison baseline | There is no 2025 story to open, but 2025 is still last year. |
| 9 | **Comparisons recompute last year from the grain**, over the same window, at wrap time | The first wrapped year has no predecessor, and a reader may skip a year. |
| 10 | **A comparison is withheld unless the two windows are like for like** (§ 6) | A year-on-year line over a source that only started this year is a fabrication. |
| 11 | **Coverage gaps get one caveat, on the intro card** | Said once, where the story starts, rather than on every card. |
| 12 | **Designs are immutable once released**, one folder per year, hash-pinned by a test | A 2026 story keeps looking like 2026. |
| 13 | **Copy is code**: deterministic templates, plain second-person facts | Never show a number you cannot defend, and no model writes a figure (AGENTS.md). |
| 14 | **Net worth is v2** | There is no net-worth history to draw a year from. |
| 15 | **A model may later add an opt-in "tell me the story" layer** | Never in v1, and never one that writes a figure. |

## 3. The cutoff and the window

- `KHIPU_WRAPPED_CUTOFF` is `MM-DD`, read once at start, defaulting to `12-22`.
  It applies to every reader on the instance. An invalid value fails start-up
  with the variable named, rather than falling back silently.
- The word in code and docs is **Wrapped cutoff**, never bare "cutoff": ADR-0040
  already uses "cutoff" for `users.sessions_valid_after`.
- The year's window is `[YYYY-01-01, YYYY-MM-DD]`, inclusive, by transaction
  date. 356 days with the default.
- **Months.** January to the month before the cutoff are whole months and come
  from `src/db/rollup.ts::mergedPeriods`, so `coversSources` applies exactly as
  it does on Cashflow. The cutoff's month is a **partial month**. It is summed
  from transactions up to the cutoff date. If a stored aggregate claims any of
  its sources (`coversSources`), the partial month cannot be computed without
  double-counting, so it is left out and the intro caveat says so.
- **Before the cutoff** the year's route returns 404 and the API answers `404`,
  which is the same thing a reader would see for a year that never existed.

## 4. Wrapping

The page before a year is wrapped is a single screen with no story:

1. **Freshness first.** Each Source's last successful sync, in plain words
   ("bunq, today", "Trade Republic, 9 days ago, statement import").
2. **One button: "Wrap 2026".** It starts a job (`defineJobOperation`, as long
   syncs already do, roadmap 3.3d) that:
   1. runs `requestSyncAll`, which is the same loop the Sync button runs, with
      single-flight per Source;
   2. refreshes prices (`considerPriceRefresh`);
   3. computes the facts (§ 5) and stores the snapshot (§ 7);
   4. opens the story.
3. **A Source that fails does not stop the wrap.** It is named in the intro
   caveat ("bunq didn't sync, so its last 9 days are missing"). A rate-limited
   aggregator is recorded the way it already is (`connections.rate_limited_at`)
   and never retried by the wrap.
4. **No backfill.** Wrapping syncs the `recent` range only. It never pulls a
   year of history, for the same rate-limit reason.

A second Wrap for the same year is refused with `409`.

## 5. The facts

Each figure comes from the selector the app already uses for it. Wrapped adds
year-window plumbing, not new definitions. Amounts are in the reader's
reporting currency (`meta.currency`), converted at the date of each transaction
as everywhere else.

| Card | Figure | Definition and source | Withheld when |
|---|---|---|---|
| Intro | transactions, sources | count in the window; Sources with a transaction in it | — |
| Money | money in, spent | sum of income and of fixed + variable over the window's months | — |
| Money | savings rate | **ADR-0028's rate**, `invest ÷ net income`, over the summed months | `NO_INCOME_FOR_RATE`, `INVESTED_MORE_THAN_INCOME`, as `cashflowMetrics` decides |
| Money | last year's rate | the same, last year's same window, recomputed | not like for like (§ 6) |
| Money | months spending exceeded income | whole months only, named | — |
| Money | population line | the reader's jurisdiction pack `benchmarks` (§ 8) | no pack, or the pack has none |
| Categories | top five, share | sum of `categorySpend` over the months, top-level Categories in spend Buckets | fewer than one Category |
| Categories | biggest change | largest percentage rise against last year's same window, among the top five | not like for like |
| Merchant | most visited | the `merchantKey` (`src/lib/subscriptions/normalise.ts`) with the most distinct days paid; named by `displayName` | no spend transactions |
| Merchant | most money | the `merchantKey` with the largest spend | — |
| Travel | countries, currencies, days per country | § 9 | the card is left out entirely when no Source in the window records a country |
| Months | per-month spend | the months above, December partial | — |
| Months | biggest, quietest | among whole months only | fewer than two whole months |
| Subscriptions | count, cost, newest | tracked subscriptions active at any point in the window; cost is `listSubscriptions`'s `perYear`, worded "a year" | none tracked: the card is left out |
| Portfolio | return | time-weighted, `computePerformance` over the window | no holdings, or `analysePerformance` refuses (a part-priced portfolio) |
| Portfolio | best, worst month | monthly time-weighted returns in the window | — |
| Portfolio | dividends | count and sum of `analyseDividends().months` in the window | — |
| Personality | three axes | § 8 | an axis cannot be measured: the Egg |

Two selectors need a widening, and nothing else needs a new definition:

- `analysePerformance` takes `from` but not `to`. It ends today. It needs a `to`
  so a wrap on 3 January still measures the year.
- There is no year sum of dividends. It is a sum over `months[]`.

**Copy.** Every line is a template over these facts, written as a plain fact in
the second person: "You spent the most in August and the least in February."
No taglines, no sentence fragments in pairs, no idioms, no jargon a reader has
to decode ("points"), and no shaming words ("just", "splurged", "too much").
Method and sources sit behind a "How we know" button on each card, not on its
face.

## 6. Like for like

A comparison with last year is shown only when **every Source that contributes
to this year's figure has transactions on or before 1 January of last year**,
and no month of last year's window is a stored aggregate that this year's is not
(or the reverse). Otherwise the line is left out, and "How we know" names the
Source that broke the comparison. This is a story, not a Stat, so a left-out
line is not a dash. Its reason is one tap away.

## 7. The snapshot

A table `wrapped_snapshots`, in both schemas, following `tax_filed_snapshots`:

| Column | |
|---|---|
| `id`, `user_id` | scoped through `Scope`, like every table |
| `year` | unique with `user_id` |
| `cutoff` | the `MM-DD` in force when wrapped |
| `generated_at` | when the reader pressed Wrap |
| `facts_version` | which shape `facts` has |
| `design_version` | which design draws it, normally the year |
| `benchmarks` | JSON: the population figures used, with source and date |
| `inputs_hash` | over the facts' inputs, like `advice` |
| `facts` | JSON: every figure in § 5, including the reason for each one withheld |
| `sync_failures` | JSON: Sources that failed the last sync, for the caveat |

The schema comment says that **no event writes this table except Wrap** (ADR-0008
asks every precomputed table to name its writers). `isolation.test.ts` covers it
like every table.

## 8. The money personality

Three axes, each against a published yardstick rather than against other
readers, so it works on an instance with one reader.

| Axis | Measure | Yes when | Yardstick |
|---|---|---|---|
| **Keeper** / Flow | the savings rate (ADR-0028) | ≥ 20% | the 50/30/20 rule (Warren and Tyagi, *All Your Worth*, 2005) |
| **Steady** / Seasonal | median of month-to-month spend change, whole months | < 29% | JPMorgan Chase Institute: a typical household's spending moves about 29% month to month |
| **Grower** / Holder | `invest ÷ (invest + Left over)` over the year | ≥ 50% | ECB household financial flows, 2025: euro-area households put more into deposits than into funds |

Both "Left over" and the savings rate are existing glossary terms, so the
personality adds no figure of its own.

| | Steady + Grower | Steady + Holder | Seasonal + Grower | Seasonal + Holder |
|---|---|---|---|---|
| **Keeper** | Beaver | Squirrel | Owl | Camel |
| **Flow** | Bee | Otter | Fox | Dolphin |

Every animal is a compliment. The card shows the animal, its name, one plain
sentence ("You save a lot, spend evenly and invest most of your savings.") and
the three traits. The measures and their sources sit behind "How we know".

**The Egg.** When any axis cannot be measured (the savings rate is withheld,
fewer than four whole months, or nothing was kept), the reader gets an Egg: "Not
enough of the year to tell yet." It is a state, not a ninth animal, and it says
which measure was missing.

**The population line.** A dated `benchmarks` field on the jurisdiction pack,
for example Germany's national household saving rate from Destatis. It is
frozen into the snapshot and left out when the pack has none or the
jurisdiction is unknown (`XX`). National statistics measure saving differently
from Khipu, so the line is a rough comparison, and "How we know" says so.

**The animals.** These are original, flat three-quarter-view illustrations from
one construction kit: a 240-unit canvas, light from the top left, three tones
per material, one ground shadow. The prototype's `animals.js` header records the
rules. Each animal has a breathing loop, a blink and one signature action, all
off under `prefers-reduced-motion`. The share image uses the same drawing,
standing still. The frame is a stepped-weave border, not the chakana, which is a
sacred symbol.

## 9. Travel, and what it needs first

The travel card needs facts the grain does not have yet. **That is a separate
change that ships first** (§ 14, step 0):

- `transactions` gains `country` (ISO 3166-1 alpha-2), `original_amount` and
  `original_currency`, all nullable, in both schemas. `RawTransaction` gains the
  same.
- **Adapters fill them only where the Source states them.** Nothing is inferred
  from a merchant's name.
  - bunq: the payment's `geolocation` gives the country. `BunqClient.payments`
    drops it today.
  - Trade Republic: `original_amount` and `original_currency`, which are in the
    export and not read.
  - Wise: the exchange columns.
  - N26: the original amount it writes into the description.
  - Enable Banking and Amex: unknown until checked.
- **No backfill for 2026.** The owner's Enable Banking limits rule out
  re-syncing the year. Only transactions imported after the change carry a
  country, so the 2026 card will mostly read "at least". A statement import
  refreshes the facts it owns (AGENTS.md § Persistence), so re-importing a file
  fills them.

On the card:

- **Countries**: distinct `country` values in the window, home included. The
  card leads with abroad.
- **Currencies**: distinct `original_currency`, plus the reporting currency.
- **Days per country**: distinct dates with a payment there.
- **"At least"** whenever any Source in the window cannot record a country.
- **Home year**: when every recorded country is home, the card says so ("1
  country all year: Germany").
- **No card** when no Source in the window records a country at all. A home-year
  card on no evidence would be a claim the data cannot make.

Country names start unticked on the share sheet. The count is shareable.

## 10. The story

The prototype is the reference. In short:

- **Ten cards**, in order: intro, money, categories, merchant, travel, months,
  subscriptions, portfolio, personality, summary. A card whose facts are absent
  is skipped, not shown empty.
- **The player**: progress bars you can tap, tap left or right, hold to pause,
  arrow keys, space, Escape to close, autoplay at about 7 seconds a card (12 for
  the reveal), and a close button.
- **The reveal**: "Your money personality is…" holds for about 1.5 seconds
  before the animal.
- **The cords**: every figure is drawn as a khipu. A pendant's length is the
  figure, to scale, and a length that cannot be defended is not drawn. Knots
  spell the digits of the figure in the caption, with each place in a row across
  the cords and a key on the card. Only a named figure carries knots.
- **Each card has its own surface.** Every text colour on it is checked against
  that surface: 4.5:1 for body text, 3:1 for figures and graphics. Chart colours
  are fixed slots.
- **Accessibility**: each card has a text list of its figures for screen
  readers, a polite live region announces each card change, keyboard focus is
  visible, touch targets are at least 44px, and nothing sits under the buttons.
- **Full screen**: a route outside the `(dashboard)` group (like `/login`), so
  it has no frame, while the URL stays under `/insights` (§ 13.3). The page contract's
  smoke loop does not walk dynamic routes. The route is listed with its reason
  wherever the contract guards need it.
- **Motion** is `motion`, already a dependency: cords draw, knots cinch, figures
  count up, all honouring reduced motion.
- **Design folder**: `src/wrapped/designs/2026/` owns the colours, fonts,
  illustrations and card layouts. A test pins a SHA-256 of each released folder.

## 11. Sharing

> Changed after release: each shareable card now draws its own image, the
> allow-list grew, and the image moved out of the pinned design folder. See
> ADR-0042's amendment and `docs/concepts/wrapped.md` § Sharing. What follows is
> the proposal as it was approved.

- **Shareable cards**: money, portfolio, personality, summary.
- **Allow-list**: savings rate, last year's rate, investment return, country
  count, top Category. The last two start unticked. Never an amount, a merchant,
  an account or a country name.
- **The image** is rendered on the server by `next/og` (Satori) at 1080×1920 and
  1080×1080, from the snapshot, never from live data. Satori cannot read woff2,
  so the design folder carries TTF copies of its OFL fonts. Values hang as
  equal-length cords, so no length implies a size.
- **Hand-off**: `navigator.canShare({ files })` opens the system share sheet.
  Otherwise "Copy image" and "Download". There is never a public link: the image
  leaves only through the reader's own device.

## 12. Surfaces

- **Release**: from the day after the Wrapped cutoff, the Overview shows one
  dismissible notice ("Your 2026 is wrapped and ready"), and Insights lists each
  wrapped or wrappable year.
- **API** (spec-first, `api/openapi.yaml`):
  - `GET /wrapped/{year}`: the snapshot, `404` before the cutoff or if not
    wrapped, with distinct problem types.
  - `POST /wrapped/{year}`: starts the wrap job, `202`. `409` once wrapped,
    `404` before the cutoff.
- **MCP**: `get_wrapped` and `wrap_year`, thin over the API (ADR-0012).
- **The share image route** is UI-only, on `UI_ONLY` with its reason, because an
  agent has no device share sheet.
- **Environment**: `KHIPU_WRAPPED_CUTOFF` in `.env.example` and
  `docs/reference/environment.md`.

## 13. Questions settled after the session

Answered by the owner on 2026-12-23, after the first draft:

1. **The subscriptions card shows what they cost**: `perYear` for the tracked
   subscriptions, worded "a year", not what was paid in the window.
2. **The money card shows the savings rate only.** It is ADR-0028's rate, the
   same as Cashflow's, and the card does not add Left over beside it. A reader
   who kept their surplus in cash sees it on the personality card instead, as a
   Holder.
3. **The story's route sits outside `(dashboard)` and still shares the
   `insights` segment**: `src/app/insights/wrapped/[year]/page.tsx` beside
   `src/app/(dashboard)/insights/page.tsx`. Next refuses only two groups that
   resolve to the SAME path (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/route-groups.md`,
   "Conflicting paths"), and these are `/insights` and `/insights/wrapped/2026`.
   Confirm with a build when the route lands.
4. **No population line for Brazil** until the pack carries a sourced, dated
   household saving rate (IBGE). The line is simply absent, as for any pack
   without one.
5. **One reader per Wrapped.** A household Wrapped waits for households (roadmap
   2.10).

## 14. Build order

Each step is one issue, and each ships on its own.

0. **Country and original currency on transactions** (§ 9): columns in both
   schemas and migrations, `RawTransaction`, and the bunq, Trade Republic, Wise
   and N26 adapters. No backfill. This is useful without Wrapped (Cashflow could
   show foreign spend), so it is not blocked on the rest.
1. **The year's facts**: a pure `src/lib/wrapped/facts.ts` over existing
   selectors, with the partial month, the like-for-like rule, `to` on
   `analysePerformance`, and the personality axes. Unit-tested on fixtures, and
   checked against a copy of a real database.
2. **The snapshot and the Operations**: ADR-0042 accepted, `wrapped_snapshots`
   in both schemas, the port, `getWrapped`, `wrapYear` (a job), the API, the
   MCP tools and the parity guards.
3. **The story**: the full-screen route, the player, the pre-wrap screen and the
   2026 design folder with the hash test.
4. **The personality**: `benchmarks` on the packs, and the eight animals plus
   the Egg from the construction kit.
5. **Sharing**: the `next/og` route, the TTF fonts and the share sheet.
6. **Release**: the cutoff variable, the Overview notice, the Insights listing
   and the docs.
