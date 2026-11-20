# Investboard — primary-source research

What this is: a fact-finding pass over investboard.de, a German portfolio and
net-worth tracker, to answer one question — **what, if anything, should khipu's
Portfolio, Net worth or Overview routes learn from their charts.** The prompt
was "I like the charts they have, quite useful", so charts are the centre of
this and the feature list is not.

Researched 2026-08-12. Every claim carries the URL it came from. Every candidate
is cross-checked against khipu's source before being called a gap, because
issue khipu-private#19 was written from competitor screenshots and two of its three claimed
gaps already existed in the code. Its own closing note: *"Anyone reading the
original screenshots should check the code before assuming a gap."*

**Bottom line.** There is less here than the marketing suggests, and what there
is divides cleanly. Almost every chart Investboard has that khipu does not rests
on **fund look-through** — dissolving an ETF into its constituents — which is a
data-sourcing problem khipu has already rejected once (khipu-private#19, "a sector Sankey:
impossible without sector data") and which nothing about rendering changes. What
*is* worth taking is smaller and better: five **honesty affordances**, one of
which (texture inside the allocation bar for the part that is inferred rather
than known) is the best idea on the site and costs khipu no new data at all. And
one figure khipu **already computes and has never rendered** — realised gain and
loss from `lots.ts` disposals.

Their scores are the thing to refuse. Five separate 0–100 composites appear
across the app and not one discloses its formula.

---

## Confidence convention

- **VERIFIED** — read directly in server-rendered markup or page text from their
  own site, with the URL recorded.
- **INFERRED FROM THEIR OWN CAPTION** — the mark type is stated by the app in
  words (`Kachelfläche = Gewicht` → treemap; `Schraffur = als Ganzes gehalten` →
  hatched fill; an `aria-label` reading `Circular progress showing 72 out of 100`
  → radial gauge). Recorded as such, and *not* extended to charts whose caption
  is silent.
- **COULD NOT VERIFY** — stated plainly rather than filled in.

---

## 1. What was verified, and what could not be

### Sources fetched, all 2026-08-12

Marketing site:

| URL | What it gave |
|---|---|
| https://investboard.de/en | nav, pricing, data-provider list |
| https://investboard.de/en/warum-investboard | positioning, "98 fixed checks", competitor set |
| https://investboard.de/en/produkt | the six-module structure |
| https://investboard.de/en/produkt/analyse | look-through, allocation, performance metrics named |
| https://investboard.de/en/produkt/strategie | four base strategies; **no visualisations described** |
| https://investboard.de/en/produkt/verhalten | ghost portfolio, cost of intervening, cohort |
| https://investboard.de/en/produkt/insights | 98 checks in 14 categories, 5 detectors, 9 chat tools |

**The marketing pages are nearly useless for this question.** They name features,
not charts. `/en/produkt/strategie` — the page that should describe the
target-vs-actual allocation view — contains no chart description at all.

**The demo application is publicly reachable with no authentication**, and it is
where everything below came from:

`/demo/wealth/dashboard` · `/demo/wealth/analyze` ·
`/demo/wealth/portfolio/allocation` · `/demo/wealth/portfolio/geographic` ·
`/demo/wealth/portfolio/pruefstand` · `/demo/wealth/net-worth/overview` ·
`/demo/wealth/dividends/{overview,analysis,projections,calendar}` ·
`/demo/wealth/rebalance` · `/demo/wealth/behavior` ·
`/demo/wealth/strategy/overview` · `/demo/wealth/anlageplan` ·
`/demo/wealth/tax` · `/demo/wealth/tax/harvesting`

### Coverage gaps, stated explicitly

- **I read markup and text, not pixels.** The dashboard document contains two
  `<svg>` elements in 198 kB; the charts render client-side. `agent-browser` is
  not installed in this environment and installing it was out of scope for a
  read-only research pass. So **axis labels, gridline counts, colour choices and
  legend placement are COULD NOT VERIFY for every chart on the site.** Mark types
  are only claimed where the app states them in words.
- **`/demo/wealth/analysis` and `/demo/wealth/returns` return HTTP 404.** The
  real routes are `/analyze` and `/portfolio/performance`.
- **`/demo/wealth/portfolio/performance` and `/demo/wealth/reflections` server-render
  only their chrome** — no content reached the HTML. Their charts are COULD NOT
  VERIFY entirely. This is a real hole: the performance route is the one most
  directly comparable to khipu's Returns view.
- **There is no App Store or Google Play listing.** Searched; nothing found. Their
  own `/en/warum-investboard` says the product is browser-based with "mobile app
  in development". So the brief's expectation that store listings would carry the
  screenshots does not hold for this product — the demo is the only visual source.
- **The demo is fabricated data and says so**, on every surface: `Beispiel ·
  offline`, `Beispieldaten · keine Live-Verbindung`, `Beispieldaten zur
  Gestaltung` ("sample data for design purposes"). This matters for one specific
  reason: several of the honesty affordances below appear as *refusals* ("not
  enough history yet"), and I cannot tell a staged refusal from real behaviour.
  They are recorded as designed states, not as proven behaviour.
- **The product is at `v0.1.0`**, printed in the demo chrome beside the account
  name. Treat the whole thing as very early.
- **I did not sign up.** No credentials, and account creation is an outward-facing
  action not authorised for this task. Everything behind the paywall is COULD NOT
  VERIFY.

### One thing verified that is not a chart, and matters most

**Their "Ist / Soll" (actual vs target) allocation figure appears on five
surfaces with four mutually inconsistent target sets, in one demo session.**

| Surface | Targets shown |
|---|---|
| `/demo/wealth/dashboard` → Allokation · Ist/Soll | Aktien 45 · ETFs 35 · Anleihen 15 · Krypto 3 · Rohstoffe 2 |
| `/demo/wealth/rebalance` | identical to the dashboard |
| `/demo/wealth/strategy/overview` → Ziel- vs. Ist | Aktien 65 · Anleihen 20 · Alternative 8 · Bargeld 7 |
| `/demo/wealth/strategy/overview` → Plan-Ledger | "Top-Gewicht **Aktien 62 %**" — contradicts its own page |
| `/demo/wealth/behavior` → Klausel 02 | Aktien 65 · Anleihen 20 · Alternative 8 · Bargeld 7 |
| `/demo/wealth/analyze` → Linsen · Plan | Aktien 60 · Anleihen 25 · Immobilien 10 |
| `/demo/wealth/anlageplan` | Aktien 62 · Anleihen 24 · Alternative 8 · Bargeld 6 |

And four different answers to "how far off am I": `7,2 pp` (dashboard hero and
rebalance), `4 pp` (an AI insight card on the same dashboard), `4,3 %`
(behavior), `0,0 %` (anlageplan).

This is demo data and may be nothing more than unsynchronised fixtures. As a
*design* finding it is the exact failure docs/concepts/design.md documents under "Two right
numbers for one word must be reconciled out loud" — and it is the strongest
argument in this document for how khipu should build the same feature: **drift is
computed in one selector and rendered on one route.** Every other surface links
to it.

---

## 2. Their charts, one per entry

Each entry: what it answers, how it is built, and immediately whether khipu
already answers that question.

### 2.1 Plan-alignment radial gauge — `Score: 72 / Leichte Drift`

*Dashboard hero.* INFERRED FROM THEIR OWN CAPTION: the `aria-label` reads
`Circular progress showing 72 out of 100`, so a radial gauge. Beneath it, in
prose: *"Ihr Portfolio folgt der Strategie zu 72 Prozent. Die Anleihen-Quote
liegt unter der Zielgewichtung. Ihre Anleihen-Quote liegt 7,2 pp unter der
Zielgewichtung."*

**Question:** am I following my own plan?

**Construction:** COULD NOT VERIFY. No page on the site discloses how the 72 is
computed.

**khipu:** does not exist, and cannot — it needs a target allocation khipu does
not hold (see 2.3). More importantly it *should* not: a 0–100 composite with an
undisclosed formula is precisely the number AGENTS.md forbids. **The valuable
half is the sentence, not the gauge** — "your bond weight is 7.2 pp below
target" is defensible, traceable and actionable, and it is already the shape
`signals.ts` emits.

### 2.2 `Portfolioverlauf` — the value / return curve

*Dashboard.* VERIFIED from its control labels; the mark type is COULD NOT VERIFY.

- Series: `Portfolio` and a benchmark.
- Range chips: `1M · 3M · YTD · 1J · 3J · 5J · Alle`.
- Benchmark chips: `MSCI World · DAX · S&P 500 · Tagesgeld · Keine`.
- **Unit toggle: `€ / %`** — the same chart rendered as money or as return.
- **Asset-class filter: `Gesamt · Aktien · Anleihen · Cash · Alternative`.**
- Caption: *"Kumulierte zeitgewichtete Rendite · externe Kapitalflüsse
  neutralisiert"* — cumulative time-weighted return, external cash flows
  neutralised.
- Footer: *"Abdeckung 11.09.2025 – 11.08.2026 · 12 Datenpunkte · Datenqualität:
  keine Rechenlücken erkannt."*
- An `Ereignisse` list beside it: dated dividend events, with `Alle Ereignisse →`.

**khipu:** `Performance.tsx` draws **two** charts, deliberately — `valueSeries`
in euros (portfolio area + a dashed "Money paid in" line) and `growthSeries` as a
rebased index in percent, with the benchmark on the second. That is strictly
better than a €/% toggle and AGENTS.md already says why: *"Never a dual axis. Two
measures of different scale get two charts."* A toggle is a dual axis in time
instead of in space — it lets the author choose which framing the reader meets
first. Range picker exists (`1Y · 3Y · 5Y · All`), and the index is rebased to
the **start of the visible window**, which their `€/%` toggle cannot express.
Benchmark exists (`prices/benchmark.ts`, four euro-quoted Xetra candidates,
overridable via `app_settings`), but is chosen in Settings rather than on the
chart.

Three things khipu does not have: the asset-class filter (see candidate 8), the
coverage stamp (candidate 4), and event markers on the curve.

**The coverage stamp is the interesting one.** khipu's substance is already
richer — `Performance.warnings[]` names the accounts whose positions the curve
cannot rebuild, `ValuePoint.unpriced`/`held` carries per-day coverage, and
`compareRisk` returns `days`, `from` and `to`. But it is delivered as an **amber
`Callout` above the chart when something is wrong and as nothing at all when
everything is fine.** That asymmetry is the defect: a reader cannot distinguish
"no warning" from "not checked". A one-line stamp under the chart that always
renders is cheap and is the most on-brand idea on their site.

### 2.3 `Allokation · Ist / Soll` and `Abweichung nach Anlageklasse`

*Dashboard and `/demo/wealth/rebalance`.* VERIFIED as a table plus, per row, a
paired `Ist` / `Ziel` mark — mark type COULD NOT VERIFY.

Per asset class: actual %, target %, deviation **in percentage points** with a
direction glyph. A badge counts states (`Abweichungen: 1 Warnung · 1 Drift`).
Then three figures that are the whole point:

- *"Anleihen −7,2 pp unter Ziel."*
- *"Rechnerischer Ausgleich zum Zielgewicht **9.205 €**"* — the euro amount that
  closes the gap.
- *"Ausrichtung 62 → 91 (+29)"* — the alignment score before and after.
- `Vorgeschlagene Trades 5 · 3 Käufe · 2 Verkäufe`.

**khipu:** `analysePortfolio` produces `byAssetClass` weights. **No target weights
exist anywhere in the schema** — `grep -rni "targetAllocation|target_allocation|targetWeight" src/` returns
nothing. Two constants for the idea exist and neither is consumed:

- `src/lib/portfolio.ts:53` — `export const DRIFT_THRESHOLD = 5;` imported by nothing.
- `src/lib/preferences.ts:120` — `driftTolerance: 5`, read and written by exactly
  one settings input (`ProfileForm.tsx:278`) and consumed by nothing.

Those two should collapse into one before either is used.

**And this is already planned.** `docs/roadmap.md` §2.8, verbatim: *"Set target
weights, show drift against the user's tolerance, and compute the trades that
restore the target. `driftTolerance` already exists in preferences and nothing
consumes it."* Its named hard part is *"rebalance with new money first. Selling to
rebalance realises gains and a tax charge; directing the next contribution
usually achieves the same thing for free."* Investboard's `/demo/wealth/anlageplan`
does exactly that — a €750 monthly contribution split across classes by target
weight (`Aktien 62,0 % → 465 €`, `Anleihen 24,0 % → 180 €`, …) — so it is an
existence proof for khipu's roadmap item rather than a new idea.

Three details worth taking, all rendering decisions:

1. **Drift in `pp`, never `%`.** "−7,2 pp" cannot be misread as "−7.2 %".
2. **The euro amount that closes the gap.** This is what makes drift actionable.
3. **A band, not a threshold.** `Driftband ±5 %` with an explicit intermediate
   state — `nähert sich` ("approaching") — between calm and tripped.

### 2.4 `Durchschau · Portfolio-Röntgen` — the look-through treemap

*`/demo/wealth/portfolio/allocation` and `/demo/wealth/analyze`.* INFERRED FROM
THEIR OWN CAPTION: *"Kachelfläche = Gewicht · Kachel wählen für Titel im
Sektor"* — tile area = weight — so a treemap, grouped by sector.

A tile is **one underlying security's weight summed across every fund that holds
it**. `SAP 14,2 % · in 2 Fonds`, `AAPL 9,0 %`. Each sector group ends with a
bundled long-tail tile (`+ 453 weitere`). `Als Tabelle lesen ›` opens the same
data as a table — the retrieval-vs-interpretation split Apple's HIG argues for
and docs/concepts/design.md §8 already cites.

Header figures: `Hinter 7 Positionen liegen 3.701 Einzeltitel`, `ETFs aufgelöst
2 von 2`, `Überschneidung 1 ETF-Paar`, and:

> **"100 % nach Anlageklasse eingeordnet · 99,8 % bis auf den Einzeltitel
> aufgelöst"**

Two separate coverage percentages, for two separate claims, on one line.
`Unbekannt (durchschaut) 2,4 %` is its own named slice rather than being folded
away.

**khipu:** cannot, and this is not a rendering question. It needs fund
constituent data khipu holds none of and has no provider for. **Issue khipu-private#19
already rejected the shallower version of this** ("A sector Sankey. Impossible
without sector data") and khipu-private#19's Out of Scope also records that asset class is
missing for 69 % of the portfolio by value and geography for all of it. This is
the same rejection one level deeper and it should not be re-proposed.

Two pieces *are* transferable and neither needs the data: the two-coverage-
percentages line, and 2.5 below.

### 2.5 `Die Basis · Das ganze Depot auf einer Linie` — hatch as confidence

*`/demo/wealth/analyze`.* INFERRED FROM THEIR OWN CAPTION: *"Anlageklassen in %
des Depots · **Schraffur = als Ganzes gehalten**"* — a single horizontal stacked
bar, asset classes as a share of the portfolio, **hatched where the holding is
held whole rather than looked through.** Read out in text beside it: `Aktien
82,8 % · davon 0,2 % in Hülle`, `Gold 9,4 %`, `Liquidität 7,8 %`.

And the note under it, which is the best paragraph on the site:

> *"'Als Ganzes gehalten' und 'noch nicht aufgelöst' sind nicht dasselbe. Ein
> Geldmarkt- oder Anleihefonds trägt von Natur aus keine Einzeltitel, da gibt es
> nichts zu öffnen. 'Noch nicht aufgelöst' heißt dagegen, dass uns die
> Bestandteile aktuell nicht vorliegen; sobald sie eintreffen, wandern sie auf
> die durchschaute Seite. **Wir zeigen immer den tatsächlichen Stand, eine
> Datenlücke wird nie als bewusste Verwahrung ausgegeben.**"*

"We always show the actual state; a data gap is never passed off as deliberate
holding." That is AGENTS.md's *"Distinguish a gap in the data from a gap in the
finances, always, and in those words"*, arrived at independently by someone else.

**khipu:** the *idea* — encode confidence as texture inside the mark — applies
directly and needs no new data. `inferAssetClass` (`portfolio.ts:117`) knows
whether it returned a class because `assetClass` was set at import (a fact the
import carried) or because a name regex matched (a guess), **and throws that
distinction away.** `Allocation.tsx` carries the caveat as prose under the tab:
*"Inferred from instrument names where the export did not say, so a fund that
renamed itself can land in the wrong row. Not a prospectus."* — and for region,
*"not one position here carries a geography of its own."* Those sentences are
true, well written, and below the chart they qualify. Hatching the inferred share
of each slice puts the caveat **inside the mark**.

Constraint check: this adds no series and repaints no survivor, so *"chart
colours are fixed slots, never cycled"* holds. Accessibility check: a hatch alone
is not sufficient, which is why Investboard prints `davon 0,2 % in Hülle` beside
it — the number carries the meaning and the texture is the affordance.

### 2.6 `Die Landkarte des Buchs` — choropleth, regions, country league table

*`/demo/wealth/portfolio/geographic`.* Three linked views. Mark types: a map with
a colour scale (its ticks render as text: `0 % · 29,3 % · 58,5 %`), a region
breakdown, and a ranked country table. Exact marks COULD NOT VERIFY.

The country table's columns are `ISO · Land · **Ggü. Markt** · Anteil`, where
`Ggü. Markt` is the deviation in pp against **world-market weight**:
`DE +17,1 pp / 19,6 %`, `US −3,5 pp / 58,5 %`. Read out above it: *"Deutschland
trägt 19,6 % der kartierten Aktienmasse, das 7,8-Fache des Weltmarktgewichts von
2,5 %. Das ist die größte aktive Länderwette in diesem Depot."*

And the denominator line, which is the honesty pattern:

> **"Kartenbasis: 79,0 % des Buchwerts · Nicht kartiert: Liquidität 7,8 % ·
> Weitere Anlagen 9,4 % · Aktien ohne Länderdaten 3,8 %"**

The base is stated, and **the residual is itemised by reason** — cash, other
assets, and equities with no country data are three different absences and are
listed as three.

Method footnote: country vectors per fund, issuer domicile for direct positions,
bonds by issuer country, and — *"nicht das Fondsdomizil: ein irisches
ETF-Vehikel macht aus Apple kein irisches Risiko"*. Closing: *"Fehlende
Länderdaten werden ausgewiesen und ergänzt, nie geschätzt."*

**khipu:** `portfolio.ts:82-89` makes the identical argument in a comment on
`ISIN_COUNTRY` — *"Sound for a single company … and deliberately NOT used for
funds: a world tracker is domiciled in Ireland and invested nowhere near it."*
Convergent, independently, and worth noting as evidence the reasoning is sound
rather than idiosyncratic.

The map needs per-fund country vectors: not available. The home-bias column needs
world-market reference weights: also not available. That second one is tempting
because it is a small static table someone could hand-enter — and it should be
refused for exactly that reason. A hand-typed index-weight table ages silently,
and *"never show a number you cannot defend"* covers a number that was
defensible when it was typed.

**The transferable piece is the `Kartenbasis / Nicht kartiert` line**, and khipu
has the same problem today: `byGeography` produces an `Unclassified` slice and
nothing states what share of the bar is classified or why the rest is not.

### 2.7 `Konzentrationsdisziplin` — the 5/10/40 test

*`/demo/wealth/analyze`, Linsen card.* Two figures, each against a stated line:

> *"Ihr größter Emittent Apple liegt bei 7,0 %, innerhalb Ihrer Linie von 10 %."*
> `Bündel über 5 %: 18,5 % von 40 %`

This is the UCITS diversification rule — largest issuer ≤ 10 %, and positions
above 5 % summing to ≤ 40 % — used as a **named, external, checkable** standard
rather than an index number.

**khipu:** `concentration` gives `top1`, `top3`, `top5` and `herfindahl`, plus
`CONCENTRATION_WARN = 25`. `top1` and `top3` are the two Portfolio stat tiles,
with `Herfindahl 1,234` as the second tile's note (`Portfolio.tsx:257`). `top5`
reaches only the AI prompt (`app/ai/actions.ts:269`), never the screen.

So the question is already answered; what differs is legibility. Herfindahl is a
number very few readers can defend or act on — it is in the note slot, which is
honest about its status, but it is still the second thing a stat tile says. "Your
largest position is at 7.0 % against your 25 % line" is the same fact as a
distance (see candidate 3).

One caveat against copying it literally: theirs is per **issuer**, which is only
honest once you have look-through — a fund's issuer concentration is invisible
without it. khipu's is per **position**. For direct holdings the two coincide;
for a portfolio that is three-quarters index funds they do not, and khipu's
version is the one it can defend.

### 2.8 Dividends — three-state monthly bars

*`/demo/wealth/dividends/*`.* VERIFIED from legend and row labels; mark type
COULD NOT VERIFY beyond `Monatliches Einkommen (2026)` with a Jan–Dec axis.

- Legend: **`Erhalten · Angekündigt · Erwartet`** — received, announced, expected.
  Three states per month, not two.
- `Netto / Brutto` toggle throughout.
- Hero: *"Erwartetes Nettoeinkommen · nächste 12 Monate — **Schätzung** — 2.396 €
  — Rund € 200 je Monat aus 7 ausschüttenden Positionen."*
- Upcoming list, per row: `Ex-Datum`, then `Angekündigt` or `Erwartet` as that
  row's own state, with net and gross.
- `/dividends/analysis`: per-position table — `Rendite · **YoC** · Einkommen ·
  Frequenz · **Qualität** (0–100 score) · Klasse` where Klasse is a tier
  (`Aristokrat · Champion · Anwärter · Regulär`).
- `/dividends/projections`: a 5-year income scenario (2027 € 3.400, 2028 € 3.620, …).

**khipu:** `dividends.ts` already computes payment history, cadence
(monthly/quarterly/semiannual/annual/irregular from the *median* gap, with
per-lot rows collapsed by date first), a forward 12-month calendar,
`trailing12`, `projected12`, `yieldOnValue`, outlier flagging for settled
backlogs, closed-position exclusion, and **per-payer confidence
(high/medium/low: "Two payments is a guess, four is a pattern")**. `Dividends.tsx`
renders four stat tiles, the calendar, and a per-payer list with a confidence dot.

So khipu's forward calendar exists and is confidence-graded — khipu-private#19 already
corrected the record on this ("a forward dividend calendar was described as
missing … it already exists"). What is genuinely different in theirs:

- **`Angekündigt` vs `Erwartet`.** Declared-but-unpaid needs corporate-action
  data. **khipu-private#19 rejected this by name** ("Provisioned dividends — money declared
  but not yet paid — needs corporate-action data the app does not have"). Still
  correct. khipu's `confidence` grades a *projection*; theirs distinguishes a
  *fact* from a projection. The distinction is better and unreachable.
- **YoC.** **khipu-private#19 rejected it**: *"Three quarters of this portfolio is
  accumulating index funds that distribute nothing, and joining a dividend payer
  to a holding by name would risk attributing the wrong income."* That reason is
  stronger than khipu-private#19 stated, not weaker: `dividends.ts:93-97` matches payer to
  holding by substring in **both directions** (`h.includes(p) || p.includes(h)`),
  which is loose enough for a boolean "is this still held" and nowhere near tight
  enough to attribute a cost basis. Do not revisit.
- **Quality score and Aristokrat tiers.** Needs dividend-growth history per
  issuer. khipu's history is the *owner's own receipts at their own changing
  position size* — a growth series from it measures purchases, not the issuer's
  policy. Reject on the same grounds.
- **Net (after-tax) income.** Not previously rejected, and khipu does hold tax
  packs with `marginal()` and allowances. But `dividends.ts`'s own header says
  the receipts are already *"net of withholding"* where the broker deducted it —
  so gross and net are muddled at the source, and a toggle would be
  gross-of-nothing on some rows and gross-of-withholding on others. Only honest
  once withholding is recorded per receipt. Data gap, low priority.

### 2.9 `Prüfstand` — the backtest, handled carefully

*`/demo/wealth/portfolio/pruefstand`.* Modes `Langzeit` / `Krisen`. Inputs: lump
sum, start date, monthly contribution, rebalancing `jährlich / quartalsweise /
ohne`. Framing: *"Ihre heutige Mischung, rückwärts durch die Geschichte
gespielt"* and *"**Hätte ich** diese Mischung … **gehalten** und monatlich …
hinzugefügt"*.

**khipu:** this is the exact trap AGENTS.md names — *"Valuing today's shares
against past prices is a backtest of the current portfolio. It looks exactly like
a performance chart and is not one."* Investboard's handling is worth recording
because it is the correct mitigation if you must ship the thing: it lives on a
**separate tab from `Leistung`**, and every sentence is counterfactual and
subjunctive so it can never be read as a record of what happened.

khipu should not build it. But the naming discipline transfers to ROADMAP §2.7
(retirement projection), whose stated hard part is the same problem.

### 2.10 Behaviour — ghost portfolio, and `Abstand zu den Linien`

*`/demo/wealth/behavior`.* The headline feature is a **ghost portfolio**: the
path the portfolio would have taken under the original plan, against the actual
one, with the gap *"priced in euros"* (`/en/produkt/verhalten`). On the demo
dashboard it renders as a **refusal**:

> *"Noch nicht genug Verlauf, um die Kosten Ihres Abweichens zu zeigen ·
> Grundlinie jünger als 30 Tage"*

and the tile `DISZIPLIN-DELTA — Daten werden gesammelt — Mindestens 30 Tage
Plan-Historie nötig`.

The small idea beside it is better than the big one. **`Abstand zu den Linien`** —
distance to the lines — renders each of the user's own rules as *current value
over its own threshold*:

| | |
|---|---|
| `Linie 1` | `4,3 / 5 %` (drift band) |
| `Linie 2` | `176 / 365` (days since review) |
| `Linie 3` | `7,2 / 20 %` (drawdown rule) |

Not a badge. Not tripped-or-not. A distance. Each rule is also stated as
`WENN … DANN …` with the user's own words as the consequence, and a per-rule
state (`Ruhig` / `Nähert sich`).

**khipu:** `signals.ts` produces deterministic ranked findings with `severity`
and `annualValue`, and the Overview renders them as `ExpandableRow`s with a
severity chip. It does **not** render how close anything is to tripping. But it
holds every threshold needed for the rules it already has:
`CONCENTRATION_WARN = 25`, `preferences.driftTolerance = 5`, `runwayTarget`,
`COVERAGE_WARN = 10`, the ≥2-trading-day stale-price rule — and `signals.ts`
computes the current value of each in order to decide whether to fire at all.
The distance is already in hand and thrown away at the boundary.

This is the direct answer to AGENTS.md's *"Twelve amber badges is not advice"*: a
badge that shows its distance stops being binary.

The ghost portfolio itself needs a dated plan baseline khipu does not hold.

### 2.11 Net worth — `Verfügbarkeit` and `Erfassungsgrad`

*`/demo/wealth/net-worth/overview`.* Hero `Gesamtvermögen 191.942 €`, with
`Aktiva 253.942 €`, `Passiva −62.000 €`, `Schuldenquote 24 %`.

Two blocks khipu does not have:

**`Verfügbarkeit — Wie Ihr Vermögen gebunden ist`.** *"Liquidität steht
kurzfristig zur Verfügung. Gebundene Werte brauchen Zeit, einen Markt oder einen
Verkauf."* Then a binary split: `Kurzfristig verfügbar 146.042 € / 58 %` against
`Gebundene Werte 107.900 € / 42 %`, and every inventory row tagged `liquide` or
`gebunden`.

**`Datenstand — Wie vollständig die Bilanz ist`.** `Erfassungsgrad 96 %`,
`Kategorien erfasst 5`, `Berechnet am 11. Aug. 2026`, with the disclaimer *"Der
Erfassungsgrad bewertet die Abdeckung Ihrer Vermögensdaten, nicht deren
Anlagequalität."*

**khipu:** `netWorth()` gives `liquid`, `investments`, `property`, `pensions`,
`liabilities`, `leverageRatio` and `unconvertible`. The Overview's `Composition`
slices already carry the liquidity fact **as prose**: *"Cash and instant-access
savings. The part you can spend tomorrow"* and *"Locked until retirement, so it
does not help a shortfall today."* So the reading exists as sentences and not as
a figure, and `emergencyRunway` already half-answers it from `liquid` alone.
Rolling it into one binary split with a percentage is cheap.

**The `Erfassungsgrad` score should be refused.** 96 % of *what*? Their own
disclaimer gives it away — it scores the coverage of data you *entered*, so it
cannot see an account you never mentioned, and the denominator is unknowable.
khipu's `pricedCoverage` is defensible because its denominator is the portfolio
total; a balance-sheet completeness score has no such denominator. The
`Berechnet am` stamp is fine, and khipu already does the harder version of it
(2.12).

### 2.12 Per-account `Stand` dates

*Dashboard, `Depots & Konten`.* Every account row carries its own as-of date, and
they differ: four brokers at `Stand 11. Aug.`, `DKB Tagesgeld` at `Stand 10. Aug.`
No rollup.

**khipu:** the Portfolio hero already does the *harder* version — it takes the
**oldest** provider `marketValueAsOf` across holdings ("a sum is only as current
as its stalest term"), excludes manually-valued positions so one hand-entered
figure cannot pin the warning amber forever, turns amber at **two** trading days
rather than one (*"a warning that is on almost every day is one the reader stops
seeing"*), and carries a tooltip naming the full range. That is better than
theirs.

But khipu's **Net worth accounts table has no date column at all** —
`Account · Institution · Rate · Balance`. Given that docs/concepts/design.md names sync-timing
as the reason there is no honest net-worth history, that is the one table where
the stamp would do the most work.

---

## 3. Honesty affordances — and the counter-finding

The brief asked how they show a partly-priced portfolio, a stale price, an
unknown classification, an estimate versus a fact. **They are unusually good at
it**, and the collected list is the most transferable material on the site. All
VERIFIED as page text.

| Affordance | Where |
|---|---|
| Money-weighted return renders `–` with *"Zu wenige Bewegungen erfasst"* | dashboard tile |
| `gesch.` (estimated) chip beside a Sharpe ratio | dashboard |
| `Preisdaten` provenance chip beside the annual return | dashboard |
| *"Daten werden gesammelt · Mindestens 30 Tage Plan-Historie nötig"* | Disziplin-Delta tile |
| *"Noch nicht genug Verlauf … Grundlinie jünger als 30 Tage"* | cost-of-deviation |
| *"Abdeckung <range> · 12 Datenpunkte · Datenqualität: keine Rechenlücken erkannt"* | under the value curve |
| *"100 % nach Anlageklasse eingeordnet · 99,8 % bis auf den Einzeltitel aufgelöst"* | look-through header |
| Hatch = held whole, plus the note separating "nothing to open" from "we don't have it" | `Die Basis` bar |
| *"Kartenbasis 79,0 % · Nicht kartiert: …"*, itemised by reason | geography |
| `Unbekannt (durchschaut) 2,4 %` as a named slice | sector treemap |
| `Schätzung` label on expected net income | dividends |
| `Angekündigt` vs `Erwartet` per dividend row | dividends |
| Per-account `Stand` dates that visibly differ | dashboard |
| *"Alle Angaben ohne Gewähr. Steuerliche Berechnungen sind Näherungen."* | tax |
| *"Keine Anlageberatung im Sinne des § 1 Abs. 1a … KWG"* | rebalance |

**The counter-finding, and it is the most important thing in this document.**
Investboard is scrupulous about **coverage** and silent about **construction**.
Five separate 0–100 composite scores appear across the app and **not one
discloses its formula on any page I could reach**:

- `Plan-Alignment 72 / 100` (dashboard hero)
- `Plan-Gesundheit 86 / 100` (anlageplan)
- `Effizienz-Score 58 / 100` (tax)
- `Dividenden-Qualität 82 / 100` per position (dividends/analysis)
- `Ausrichtung 62 → 91` (rebalance — a *prediction* of a composite's future value)

Plus `Plan-Treue 88`. So the product will refuse to print a money-weighted
return because there are too few cash flows, and will print a 0–100 judgement of
your tax efficiency with no stated basis, four tiles away. That is the exact
inversion of khipu's discipline, and it is the thing to refuse rather than copy.

---

## 4. Ranked candidates

Ordered by (value to the reader × how much khipu can already compute today).

### 1. Realised gain and loss, from the disposals khipu already computes

**Question:** of what I have sold, what did I actually make — and how does that
split against what I am still holding?

**Data:** exists, computed, tested, and rendered nowhere. `lots.ts` produces
`Disposal { date, quantity, cost, proceeds, consumed[] }` under FIFO
(`DISPOSAL_ORDER = "first-in, first-out"`), with **proceeds prorated when part of
a disposal could not be matched** — and a comment explaining that the naive
version *"reports the profit of three sales against the cost of one, on a row
that looks entirely self-consistent."* `lots.test.ts:108-109` asserts
`proceeds - cost === 300` directly.

`grep -rn "disposals" src --include="*.ts" --include="*.tsx"` outside
`lib/lots.ts` and the tests returns **only** a Brazilian tax-pack allowance
string. `lotsFor` is consumed by `portfolio/page.tsx`, which reads
`ledger.lots` (open lots) through `lotHoldingStatus` and hands them to the
**Crypto view only**. `ledger.disposals` reaches nothing.

**Route:** Portfolio → Returns. It belongs beside `absoluteGain`, which today
includes only unrealised change plus dividends.

**Cost:** a pure selector summing disposals per year, and a table. No provider,
no schema change, no new arithmetic.

**Prior rejection:** none.

**The caveat that must ship with it:** `LotRefusal` exists and is populated. A
year's realised figure has to state how much of the year's disposals could not be
matched, and khipu-private#19's own discipline says the figure is withheld rather than
estimated where refusals are material — the same rule `analysePortfolio` applies
to `gain` at `pricedCoverage < 99.5`.

Investboard's equivalent is thinner: `−1.240 € verrechenbare Verluste` on a
Linsen card, and a `/tax/harvesting` route that refuses on the demo.

### 2. Target allocation and drift, computed in exactly one place

**Question:** how far is my portfolio from the plan, and what would close the
gap?

**Data:** weights exist (`byAssetClass`). Targets do not exist anywhere. But the
missing data is **entered by the user**, not sourced from a provider — which is
what makes this the cheapest high-value item here.

**Route:** Portfolio → Holdings, beside `Allocation`.

**Cost:** a preferences field for target weights, one selector, and one chart.
`BudgetBar` is already the right primitive — actual against a fixed target tick
with a track that runs past it — which is the reuse argument.

**Prior rejection:** none. **Already specified**: `docs/roadmap.md` §2.8, which also
already names the hard part (*"rebalance with new money first"*). Fold
`DRIFT_THRESHOLD` and `preferences.driftTolerance` into one constant first;
having two for one idea is how they come to disagree.

**Take from them:** drift in `pp` not `%`; the euro amount that closes the gap; a
band with an "approaching" state rather than a bare threshold.

**Refuse from them:** the composite alignment score, and the drift figure
appearing on five surfaces. Compute it in one selector, render it on one route,
link from everywhere else. Their demo is the argument.

### 3. Distance to the line, for every threshold khipu already holds

**Question:** how close am I to the thing this app would warn me about?

**Data:** `signals.ts` computes the current value of each threshold in order to
decide whether to fire, and discards it at the boundary. `CONCENTRATION_WARN`,
`driftTolerance`, `runwayTarget`, `COVERAGE_WARN`, the ≥2-trading-day stale rule.

**Route:** Overview, as the badge on the existing collapsed signal sections and
in the `ExpandableRow` trailing slot.

**Cost:** small — carry one more field on `Signal` and render it.

**Prior rejection:** none. This is the direct answer to *"Twelve amber badges is
not advice"*: a badge with a distance is no longer binary, and the collapsed
section reads as a fact rather than a box with a title.

### 4. A coverage stamp that always renders, under every chart

**Question:** what period is this chart actually built from, and was anything
missing?

**Data:** all of it exists. `Performance.warnings[]`,
`ValuePoint.unpriced`/`held`, `YearReturns.unpriced`/`held`, `COVERAGE_WARN`, and
`RiskComparison.days`/`from`/`to` — which `Performance.tsx` already prints, but
only inside a `title` tooltip on the risk tiles.

**Route:** Portfolio → Returns, under the value chart and under the monthly
matrix. Overview, under `WealthChart`.

**Cost:** one small component. No new computation.

**Prior rejection:** none. **The defect it fixes is the asymmetry**: khipu shouts
when coverage is bad and says nothing when it is good, so "no warning" and "not
checked" look identical. Investboard's line — coverage window, point count, and
an explicit *"no calculation gaps detected"* — is the same idea rendered as a
constant rather than as an exception.

### 5. Hatch the inferred portion of the allocation bar

**Question:** how much of this breakdown did the app actually know, and how much
did it guess from a name?

**Data:** exists and is discarded. `inferAssetClass` knows whether `assetClass`
was set at import or whether a `CLASS_HINTS` regex matched; `inferGeography`
likewise. Neither returns the distinction.

**Route:** Portfolio → Holdings (`Allocation` → `Composition`).

**Cost:** `Allocation` computes a per-slice inferred share; `Composition` gains
one optional pattern fill plus a number beside the slice (`82.8 % · 0.2 %
inferred`). Constraint check: no new series, no repaint, so *"fixed slots, never
cycled"* holds.

**Prior rejection:** none. khipu-private#19's Out of Scope kept the classification *gaps*
visible on purpose ("so that a gap in my data stays visible rather than being
hidden by a redesign") — this is that instruction taken one step further, from
prose into the mark.

### 6. `Mapped basis / not mapped`, itemised by reason

**Question:** what share of this bar is classified, and why is the rest not?

**Data:** exists. `byGeography` and `byAssetClass` already produce
`Unclassified`; the reasons are distinguishable (no ISIN, fund with no name hint,
manually entered with no account).

**Route:** under the region and class readings in `Allocation`.

**Cost:** one derived line. Cheaper than 5 and works where a texture is too
subtle.

**Prior rejection:** none.

### 7. A per-account as-of column on the Net worth accounts table

**Question:** when was each of these balances last true?

**Data:** exists per account from the sync.

**Route:** Net worth → Accounts.

**Cost:** one column, reusing the Portfolio hero's existing staleness rule
(oldest stamp, provider-valued only, amber at two trading days).

**Prior rejection:** none. docs/concepts/design.md already names sync timing as the reason
there is no honest net-worth history; this makes that limitation visible in the
one table where it bites.

### 8. An asset-class filter on the value curve — named, not recommended

**Question:** what did my bonds do, separately from my equities?

**Data:** `computePerformance` walks per-security shares daily and could bucket
by `inferAssetClass`.

**Why it ranks last.** Two reasons, both disqualifying today. It is the most
expensive computation in the app — 331 ms, two thousand days across a hundred
instruments, memoised per request on a single key — so a filter means either N
curves per request or a client-side re-derivation of the whole walk. And the
class is *inferred* for most of the portfolio, so a curve labelled "Bonds" would
be a curve of whatever the regex caught. Worth recording; not worth doing until
5 or 6 has made the inference visible.

---

## 5. The two lists

### Shippable from data khipu already holds

1. **Realised gain and loss** from `lots.ts` disposals — computed, tested,
   rendered nowhere.
2. **Target allocation and drift** — the targets are user input, not a provider;
   already `docs/roadmap.md` §2.8.
3. **Distance to the line** on every existing signal threshold.
4. **A coverage stamp under every chart**, rendered always rather than on failure.
5. **Hatch the inferred share** of the allocation bar.
6. **`Mapped basis / not mapped`, itemised by reason**, under the class and region
   readings.
7. **A per-account as-of column** on Net worth → Accounts.
8. **A liquid / bound split of net worth as a figure**, not only as prose in the
   `Composition` slice notes.
9. **Drift in `pp`, never `%`** — a naming rule, free, and it prevents a
   misreading that cannot be undone once shipped.

### Needs data khipu does not have

| Wanted | Missing data | Status |
|---|---|---|
| Sector treemap, look-through, issuer-level 5/10/40, per-fund country vectors | fund constituents | **Already rejected**, khipu-private#19: "a sector Sankey — impossible without sector data" |
| Home bias / `Ggü. Markt` deviation from world-market weight | index reference weights | Not held. A hand-typed table would age silently — refuse |
| `Angekündigt` vs `Erwartet` dividends | corporate actions | **Already rejected**, khipu-private#19: "provisioned dividends" |
| Yield on cost | reliable payer→holding join + per-payer basis | **Already rejected**, khipu-private#19; the reason is stronger than stated — the join is a two-way substring match |
| Dividend quality score / Aristokrat tiers | issuer dividend-growth history | Reject on khipu-private#19's grounds: khipu's history measures the owner's purchases, not the issuer's policy |
| ETF cost drag / weighted TER | TER per instrument | Not held anywhere, not previously considered. A provider question |
| Net (after-tax) dividend income | withholding per receipt | Receipts are already partly net; a gross/net toggle would mean two things at once |
| Ghost portfolio / cost of intervening / days on plan | a dated, signed plan baseline | The targets in candidate 2 are the cheap half; the dated baseline is the expensive half and has to start being collected before it can show anything |
| Cohort comparison | other users' data | Structurally impossible — `docs/concepts/multi-tenancy.md`'s invariant is that no read crosses a user boundary |

---

## 6. What to ignore, and why

**The five 0–100 composite scores.** `Plan-Alignment 72`, `Plan-Gesundheit 86`,
`Effizienz-Score 58`, `Dividenden-Qualität 82`, `Ausrichtung 62 → 91`, plus
`Plan-Treue 88`. No formula disclosed anywhere. Direct violation of *"never show
a number you cannot defend"*. The defensible half is the **cause sentence** under
the score — *"your bond weight is 7.2 pp below target"* — and that is already the
shape `signals.ts` emits.

**The `€ / %` toggle on one chart.** khipu's two charts is the correct answer and
AGENTS.md already says why. A toggle is a dual axis in time rather than in space:
it still lets the author choose which framing the reader meets first, and it
hides the fact that the two are different measures.

**The tile density.** The demo dashboard carries roughly a dozen figures at tile
scale — `Gesamtvermögen`, `Portfoliowert`, `Jahresrendite`, TWR, MWR, `Tage auf
Plan`, `Disziplin-Delta`, YTD, `Volatilität`, `Max Drawdown`, `Dividenden YTD`,
`Cash-Quote`. That fails khipu's page contract (one hero, at most four tiles in
one row) and would fail `tests/smoke.spec.ts` § *the page contract* on the first
run. It is also the failure docs/concepts/design.md §2 already argues from Linear: *"Don't
compete for attention you haven't earned."*

**`Ist / Soll` on five surfaces.** Four inconsistent target sets and four
different "largest drift" figures in one demo session, with the Plan-Ledger
contradicting its own page. Demo fixtures, probably — but the pattern is the
warning. One selector, one route.

**`Prüfstand`.** The backtest of today's mix through history that AGENTS.md names
as a trap. Their mitigation is the right one if you must ship it — separate tab
from `Leistung`, subjunctive prose throughout — but khipu should not ship it. The
naming discipline transfers to ROADMAP §2.7.

**`Ausrichtung 62 → 91`.** Predicting the future value of your own undisclosed
composite. A number about a number.

**`Erfassungsgrad 96 %`.** A completeness score whose denominator is unknowable —
it can only measure the coverage of data you entered, so it cannot see the
account you never mentioned. Their own disclaimer concedes as much.
`pricedCoverage` works because its denominator is the portfolio total; a balance
sheet has no equivalent.

**The status ladder** — `calm / attentive / crisis`, shifting the whole view, with
a `Notiz an mein ruhiges Ich`. docs/concepts/design.md already refuses a mascot layer over the
engine ("Plum is itself retreating from 'Brain' to the plain word
'Automations'. Skip the phase"). The *content* — a note the user wrote to
themselves, surfaced during a drawdown — is a genuinely good behavioural idea
and needs none of the three-state machinery.

**Cohort comparison.** Anonymised peer benchmarking with k ≥ 50. A single-tenant
self-hosted app has no cohort.

---

## 7. The short version

Their positioning is *"Trackers show the status. Investboard shows whether you
are following your plan"* (`/en/warum-investboard`). That is why **target
allocation is the load-bearing dataset in their entire product**, and it is the
one thing on this list khipu can have for the price of a preferences field —
which is also, and independently, `docs/roadmap.md` §2.8.

Everything else divides in two. The impressive charts — the sector treemap, the
choropleth, the issuer-level concentration test — all rest on fund look-through
that khipu has no provider for and has already declined once. The genuinely
transferable material is not a chart at all: it is **five ways of admitting what
a chart does not know**, of which one (texture inside the mark for the part that
was inferred) is better than anything khipu currently does with the same fact,
and one (a coverage stamp that renders even when coverage is fine) fixes an
asymmetry khipu has today.

And the single best find is not theirs. **`lots.ts` computes FIFO disposals with
prorated proceeds, it is unit-tested, and no screen in the application reads
them.** khipu already knows what the owner made on what they sold and has never
told them.
