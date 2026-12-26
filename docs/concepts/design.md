# Design

Why the screens look the way they do, and what was read before deciding.

Written after the overview was rebuilt in July 2026. The page was 3.2 screens
long and carried 240 words above the fold before a single figure about the
reader's own money. This file exists so the next person to add something to
that page knows what it cost to take things off it.

---

## The measurements

Two numbers decided most of the argument. Both were taken with Playwright
against the real database, not estimated.

| | before | after |
|---|---|---|
| Page height | 2,887px (3.2 screens) | 1,443px (1.6) |
| Total words | 784 | ~150 |
| Above the fold | 240 words, 7 figures | ~110 words, 20 figures |

The test that guards this lives in `tests/smoke.spec.ts` and fails the build if
above-fold prose exceeds 160 words or the page exceeds 2.5 screens. It is a
budget, not a target — see the scroll data below.

**And for a year it was tested on this page only**, which is how two paged tables
came to sit at 3.6 and 3.8 screens with nothing saying so. Measured August 2026,
at 1440×900 against the real database:

| | before | after |
|---|---|---|
| Portfolio → Realised | 3.8 screens | 2.8 |
| Transactions | 3.6 | 2.2 |
| Portfolio → Holdings | 2.8 | 2.4 as Positions, 1.1 as Allocation |
| Portfolio → Returns | 2.8 | 2.3 as Returns, 1.3 as By month |
| One property | 6.1 and 6.4 | 1.8 purchase · 3.9 costs · 1.2 loans · 1.2 instalments · 1.2 valuations |
| Settings → Categories & rules | 3.58 | 2.51 |
| Budget | 3.78 | 2.61 |

**A property was the worst of them** and had never been measured, because the route is
dynamic and the page-contract loop only walks static ones. Six screens and fifteen
components: costs, loans, instalments and valuations are four separate stores with four
separate forms, stacked in one column in the order they were built. They are four
readings now, with the purchase — its dates, its holding period, and the one
destructive control on the route — as the fifth. Costs is still 3.9 screens and the
only reading over the ceiling; that is one 15-row table plus two proposal panels, and
it is the next thing to look at rather than something this pass fixed.

Two different causes, and they take different fixes. **A reading answering several
questions is split** — Holdings became Allocation and Positions, Returns became
Returns and By month, the same treatment the route itself got when it became five
readings. **A long table is its page size**, and nothing else: Realised and
Transactions are one question each, so the default page went from fifty rows to
twenty-five (both still offer 50 and 100 through the reader's own picker). Inventing
a second question to split a record of sales in half would have been the wrong fix
for the same measurement.

### The word budget binds every route, and every reading of one

Applied August 2026, and it is the same sentence as the paragraph above with
*height* replaced by *words*. The 160-word budget was scoped to `/` for a year, so
the Settings page reached **1,934 words, 1,045 of them visible on arrival**, and the
reading its rail lands on by default put **236 words above the fold** — four short
of the 240 this document opens by condemning. It broke no rule doing it, because
every rule there was measured quantity on one path and none measured register or
audience. The decisions are in `docs/adr/0001-settings-is-configuration-only.md`.

**One number, every route.** `WORD_BUDGET` in `tests/smoke.spec.ts`, asserted by
the page-contract loop from the same helper the overview uses.

**And two routes that cannot meet it, named with their measurement.** Extending the
rule was expected to cost one reading and cost three. `/budget` measures 219 words
above the fold, of which **87 were copy other rules require or protect**: 23 were the
`Assist` promise this document made mandatory (gone with the slot, #180), and 64 are
caveats qualifying figures. Cutting its 59-word section description outright lands it at exactly 160,
which is not under — so it is two rules meeting rather than a careless page.
`/equity` is over by one word, and 47 of its 161 name the two grants missing from
its chart, which is the most protected kind of sentence in this codebase.

`OVER_BUDGET` records both, with the count each measured at 1440×900 in August
2026 plus the width of one more named record. It is a **ceiling, not a licence**: a
listed route that grows past its own number fails, and the line is deleted the day
the route reaches 160. The margin is small and stated, for the reason the scroll
ceiling gives — pinned at the measurement exactly, `/equity` read 161 on one run and
162 on the next, because the sentence that puts it over NAMES the grants missing
from its chart and one more grant is six words. The line catches a route that grows
by a paragraph and ignores one that grows by a name. A named list
with the argument beside it, for the same reason `TITLE_ROUTES` is one and
`pageContract` takes an argued `dashes` allowance — the alternative was a number
loose enough to mean nothing on the twelve routes that comply. The keys are
themselves asserted against the walked routes, so a renamed route cannot leave an
exemption nothing can revoke.

**A record is not prose, so it is not counted.** Anything marked `data-record`
(today, each connection card) is skipped. Added October 2026 (khipu-private#226), because
Connections measured 176 on a real database when about 40 of those words were its
own copy: the rest was three connection cards, so a reader could break the budget by
adding a bank. The reader's own findings were `/insights`' content and stayed
counted, until #174 removed the route. **And the count waits for anything marked `aria-busy` to finish**:
Providers failed at random because its instrument table arrives after mount, and
until it does the card below sits above the fold.

**And per reading, not per route.** Settings is one route with five readings behind
a client-side rail, so the loop only ever measured whichever one was mounted by
default — eight of the nine it had then were invisible to every length check in the
suite. The readings are enumerated from `SETTINGS_NAV`, never from a list in the
test, so one added later is measured without a second edit; the failure names the
reading, because "Settings is over budget" sent somebody to the wrong panel.

**Not per device**, unlike the ceilings below. A screenful is per device and a word
is not, and a phone showing fewer of them at once is an argument for the budget
rather than an exemption from it.

**Conditional copy is deliberately outside it** — setup hints, field helps, preview
strings, 889 words of it. Explanation behind a click is where explanation belongs,
and the per-institution export hint on `/sources/import` is that pattern chosen as the
answer to this very problem; budgeting it would penalise the fix.

That also settled the Financial profile reading (Your situation now), which was 190 words. 54 of them
were German tax explanation rendered inline by `ProfileForm`, which builds its
jurisdiction fields by hand and so never went through `Field` — two renderers with
one length rule between them and the second had never heard of it. They go behind
the icon now, from the same `INLINE_HINT_CHARS` constant. Nothing was deleted:
`Info` keeps the text in the DOM and points the control at it, so it is quieter,
not shorter.

**Who the reader is, is now a decision per surface.** Connections and Import are
beginner-first: no assumed knowledge, explanation earned by asking. The five
configuration readings are owner-first, where density beats approachability. One
voice was never going to fit a first upload and a preferences form. The accepted
risk is that two voices drift, and the mitigation is that the budget is one number
for both — so drift surfaces as a failing test on whichever surface grew.

The vocabulary those surfaces share is `GLOSSARY.md` § *How data gets in*: Source,
Connection, Statement, Import. The word count was a consequence of that glossary
being missing, not a coincidence beside it — with no agreed words, every card
defined its own terms in place.

---

Every route now carries a **regression ceiling** as well as the budget: 3.5 screens
at 1440×900, 5.5 on a Pixel 7. Three things about those numbers, because the second
one looks wrong against the scroll data below.

- **They are per device, because a screenful is.** The same page is more screenfuls
  on a phone — that is a fact about the phone, not about the page. Measured, the
  longest page is 2.8 screens on desktop and 4.5 on the phone.
- **A surface with no page size has no length of its own — it has your data's.**
  Two trees crossed the ceiling when the maintainer added FOUR categories, which is the
  tell: nothing about either page had changed. A tree is paged in **top-level
  entries**, never in rows, because a child without the parent above it says nothing
  about where it sits — `pageByTopLevel`, shared by Settings → Categories and
  Budget. Measured at 1440×900: Categories & rules 3.58 → 2.51 screens, Budget
  3.78 → 2.61.
- **A phone at 5.5 is well past the three screenfuls NN/g measured**, and that is not
  a second opinion about the research. Nothing on this side of the budget has been
  designed for the phone yet: `npm run screens` captures 412px precisely so someone
  can look, and every figure in the table above was taken at 1440. The ceiling
  records where the phone IS, so a regression is visible; the budget records where
  every viewport should be.
- **Both are loose on purpose.** A guard set at today's maximum goes red when an
  instrument name wraps a table row, which teaches everyone to raise it. 3.5 is 40%
  over the budget — far enough to survive that, near enough to have caught both
  pages that were over it.

And read what the guard covers before trusting it: the page-contract loop is not
`@responsive`, so on a phone only Portfolio's seven readings are measured. Every
static route is measured at 1440.

### The frame, measured the same way

Added in August 2026, when navigation became **one rail on every route** carrying
both levels — sections as rows, and the current section's readings as a submenu
under the row you are on. It replaced two navigations in two shapes: a dropdown
menu across the top for sections, and a rail down the left that existed on two
routes out of eleven for readings. The frame appeared and vanished as the reader
moved, and the home page had no navigation in it at all.

A rail is width taken off the widest table in the app, so "how wide may it be, and
when must it give the width back?" is a question with a measured answer rather than
a chosen one. Taken with
Playwright against the real database, by squeezing each candidate into a viewport
too narrow for it and reading what its scroll container had to hold:

| | min-content | columns |
|---|---|---|
| Returns matrix | **814px** | 15, none droppable — twelve months plus the two totals that check them |
| Transactions | 811px | 5, two of which drop below `sm` |

So the returns matrix is the widest thing in the app, by three pixels, and it is
the one that decides. The content column costs a fixed **106px** around it — 56px
of `main` padding at `sm` and above, 50px of `Section` card padding — and an open
rail costs **240px**. Which gives the breakpoint:

    814 + 106 + 240 = 1160px

At exactly 1160 an open rail and an intact matrix fit with nothing to spare, and
below it the rail collapses to 56px of icons.

**A default, and only a default.** The first version forced the collapse and then
had to hide the toggle so it did not look broken — which is a rule wearing a
default's clothes. The preference is therefore three-valued: `auto` is the state of
never having been asked and is the only one the breakpoint moves; pressing the
toggle spends it and records an answer that holds at every width. A reader who
wants labels on a 1024px laptop gets them, and the matrix scrolls sideways inside
its own container exactly as it does on a phone.

**On a phone it is not a rail at all.** A 56px column against a 412px viewport
clipped the section menu to "M", wrapped a source card to one word per line and
pushed the document sideways by 20px. So below `sm` it became a horizontal strip
under the bar: it cost height, kept its labels, and had nothing to collapse —
the one width where the toggle is genuinely absent.

**The strip has since become a bottom bar** (#110, ADR-0038). Eleven sections
scrolling sideways meant most of them were off screen, and the strip cost ~44px
above every figure. Below `sm` the sidebar is gone and the thumb's edge holds
five cells: Overview, one button per group, Insights. A group opens a **sheet**
listing its sections, so every section is two taps away (the group, the section);
Sources is a status link in the top bar ("Data current", or "N stale", from the
same `counts.stale` the sidebar and the Sources hero read), and Settings and
Account stay behind the avatar. The bar is built from `NAV_GROUPS` (`BOTTOM_BAR`),
never a second list. A sheet is a disclosure rather than `Drawer`'s modal: Escape
closes it and returns focus, Tab leaves it, nothing is trapped. The frame pads its
foot by `--bottom-bar-clear` (the bar plus the safe-area inset) so the last row of a
table is never beneath it. A section's own readings stay the tab strip under its title.

`FRAME` in `src/lib/navigation.ts` holds the numbers and derives the breakpoint
from them; `frame.test.ts` holds the stylesheet to them — including that the media
query names `auto` and nothing else — because a media query can read neither a
constant nor a `var()`. Two tests in `smoke.spec.ts` re-measure rather than trust:
one asserts an untouched rail still fits the matrix exactly at 1160, the other sets
the rail both ways at one viewport to prove that **collapsing is what returns the
width**, rather than that the width happens to be there.

One thing this measurement exposed rather than caused: the benchmark badge on the
Returns view is a 55-character clause in a `whitespace-nowrap` primitive, 346px
wide, which had been clearing a 412px phone by 26px. It wraps now.

---

## What the research said

Three agents read Apple's Human Interface Guidelines, the wealth apps closest
to this one, and Plum specifically. Sources are listed at the end. The findings
that changed the design, in order of how much they changed it:

### 1. Nobody puts generated prose at the top. Not one app.

Seven products examined, four of which ship an LLM. **None of them put its
output on the home screen.**

- **Parqet** ships *no AI panel at all* and exports portfolio context to the
  user's own model, publishing the reason: a language model is *"schwach,
  sobald präzise aktuelle Zahlen gefragt sind"* — weak the moment precise
  current numbers are needed.
- **getquin** makes its agent pull-based, on its own tab.
- **Plum** has two LLM surfaces and puts neither on home. Spend Insights lives
  in the Spend tab and **refuses to generate for the first 24 hours** after an
  account is linked. Plum Plan is a full-screen builder entered deliberately.
- **Copilot Money's** AI does categorisation and never writes. It was a 2024
  Apple Design Award finalist for *removing work*, not narrating it.
- **Stripe** does interrupt at the top of Home — but only with **things that
  have a state that clears when you act**: an unresolved dispute, a failed
  verification. Never an observation.
- **YNAB** ships editorial content and puts it at the *bottom* of Home.

NN/g's usability testing of AI output found people *"did not have the patience
to read through everything"*, and that a response filling the viewport left
them *"overwhelmed"*. Their rule is a truncated pyramid: the answer plus
necessary caveats, everything else behind a follow-up.

**Applied here:** the advice card moved below the figures and is shut by
default, with a count on the header. The feature is intact; it no longer
charges the reader 240 words for arriving.

### 2. The hero is one number, and six tiles is not a hero

Range: `$3,292,415.39` with `↑1.23% Past week` beside it. Vyzer: `Total net
worth $5,690,815` with `▲14.34%`. Finanzfluss puts the absolute gain *"rechts
daneben"* — literally to the right of the total.

Linear's 2026 refresh gives the principle: **"Don't compete for attention you
haven't earned."** Six equal tiles means no hierarchy, and the hero has to
fight five siblings.

**Applied here:** one hero, and the two surviving tiles answer what the hero
cannot — is the month working, and how long could it stop working for. Return
and dividends moved to the Portfolio tab where they have room to be explained.

### 3. Scroll depth: three screens is a cliff, not a guideline

NN/g eye-tracking:

- **57%** of viewing time is above the fold
- **74%** in the first two screenfuls, **81%** in the first three
- **65%** of above-fold time is in the **top half of the first viewport**
- *"People still don't scroll a lot — they rarely go beyond the third
  screenful."*

The old page put its AI card in the highest-attention region on the screen and
its two ranked lists in the residual 19%.

**Plum's home is roughly 1.5 screens and is the best-organised of the seven
examined.** Two-to-three screens is a ceiling. It is not something to aim for.

### 3b. The wordmark tops the navigation; where you are tops the content

Applied August 2026, and it was the pair the wrong way round for a week. The rail's
head carried the current section's name and the bar above the content column carried
`Khipu•`. **The product is the fixed thing and belongs at the top of the fixed
column; where you are changes as the reader moves and belongs over the content that
moved with it.** Every comparable does it this way.

It is not a page title returning to the chrome, and the distinction is structural
rather than a promise: the bar derives the section from the URL itself. There is no
prop, so no page can put anything there — which is exactly why the `title` and
`center` props were deleted rather than left unused when page headings moved into the
content column.

**And a submenu opens without going there first.** getquin puts a disclosure chevron
on any row that has children, drops the list open in place, and lets the reader click
the thing they came for. Before that, reaching Portfolio's Realised from the overview
was two navigations — one to discover the readings existed, one to choose. The
current section's submenu starts open; the chevron flips any of them either way.

A reading of a RECORD is the exception: `/property/12` has readings and `/property` is
a list, so Property's chevron appears only once a reader is on a property. A submenu
that needs an argument the rail does not have is a submenu that would guess.

### 3c. The logo: knots before the name

Applied October 2026 (khipu-private#312). **The logo is the cord mark followed by the drawn name**,
and it lives in one component, `Wordmark` (with `CordMark` for the mark alone). The
standalone files — light and dark, plus PNGs for places that cannot render the
component, such as the README and Auth0's login screen — are in `public/brand/` and
change with it.

- **The mark is a khipu:** a top cord, three pendant cords of different lengths, and a
  knot tied on each at a rising height. Read as the object, and as growth.
- **Knots are bands across the cord.** Square knots centred on the cords read as mixer
  sliders; round beads went soft against a grid-based interface. Both were tried.
- **The i's dot is a knot.** The name is drawn as SVG strokes, not set in a font, and
  its only colour is the square over the i.
- **Colour is two tokens:** ink is `currentColor`, the knots are `--brand`. No hex in
  the component; the theme decides.
- **At 16px the mark is cut to two cords** (`public/favicon.svg`). The full mark is too
  much detail for sixteen pixels; one knot on one cord read as a plus sign.
- **The collapsed rail keeps the mark and drops the name**, through the component's
  `wordClassName` hook — never a second hand-drawn copy.
- **The accessible name is "Khipu"**, never the shapes.

### 4. Account belongs behind one avatar, and the avatar opens a menu

Apple's HIG: *"Use a tab bar to support navigation, not to provide actions"*,
and *"put general, infrequently changed settings in your custom settings
area"*. Health puts the whole profile behind an avatar top-right; Apple Card
puts every account destination behind a single `⋯`.

Both open a **menu**. An avatar whose entire behaviour is one hidden action —
which is what this app shipped first, swapping the initials for a sign-out
glyph on hover — is a control nobody trusts, because the only thing it does is
the most destructive thing it could do.

**Warning from Plum:** its trailing cluster has rotted into three items —
`Earn £25`, a badged chat bubble, and the avatar — plus an `Upgrade` pill in
the leading slot. Keep it to exactly one avatar. The moment a second thing
lands there it becomes a growth surface.

**Where it sits now (#102, ADR-0038).** The avatar is at the foot of the sidebar,
with the owner's name beside it, and opens Account, Settings and Sign out
(`AVATAR_MENU` in `lib/navigation.ts`). Neither Account nor Settings is a sidebar
row: the rail lists places that show money. On a phone the rail is a strip with no
foot, so the app bar keeps one avatar there, and `display: none` on the other
means a screen only ever has one account menu.

### 5. Truncate and delegate, rather than collapse

**This one contradicted what was built first, and Plum is right.**

Plum's home collapses nothing. It shows a hero number, a four-segment
composition bar, and **exactly four rows — each with a chevron that navigates
to its own tab.** No accordions anywhere on the dashboard.

An accordion costs a tap, hides state, makes scroll position jump, and leaves
the reader unsure whether they have seen everything. A chevron row gives the
same density with an unambiguous destination.

Where Plum *does* use progressive disclosure — the automations screen — it
**segments by state**: active rules with their values first, then a `More
rules` header, then the available ones. A section header, not a toggle.

**Status:** partially applied. The overview still uses collapsed sections for
the two ranked lists, because those lists have no detail screen to navigate
to yet. Giving them one is the correct fix and is on the roadmap.

### 6. A composition bar beats a pie chart, and the article that says otherwise is wrong

The MyAssets article prescribes *"pie charts and bar graphs to break down
wealth distribution"*. Treat that article as vendor content marketing — it is
published by MyAssets and ranks MyAssets third in its own listicle.

The two apps that follow its advice most literally have the two worst home
screens of the seven: **Exirio** stacks two full-width donuts before any
number appears, and **Vyzer** traps its hero inside a donut, forcing the type
size down to fit the ring's inner diameter and then repeating the same
composition in tiles below.

NN/g on dashboards: quantities are read preattentively through **length and 2D
position**; pie and donut charts are *"notoriously poor at most
information-communication tasks"* and should be *"avoided most of the time"*.

**Applied here:** "Where the money is" was a single horizontal stacked bar with
a legend, not a donut, for as long as the overview led with net worth.

**And where a donut is allowed — decided October 2026, after the app had one look
for every part of a whole.** The overview's bar, Net worth's ranked bars and
Portfolio's allocation bar were the same mark three times. A donut now draws the
second and third, under three conditions `charts/Donut.tsx` enforces rather than
trusts: the question is the *shape* of a total rather than which part is bigger;
the legend beside it carries every exact figure, so nothing has to be read off
an angle; and past six parts the smallest fold into a named "Other". It is never
a page's hero figure. The overview kept its bar until October 2026, when the
health score became its headline and the composition left with the net-worth
hero it explained (ADR-0008's change; `views/Overview.tsx` says why). The bar
remains the right mark wherever comparing the parts is the point.

### 7. Apple's Wallet field model, as a forcing function

The most transferable artefact in the HIG for a finance surface. Apple forces
pass authors into six ranked tiers: logo, **header fields** ("critical
information that remains visible when the pass is collapsed"), **primary
field** ("the most important information people need"), secondary/auxiliary
("useful, but less critical"), footer ("supplemental"), and back fields
(settings and legal text).

*"Keep the pass front uncluttered… Place details people don't need often on
the additional pass information sheet."*

**Use it as a test:** before adding anything to the overview, name which tier
it is. Only tiers 2 and 3 are allowed at hero scale. Tier 6 is a different
screen.

### 8. Charts: when one earns its place

Apple's disqualifying test: *"If you simply need to provide data — and you
don't need to convey information about it or help people analyze it —
consider offering the data in other ways, such as in a list or table."*

Retrieval → a searchable list. Interpretation → a chart.

Other rules worth keeping:
- **~4 grid lines**, not seven. Seven "might be overwhelming."
- **Bar charts of spend anchor at zero. Line charts of a value do not** — a
  forced zero baseline flattens every signal worth seeing.
- **Continuity:** *"a chart should retain its shape and any numbers apparent
  in an earlier view should be preserved."* A detail view shows more of what
  was already seen, never something different.
- **Solid line = actual, dashed = projected, vertical rule at Today.** From
  Quicken. Needs no legend.
- Nicholas Felton's description ladder: label → self-contained → **interpreted**.
  *"Sales for the past 30 days are up 12%, totaling 1,234 pancakes"* beats
  *"Sales in the Past 30 Days"*. Use interpreted for the hero chart.

---

## The page contract

**Read this before adding a screen.** Everything above is why the overview
looks the way it does; this is the part that applies to every page, and it was
written after a second redesign found that having good components had not
produced a coherent product.

### What went wrong the first time

`Hero`, `Stat`, `Section` and `Callout` all existed, were all documented, and
were all reasonable. Seven screens still looked like seven products, because
nothing said what ORDER to put them in. Measured at 1440×900, the biggest
figure on each page:

| page | where its figure was | how big |
|---|---|---|
| Net worth | y=109 | 46px |
| Budget | y=109 | 46px |
| Overview | y=227 — behind an onboarding card | 46px |
| Portfolio | y=232 — behind 70 words of caveat | 46px |
| Cashflow | y=314 — behind a forecast card and a month picker | 46px |
| Subscriptions | y=81 | **26px, and no label** |
| Transactions | — | **none; its name was in the app bar** |
| Goals / Insurance / Property | — | **none; a bare card** |

Every one of those decisions was locally defensible. The incoherence existed
only BETWEEN pages, which is why nothing caught it: no type, no lint rule and
no per-page test can see it. A reader moving from Cashflow to Portfolio had to
re-find the number each time.

After: **46px on every page, at y=109±4**, with the two exceptions noted below.

### The order

Use `Page` (`components/ui/page.tsx`). The slots are named and the sequence is
fixed, so a page cannot put its caveat above its figure — there is no prop that
would let it.

```tsx
<Page
  hero={<Hero label="Net worth" value={money(net, c)} note={…} />}
  notices={<Callout variant="warn">…</Callout>}
  stats={<><Stat … /><Stat … /></>}
>
  <Section title="…">…</Section>
</Page>
```

1. **Hero — the figure the page exists to answer.** First, always. Not a card,
   not a warning, not a filter. This is the Wallet-tier test from §7 above: name
   which tier a thing is before adding it, and only tiers 2–3 are allowed at
   hero scale. A control that says WHICH figure this is — a month picker, a
   scope chip — goes inside the hero as `children`, because it is part of
   reading the number, not a thing that precedes it.

   **A reading answers its own question, so it leads with its own figure.** When
   a reading has a headline of its own — Portfolio → Crypto's coins at live
   prices, Portfolio → Today's securities this session — that figure is the
   hero, and the route's hero is not drawn above it. The route's figure belongs
   to the readings that answer the route's question. Stacking both puts two
   values with one label on one screen, and the reader has to work out which one
   the page is about. It also pushes the reading's real content below the fold.
   The maintainer had to point this out twice in one session, for Crypto and then
   again for Today, because the rule was not written down anywhere: only the
   per-view exceptions in `tests/smoke.spec.ts` recorded it.
2. **Notices — the caveats that qualify that figure.** Directly under it. A
   qualification separated from what it qualifies is not a qualification, and
   one placed *above* just means the reader scrolls past prose to reach the
   number they came for. Where the explanation is longer than the point, give
   `Callout` a `title`: the claim stays visible, the reasoning folds. That is
   NN/g's truncated pyramid, already cited in §1.
3. **Stats — one row, at most four.** Not two here and three after a chart.
   Columns are derived from the count, never passed. Five tiles cannot lay out
   as one row: they draw three-then-two and read as two grids that failed to
   line up. A fifth tile means the page has not decided what matters.
   **The overview's row is the three terms of Left over**, inside the lead
   card under the figure they make (§ The overview's top, after MyCFO). One row,
   at most four tiles, still.
4. **Sections — everything else**, in `Section`. Not a hand-rolled
   `Card`+`CardHeader`+`CardTitle`: there were twenty of those, and they had
   already drifted — the views' descriptions had lost `leading-relaxed`, so the
   same paragraph set at a different line height depending on which file it was
   written in.

### The hero is one card, in a display face, over a quiet note

Applied August 2026. Three changes, and the first is the only structural one.

**One card for the claim and everything that qualifies it.** The figure, its caveats
and its supporting tiles were three siblings with page-sized gaps between them,
which meant the qualification could be scrolled away from the thing it qualifies —
on a phone, Portfolio's *"1 of 24 positions have no market value"* and the figure
it disclaims did not share a screen. The card is the structural version of rule 2
above: there is no scroll position that shows one without the other. Denser inside
than the page is outside, so the parts read as one statement.

The contract is unchanged and one level deeper. "Nothing may render above the
figure" used to mean *the hero is the shell's first child*; it now means *the hero
card is the shell's first child and the hero is its*. Both are asserted, because the
second alone would let a notice slide above the number inside the card — moving it
there turns six tests red.

**A display face for the figure, the sans for the line under it.** The number this app
exists to report should not be set in the same face as the sentence qualifying it. The
note under it is the body face, because it is the app explaining itself in a sentence,
and it carries amounts, which are never mono (ADR-0039). The one exception is a note
that is only provenance, a day or a source's name ("latest day 6 Jun · 5 accounts at 2
institutions"): the caller says `provenance` and it is set in the mono. The first
version of this section had every note in mono, and the screens showed sentences and
amounts set as log output.

**A system stack, not a webfont.** `next/font/google` fetches at build time and
self-hosts, which is fine at runtime and wrong here: a self-hosted app whose build
needs the network is one somebody cannot build on a plane. `ui-serif` resolves to
New York on Apple platforms and a real serif elsewhere, at zero bytes and zero
requests.

**And the colour rule is now enforced rather than written down.**
`react-hazards.test.ts` greps every component and view for a hex or `rgb()` literal.
It was added because writing the rule down and then looking found `hero.tsx` naming
a colour two different ways in one ternary — and a literal is invisible in the light
theme and merely subtle in the dark one, which is separately stepped.

### Silence means "not checked" nowhere

Two additions, August 2026, and both close the same asymmetry: the app warned when
something was wrong and said **nothing** when it was not, so "no warning" and "not
checked" looked identical. A reader cannot tell those apart, which quietly costs
every clean figure some of the trust it earned.

**The coverage stamp** (`ui/stamp.tsx`) sits under the value chart, the monthly
matrix and the overview's copy of the chart, and says what the figure was built from
whether or not anything was missing: *"Built from 1,412 days to 03.06.2026 · 1,096
days had a holding without a price, worst 7 of 19"* — or, when nothing was, *"every
holding priced on every one of them"*. It is small print, not a `Callout`: nothing
here is actionable, it is provenance, and the amber warning naming the accounts that
cannot be rebuilt still appears above it. The stamp adds the constant case and
removes nothing.

Worth knowing for anyone testing it: **on a lived-in database the clean branch may never
render** — every day and every year can carry at least one unpriced holding. So the
browser assertion is a disjunction (one of the two sentences is always said) and the
clean case is proved against literal arrays in `coverage.test.ts`.

**The verdict** is the same idea one level up: a sentence stating what is true,
directly under the figure, so a reader does not have to interpret a number before
knowing whether anything needs attention. It is the top-ranked finding's own
`detail`, with its own `basedOn` beneath it as provenance — `signals.ts` has written
both since the overview was rebuilt, and the page rendered a number and a note. An
empty report produces *"Nothing is on the table"* rather than nothing at all, because
that is a claim the report supports and an absent verdict is a panel that looks
broken.

**The overview no longer draws it** (October 2026): its owner found the sentence and
its line of workings too verbose beside card-shaped figures, and the same finding is
the first card of the attention banner now — § The overview's top, after MyCFO. The
slot stays for a page that wants it.

It earns a slot of its own between the hero and the notices, and the ordering is the
argument: the number is what the page opens with, the sentence says whether it needs
attention, the caveats say what the number does not cover. Putting it in `notices`
would make every reader who folds a caveat fold the claim with it.

### The two exceptions, and why they are allowed

- **A configuration route has no figure and draws no card**, because it reports
  nothing — it changes configuration. It passes `Page` a `title` instead of a
  `hero`, so it still has one `h1` in the same position as every other route's,
  and the hero card is not rendered at all.

  **The card, not merely the figure.** This exception licensed *no figure*, and
  when the claim and its caveats moved into one card it was read as *an empty
  card*: a bordered box most of a phone wide whose entire contents were the word
  already printed in the sidebar and again in the app bar. Below it sat the 236
  words the Settings default panel puts above the fold, so the first thing on the
  route was the only thing on it the reader had already been told twice. The card
  exists so a caveat cannot be scrolled away from the figure it qualifies (see
  above); with no figure there is nothing to bind.

  **Which routes these are is a named list, not a habit.** `TITLE_ROUTES` in
  `src/lib/page-contract.ts` — `/settings` and `/account` today, both of them
  configuration with no figure. A list because nothing in the markup separates a
  route that reports nothing from a route whose figure was forgotten: both are a
  heading and no number. "Settings is the only one" was true when it was written
  and stopped being true the moment Account left the rail, which is the argument
  for a register rather than a sentence.
- **An unbuilt view** (`Stub`) leads with its record count, which is the honest
  figure it can defend today. Not a €0 total.

### No AI affordance

There was a fourth slot, `assist`, between the stats and the sections: the page's
one AI affordance, below the figures and never above them, with a required
`promise` saying what pressing it did before it was pressed. Khipu calls no model
since #180 (ADR-0043), so the slot and the `Assist` component are gone, and
`pageContract` refuses a page that renders an Assist region. A reader who wants a
model's help points their own agent at the API, where its writes are the reader's
own. The two sections below are the history of how the slot was used.

### And the rule said where, never how many

Applied September 2026. The shape held on every screen and the app still grew
**twenty AI-touching surfaces across eight of seventeen routes** — six `Assist`
slots, three surfaces outside the slot, three rendering stored model output on
load. Each one obeyed §1. The count was the defect, and it was already being
paid for: `OVER_BUDGET` records that 23 of `/budget`'s 219 above-fold words are
the `Assist` promise this document makes mandatory, on a route that is over.

**An affordance that WROTE to the reader's data belonged to the page that owned
that data. One that only OBSERVED belonged on `/insights`.** Drafting a rule,
proposing budgets, filling in a notice period, researching a valuation — these
remove work, which is the Copilot Money case §1 admires, and the object being
edited is on the page. Narration has no such claim.

The line is sharper than it looks, and `FinancingNews` is the case that sharpened
it: it reads like an observer and writes `financing_events` rows, so it stays
where the events it stores are read. `docs/adr/0006` carries the argument, the
measurements, and the two guards this turned up — the advice path had no
validation at all, and Settings was previewing a brief that was sent nowhere,
both because the only surface using them had been dead code for months.

The rest of this section is the history of `/insights`, the page that held the
findings until #174 removed it; Insights rebuilt is roadmap §1.6, and any page
that holds them again follows the page contract (hero → notices → stats →
sections). The arguments below are why that page was shaped as it was, kept
because a rebuild will meet the same choices.

**`/insights` was not a feed**, which § *Patterns to refuse* #5 rejects by name.
It was ranked by euro value, every figure on it was computed in TypeScript, each
row carried the provenance it rested on, and it could say *"Nothing is on the
table"* and be one screen long. It carried no count badge in the rail, for the
reason #3 gives.

**A shut row states its claim; only the reasoning folds.** The first cut hid
`detail` entirely to win the word budget, and the rows it left read *"Cash
earning nothing"* — a label, not a finding. That threw away the one thing the
comparable products all get right: every row is a complete claim **with its
number in it**. The split is by sentence instead — `detail` is written as *what
is true* then *why it matters*, the first carries the figure and stays, the
second folds.

**The page is one card, and the lists are not cards.** Four panels of
near-identical weight stacked down the column said "these are peers" about a
figure, a plan and two ranked lists. Rows already sit on `surface-2`, so
wrapping them in a `Card` put a filled block inside a filled block and the two
greys read as one muddy area. `Group` is the primitive the system was missing:
a small-caps label, meta pushed right, rows directly on the page background.
`Section` is for a thing whose body reads as a unit; `Group` is for a list whose
ROWS are the units and whose heading is a label rather than a lid.

**The one control sits beside the figure.** It lived in the plan's header for
two rounds and read, correctly, as applying to the plan — which stopped being
true when the portfolio review folded into the same call. `Hero`'s children slot
is documented for controls that say *which figure this is*; this deviates, and
deliberately. What that rule defends is that nothing PRECEDES the figure and
that the hero card binds a claim to its caveats — a right-aligned action on the
label row does neither. The `Assist` contract's substantive half is kept: the
consequences are stated before it is pressed, and with no key configured the
group says to connect one.

**And this route is over the word budget, with the measurement recorded.** 172
words at 1440×900, allowed 190. It is the first entry in `OVER_BUDGET` that is
over because of the reader's own findings rather than because of copy another
rule requires: about 130 of those words are five ranked claims. The budget was
derived against the opposite case — the old overview carried 240 words *before a
single figure about the reader's own money*. Here the figure is at y=106 and
everything after it was asked for. Hiding the claims again measured 67 words and
produced the labels described above, so the alternative was tried and is worse.

---

## What this app does that the comparables do not have to

### There is no honest net-worth history

Balances are snapshotted only when a source syncs, so the table holds a
handful of dates covering different subsets of accounts. A curve through those
points would be a shape invented by sync timing.

Apple's answer to the same problem, from Fitness: **"It takes 180 days of
activity to start your trends."** They would rather show nothing.

So the hero carries net worth with **no delta**, and the delta that is real —
the portfolio's, over four thousand days of daily prices — sits beside it
**labelled as the portfolio's**. `signals.ts` carries a comment warning that
showing it under a net-worth heading *"would be a real lie: the percentage is
against the portfolio's own base, not the total"*. The layout is where that is
honoured or broken.

### Two right numbers for one word must be reconciled out loud

The hero says what the brokers report holding: €160,000. The chart is rebuilt
from imported trades: €130,000. Both are correct — positions bought before the
earliest imported trade have no history to rebuild from, and broker cash is
not a position.

A 20% discrepancy between two figures labelled with the same word, on one
screen, with no explanation, is what makes a reader stop trusting *every*
figure. The gap is stated with its size and its cause, and the check is live:
it renders whenever the two diverge by more than 2%.

### "Committed" names its scope, and the scopes are added up in one place (#118)

"Already committed" meant subscriptions over twelve months on the Overview; a typical
month beside a twelve-month total that included property instalments on Cashflow; and
subscriptions and insurance a year, with other recurring costs in a section below, on
Subscriptions. Each was right about what it summed and none said what that was.

A label that says "committed" says what is committed, in words from
`COMMITMENT_SCOPES` (`lib/planning/ladder.ts`), so no page describes the same set two
ways. A shut section carries its scope in the title and any shortfall in a badge,
because a shut section shows neither its description nor its body.

The scopes are added up on Cashflow's Committed tab, and the ladder is the same list
partitioned, not a third computation: every `ExpectedCharge` declares its scope, the
Overview and Subscriptions timelines are `monthsOfScope` over the outlook, and
`commitmentLadder` sums in cents so the rows equal the total. Each figure prints once on
that tab: the typical month in the hero, the twelve-month total on the ladder.

### No engagement KPI

Plum's happiest reviewers are explicit about this: *"I like to mute the
notifications so when I remember I have this app, I get a surprise."* *"I don't
look regularly, when I do look I always get a lovely surprise."*

The value of a wealth tracker is the background job. A self-hosted app has
nobody to report daily-actives to, so it should lean all the way into that:
nothing here should be designed to bring someone back.

---

## Patterns worth stealing

From Plum, which has the best-organised home of the seven despite everything
in the next section:

1. **Composition bar plus N tappable rows.** One number, one stacked bar, four
   rows that sum to it, each a chevron into its own tab. "How much" and "where
   is it" in one glance, ~200px, no chart.
2. **Exactly two actions under the hero** — one primary, one secondary. Not a
   toolbar.
3. **Every automation shows its own lifetime contribution** — `Rainy days £356
   all time`. A rule that displays its result does not need a notification to
   justify itself. This is the real answer to "surface automation without
   nagging".
4. **Named concrete primitives over a generic rule builder.** `Round-ups`,
   `Paydays`, `Splitter`. A user can hold those in their head; a
   `WHEN…THEN…` builder they cannot.
5. **Decouple calculation from execution** so a rule can be previewed and
   dry-run before money moves.
6. **Document which features survive stale data.** Plum publishes the list:
   fixed-amount rules keep running when a bank consent lapses, data-dependent
   ones pause. For an app whose sources are CSV exports and expiring consents,
   this is the difference between trustworthy and broken.
7. **Make the model emit an object, not an essay.** Plum Plan's prose is
   scaffolding; the durable artefact is `Summer Escape Plan · £500 of £1,200`
   with a progress bar. Generate structured things with numbers, then render
   them with the normal components.

From the others:

8. **A scope chip under the hero** — Range's `All Accounts ▾`. It states what
   the big number counts, and it is also a filter. Better than a tooltip.
9. **A selectable comparison period next to the delta** — Vyzer's `Since
   previous month ▾`. Removes the "which delta is this?" ambiguity entirely.
10. **Currency exposure as a first-class object** — Exirio. If assets are held
    in more than one currency, FX is a real position.

---

## Patterns to refuse

Plum is a freemium consumer product where **the interest rate itself is the
paywall** — 3.05% on the free tier against 3.65% on the top one. Almost every
questionable decision traces to that, and none of it applies here.

1. **An `Upgrade` pill in the leading slot** — the most valuable position on
   screen, sold to the billing system.
2. **A referral CTA in the nav bar.**
3. **A persistent red badge that means nothing.** Reviewers are specific:
   *"I have to launch and close the app several times for the annoying red
   number to disappear, only for it to come back next time."* The rail has two
   counts that are not this, and the difference is the rule: each is a number of
   things waiting that the reader can clear (Transactions' Review queue, and the
   stale Sources, which is the count of the one figure the Sources page opens on), each is absent at zero rather than shown as `0`, and which
   rows may carry one is the table `RAIL_COUNT_ROWS`. Insights is not in it, and
   `rail-counts.test.ts` fails if it is.
4. **A "suggested actions" carousel** that ranks by the vendor's margin.

**From getquin, read in August 2026.** A better product than Plum and refused on
narrower grounds — three of these are good ideas for a different business.

5. **A Feed.** getquin's third top-level tab is a social feed of other people's
   portfolios. § No engagement KPI above refuses it by name: this app has no reason
   to want a session to last longer, and a feed is the feature you build when it
   does.
6. **A Watchlist.** Instruments you do not own, priced on your dashboard. It is the
   feed's argument in a single-player form — attention spent on money that is not
   yours — and it would put unowned tickers beside owned positions on a screen
   whose whole discipline is that every figure traces to something you hold.
7. **"Request free consultation", beside a gap the app just found.** Their
   Insurances screen computes a real finding — *missing one essential insurance* —
   and monetises it in the same card. The finding is worth stealing (ROADMAP §2.11);
   the button is the gap being sold.
8. **Locked figures as teasers.** Their Cashflow shows Total Expenses and Savings
   Rate as padlocks on the free tier. A figure the app has computed and will not
   show you is worse than one it never mentions, because it names exactly what
   withholding it is charging for.

**And one of theirs is better than ours, which is worth writing down too:**
breadcrumbs. `Net worth › Cash balance › Cashflow` tells a reader where they are
in a hierarchy. We show a rail with the section marked and the section's name in
the bar, which carries the same information for a two-level tree — but if a third
level ever appears, this is the prior art.
5. **🚩 Truncating the user's own data as a paywall.** Plum's free tier shows
   *"your top 2 categories"*. **A wealth app must never hide the user's own
   numbers from them.** This is the clearest line in the file.
6. **A limbo state between buckets.** Plum's Primary Pocket generates a steady
   stream of "my money disappeared" reports. If money can be in flight, render
   the in-flight state as a visible row with an ETA.
7. **180+ screens across 15 features** — their own 2021 figure, and their
   number-one review complaint is navigation.
8. **Changing a metric's definition with no escape hatch.** *"They've removed
   any time-weighted performance measures… everything now displays the same
   return figure."*
9. **A mascot layer over the engine.** Plum is itself retreating from "Brain"
   to the plain word "Automations". Skip the phase.
10. **Weak type on money.** *"the figure totals aren't in bold… makes it look
    too weak."* The figures carry the meaning.

One more, from ProjectionLab: they **killed self-hosting** in March 2025
because *"maintaining both versions has split efforts between two backend
codebases"*, with 99.4% of users already on web. The lesson is not "don't
self-host" — this app is single-tenant by design, which is the case they never
had. The lesson is **never run two backends**.

---

## The overview's top, after MyCFO

The Overview opens on **Left over**: money in, less what was spent, less what was
invested, over the Closed months the page's timeframe names, as a typical month. It is
the money that was given no job (`GLOSSARY.md`). The health score is beside it. This is
what is built; ADR-0039 is the decision, and the history of how the top got here is at
the end, because three of its rules were learned by getting them wrong.

**What the top is, in order.**

1. **A greeting and the timeframe.** "Welcome back, Ana", first name only, never the
   email the profile falls back to and never a time of day. Under it, *Here's where
   your money went over the last 12 months*, which names what the picker moves. The
   picker is on the greeting's line, top-aligned with the name, and nowhere else. It is
   the one route allowed anything above its figure: `GREETING_ROUTES` in
   `lib/page-contract.ts`, checked by the source guard, the render contract and the
   browser loop.
2. **The lead card.** Left over is the card's `Hero`: the page's one `h1` and its first
   `hero-value`. Its note says what it is a share of and of which months: "40% of income,
   not spent or invested · a typical month, Aug 2025–Jul 2026". Beside it, in the same
   card, the financial health score, as an `h2` and its own `score-value`, so the page
   has one headline and the score is a second reading beside it rather than a rival.
   Under both, the stat row is the three terms Left over is made of: **Money in, Spent,
   Invested**. A reader checks the subtraction by reading across. Each term is a way in:
   money in and invested open the All tab already filtered to the window, spent opens
   Budget. Left over has no link, because it is a difference of sets of rows and the tab
   filters one set at a time.
3. **What needs you, the month in flight, what you own**, one row of three. When a
   bank has stopped syncing the month card is absent and the row is two, so no hole sits
   in its middle.
4. **Month by month, where your money comes from, where day-to-day money goes**, and the
   committed year ahead.

**Left over is one function** (`leftOver`, `lib/selectors.ts`), computed in TypeScript
and never by a model. It takes a window's totals and the months they span, and answers
with a typical month's figure and the window's whole. Cashflow's "Where every euro went" card reads the same
function (#117), for its Left over column and the Sankey's Left over group, and `moneyFlow` in `lib/pillars.ts` reaches it for the lines it judges
each part against, so the two surfaces cannot print different figures under one name. An
empty window is withheld with its reason, never printed as zero. A negative is kept,
never clamped: investing larger than what remained was paid from money already held, and
a floor would hide it. A window with no money in has an amount and no share, because a
share of nothing is not zero. It is not the savings rate: investing counts toward saving
and is already subtracted here, so a month can save a fifth of its income and leave
nothing over.

**"Where every euro went" has two readings in one card** (Cashflow, Month tab; #117).
The split bar leads: one bar over Fixed, Invested, Day-to-day and Left over, and four
columns of figures under it, so the amounts are read without tracing a ribbon. The
Sankey is the second reading, behind the card's own switch (a switch that redraws the
same data stays in its card). It is two levels by default, income to groups; the reader
opens one group at a time, and the group shows its six largest categories and Other,
whose amount is the sum of what it absorbed. The cap is a parameter of the pure model
(`buildSankey`'s `expanded` and `cap`, `components/charts/sankey-model.ts`), so the
drawing renders what the model returns and the screen-reader list names the same
nodes. A month that spent more than it earned keeps its negative Left over in the
column and draws no segment for it.

**One timeframe, and every card that looks back reads it.** The page has one picker
(`ui/range-picker.tsx`): presets in groups beside a grid of months, a custom range applied
with a button. It moves the lead figure and its terms, where the money comes from, the
month by month chart and where day-to-day money went. It does not move what looks at now
or ahead: the score, what needs you, the month in flight, what you own, and the committed
year. A number that changed with a dropdown would be several scores wearing one name.
The income card used to carry its own switch (year to date, last month, a monthly
average) and an equation row restating the card in a third shape, so a reader could not
say which period a figure covered; both are removed, not hidden, and the card shows a
typical month of the page's window. The window is in the URL (`?period=` or
`?from=&to=`), and no look-back card writes a parameter of its own.

**Months, not days, and a grid of months, not a calendar.** Every figure here is built
from Closed months, so the presets are calendar months, quarters and years and the
custom range is a range of months. `date-input.tsx` records why this app does not
hand-build a day calendar: the keyboard model, the week start, the screen-reader
semantics. **A window reaching past the Closed months says so**: "This year" in
October reads Jan–Aug with "Sep 2026 has not closed yet" beside it, and a window with
nothing closed in it is the lead figure withheld, with the reason.

**A window is queried when it is picked.** The page reads the window it opens on, and a
pick asks `/internal/overview/flow` for exactly that one, never the overview, whose
analyses are the slow part of it. That answer carries the income card's streams too, so
one pick moves every card in one round trip. The old figures stay, dimmed and
`aria-busy`, until the new ones land, and the URL is written with `replaceState`.
Playwright's "a timeframe asks for its window alone, never the page" guards this.

**What needs you is a ranked list, and a gap in the data comes first.** A bank that has
stopped syncing is a row ahead of every finding, "a gap in the data since", because
every figure under it is short until it is fixed and advice drawn from short figures
may be wrong. Then the money findings, largest a year first, then what is severe: the
order `rankSignals` ranks them. Four at most. A finding's full sentence and workings
stayed on `/insights` until #174 removed it; they are read now through `GET /signals`
and `get_signals` over MCP.

**What you own is a composition bar.** Net worth is the card's figure and one bar under
it shows each kind of asset as a length, which a reader compares accurately where an
angle is not, with a legend carrying every amount. A debt is drawn as a claim on the
bar. The card does not follow the timeframe.

**Taken from MyCFO, and refused.** MyCFO's dashboard (a product on a waitlist; its own
home is net worth, runway and savings rate, and alerts that arrive unasked) was the
reference for the top in October 2026. Its cash-flow snapshot, subtracting its way to
"cash left to allocate", is what the lead card now is; its attention banner is the
ranked list; its timeframe is the picker. Refused, each for a rule this file already
keeps:

| MyCFO has | Why not here |
|---|---|
| Five tiles | One row, at most four (§ The order) |
| Net worth "+$8,430 vs last year" | There is no honest net-worth history (§ above); the portfolio's own year stays labelled as the portfolio's |
| "Taxes set aside" | No defensible figure: Khipu holds no tax rules (#177), and silence is the answer |
| Income by source, income outlook | Income by source is a section here; an income forecast needs recurring income detected, which the app does not do yet |

**Three things the owner decided, and they hold.** The greeting stays (it was refused,
then asked for back: "the filter being on top makes it easier to resonate and
identify"). The verdict sentence and the sync notice are not in the lead card ("way too
verbose": the cards are nicer). And the note naming accounts whose records start after
the window was removed ("not helpful... sometimes less is more"); the fix that matters
is importing the older history. A window from before an account's records began reads
as a trickle of income and an overspend, which is correct for what was recorded and
false about the household.

**One reading to know about.** The tiles' "a month" is the average over the chosen
window, the score's twelve Closed months by default, because that is what its flow
checks read and a saved bonus is real saving. The month-so-far card's "a typical month"
is the three-month median the gauges use (`lib/baseline.ts`). They are labelled
differently on purpose; they are not meant to agree.

**Words above the fold.** The word budget binds here as on every route (160 above the
fold, `WORD_BUDGET` in `tests/smoke.spec.ts`), and the phone line is 4.0 screens. The
lead card replaced a score-led card of four tiles by a Left over hero, a score aside
and three tiles, and moved net worth out of the score into the card that shows what is
owned. The measurement belongs to the integration branch's browser run, on a copy of a
real database, and is recorded beside the ceiling in `tests/smoke.spec.ts`.

---

## Typography and colour

> **Register (ADR-0039) is built:** the palette, the three faces, sentence-case labels and
> the ink band. This section describes what is in the code; the decision and the options
> it weighed are in the ADR.

### The faces, by what the content is

| Face | Used for | Where it is set |
|---|---|---|
| **Schibsted Grotesk** (`font-display`) | **Figures**: the hero, stat tiles, table amounts, chart values | 400 and 600; `tnum` in a column or a row of tiles, never on the lone hero figure (§ Figures) |
| **Instrument Sans** (`font-sans`, the page default) | prose, labels, headings, controls | 400, 500, 600 |
| **DM Mono** (`font-mono`) | **dates and provenance**: as-of lines, identifiers, patterns, key fingerprints. A hero note only when the caller says `provenance` and the note is nothing but a day or a source's name | 400 |

The line is about content, not size, and one rule is absolute: **no amount is set in
the mono.** Mono says "this was measured, not written"; money is not a log line. Digits
line up through tabular numerals on the display face instead. The EvilCharts tooltip
and Sankey labels printed amounts in mono upstream, and are edited to the display face
(listed in `src/components/evilcharts/README.md`).

The files are vendored in `src/app/fonts/` with their SIL OFL licences, and
`src/app/fonts.ts` loads them with `next/font/local`, so the build and the browser make
no font request. Only the weights the source uses are shipped. `font-bold` is used three
times and resolves to the 600 face; it was not worth a file. `globals.css` § The faces
carries the full argument, including why this replaced the old system serif.

### Figures

- **Hero number:** ~46px semibold in the display face, **proportional**, neutral ink.
  It was tabular for a while (#101, "one rule: every figure is tabular"), and Schibsted
  Grotesk's tabular set gives the comma and the point a digit's advance: at 46px every
  thousands separator printed as a hole, "€3 , 608", on every page. A lone figure has no
  column to align to, which is what tabular figures are for. So the rule is by where the
  figure sits, not "every figure": **in a column or a row of tiles, tabular** (`.tnum`);
  **alone at display size, proportional**. Stat tiles (22px, read as a row) stay tabular
  and do not show the gap. The same holds for every lone figure at 24px and up (net
  worth and income on Overview, a tax figure, a Grant's pair), and
  `design-system.test.ts` refuses a class string that sets one large and tabular.
- **Its label:** sentence case above the number, in the label face, so the number
  terminates the reading. See *Labels* below.
- **Everything in a column:** tabular figures (`.tnum`). Also anything that ticks in
  place, and chart axis labels.
- **Never Ultralight or Thin.** *"avoid Ultralight, Thin, and Light, which can be
  difficult to see."* A hero in Ultralight reads as elegant in a mockup and fails in
  sunlight. The lightest weight loaded is 400.

### Labels are sentence case, untracked, in every shared primitive

A label is the label face (`font-sans`) at medium weight, a step smaller than the text
it labels, set as written: `Net worth`, not `NET WORTH`, and no letter-spacing. Tracked
capitals above every figure were the most common tell of a machine-made screen, and in
the Insights severities they were the loudest text in the list.

| Where | Size | Set in |
|---|---|---|
| Hero label (the page's `h1`) | 13px | `ui/hero.tsx` |
| Stat label | 12px | `ui/stat.tsx` |
| Group heading | 12.5px | `ui/group.tsx` |
| Table head | 11.5px | `ui/data-table.tsx` |
| Insights severity and horizon | 11.5px, first letter capitalised | `SignalRow`, `Advice` |
| Sidebar group heading | 12px | `chrome/sidebar.tsx` |

- **The rule is on the primitive, not the call site.** A new label asks `Stat`, `Hero`,
  `Group` or `DataTable` for the look. A hand-rolled `<tr>` head or `<h3>` label copies
  the classes in the table above, and never `uppercase` or `tracking-*`.
- **A value that is data stays as it is.** A severity arrives lowercase (`critical`) and
  is shown with its first letter capitalised by `first-letter:uppercase`; an ISIN or a
  currency code is capitals because it is written that way, not because a label is.
- `src/views/__tests__/band.test.tsx` asserts that a page built from the shared
  primitives renders no `uppercase` or `tracking-wide`.

### The ink band

Every route with a figure opens on the band: the `Page` template's hero card
(`data-slot="hero-card"`, now also `data-band="ink"`), with the figure in paper white and
the stat row, verdict, notices and figure inside it. It is not a per-view component:
`Page` draws it, so no route can open a different way, and the slot order and every
page-contract guard are unchanged.

- **Light:** ink (`--band`, `#0c1c16`) with the tiles one step up (`--band-tile`). The one
  dark mass on a paper page.
- **Dark: raised, never inverted.** `--band` is `--surface-2`, two steps above the ground
  (ground, card, then the band), and the tiles one step above that. A paper-white slab
  on a night page would be the loudest thing on the screen.
- **The mechanism is the `dark` class on the band.** It puts the night tokens on the
  element in both themes, so `Hero`, `Stat`, `Callout`, `Money`, the tone classes and the
  chart slots inside follow with no knowledge of the band, and Tailwind's `dark:` variants
  flip with them. `globals.css` § The ink band points `--surface-2`, `--secondary`,
  `--border` and `--input` at the band's own steps, so tiles and dividers stay visible
  against a fill that is not the card. The `--band*` tokens are on `:root` and `html.dark`,
  not `.dark`, so the light band is not re-resolved to the night fill.
- **A title route draws no band.** `TITLE_ROUTES` (`/settings`, `/account` and the rest)
  lead with `PageTitle` and nothing around it.
- **The band does not change the `h1`.** The hero label is still the page's one `h1`, and
  the hero is still the card's first child.
- **The figure stays 46px at 600.** The approved mock sets it larger and bolder; the page
  contract measures it at 46px on every route, and Schibsted ships 400 and 600 only, so a
  heavier cut would be a new file for a number the contract already fixes.
- **Contrast inside the band, measured:** text 15.7:1 on ink and 13.1:1 on the dark band;
  muted text 7.2:1 on ink, 5.8:1 on a light-mode tile and 5.6:1 on a dark-mode tile.
  `--pos` and `--neg` take their night steps there: 5.8:1 and 5.4:1 on ink, 4.6:1 and
  4.3:1 on a dark-mode tile. The `neg` figure is just under 4.5:1 on that tile at small
  sizes (a stat's delta line); its amounts are 22px or more, where 3:1 is the bar. The
  tile is deliberately only a step above the band for this reason.

### The palette

Paper, ink and one green, from the approved mock; the tokens keep their names, so no
component changed. Values are in `src/app/globals.css`, each with its OKLCH source.

| Token | Light | Night |
|---|---|---|
| `--background` | paper `#faf7ef` | `#091611` |
| `--card` / `--popover` | `#fffdf9` | `#111f1a` |
| `--surface-2` / `--secondary` / `--muted` | `#f2f1e5` | `#1d2b26` / `#111f1a` / `#111f1a` |
| `--foreground` / `--primary` | ink `#0c1c16` | `#f4f2ea` |
| `--muted-foreground` | `#54655d` | `#99a9a1` |
| `--border` / `--input` | `#d8d9cb` | `#2b3934` |
| `--brand` / `--ring` | `#00583a` | `#69d6aa` |

The night palette is not drawn in the mock. It is Register's own hue (170, a green-black)
stepped for a dark surface: ink becomes the ground, paper becomes the text, and surfaces
rise by lightness with the chroma held, so the theme reads as one material and not as grey.

- **The chart slots, `--pos`, `--neg` and `--destructive` are not Register's.** A gain
  and a loss keep their own colours; the mock's own note says green stays brand only.
- **The brand is a green, and `--pos` is a green,** so they are separated by depth, not
  hue, and the brand is never set on a figure. The mock's value sat at ΔE 13.4 from
  `--pos`, under the 15 floor, so the light brand is stepped to `oklch(40% .10 165)`
  (ΔE 15.7); the night brand is ΔE 17.8 from its nearest slot.
- **Validated with the palette script, both modes,** against the card surface (what a
  chart is drawn on). The eight slots pass lightness, chroma, CVD and the normal-vision
  floor. The light-mode contrast WARN on three slots (`#e87ba4`, `#eda100`, `#1baf7a`)
  predates Register and is why those charts carry visible labels or a table view. The
  brand is an identity colour, not a series, so the script's lightness band and chroma
  floor do not apply to it; its separation is the ΔE above.
- **Text contrast, measured:** ink on paper 16.4:1, muted text on paper 5.8:1 and on the
  card 6.1:1; night 16.5:1 and 7.5:1 on the ground, 6.0:1 on `--surface-2`.
- **Colour is for direction and status, never for magnitude.** The Apple Card balance is
  neutral ink; the delta chips in Stocks are coloured. `tone.ts` is the only place that
  maps a semantic tone to a colour.
- **Contrast:** 4.5:1 to 17pt, 3:1 above 18pt or bold. For custom colours in dark mode
  Apple asks for **7:1** on small text.
- **Locale trap:** green-up/red-down inverts in China. Not a problem today, worth knowing
  before adding a locale.

---

## Sources

**Apple** — [HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) ·
[Layout](https://developer.apple.com/design/human-interface-guidelines/layout) ·
[Charting data](https://developer.apple.com/design/human-interface-guidelines/charting-data) ·
[Charts](https://developer.apple.com/design/human-interface-guidelines/charts) ·
[Color](https://developer.apple.com/design/human-interface-guidelines/color) ·
[Wallet](https://developer.apple.com/design/human-interface-guidelines/wallet) ·
[Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) ·
[Disclosure controls](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls) ·
[Boxes](https://developer.apple.com/design/human-interface-guidelines/boxes) ·
[Writing](https://developer.apple.com/design/human-interface-guidelines/writing) ·
WWDC22 [110342](https://developer.apple.com/videos/play/wwdc2022/110342/),
[110340](https://developer.apple.com/videos/play/wwdc2022/110340/),
[10001](https://developer.apple.com/videos/play/wwdc2022/10001/) ·
Apple Card, Health, Fitness, Stocks and Screen Time user guides

**Nielsen Norman Group** —
[Scrolling and attention](https://www.nngroup.com/articles/scrolling-and-attention/) ·
[Progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/) ·
[Less chat, more answer](https://www.nngroup.com/articles/less-chat-more-answer/) ·
[AI chatbot guidelines](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/) ·
[Dashboards and preattentive attributes](https://www.nngroup.com/articles/dashboards-preattentive/)

**Products** —
[Finanzfluss Copilot](https://www.finanzfluss.de/copilot/hilfe/dashboard-app/) ·
[Parqet on AI](https://parqet.com/de/blog/ki-aktienanalyse) ·
[getquin AI](https://www.getquin.com/getquin-ai) ·
[Copilot Money](https://www.copilot.money/) ·
[YNAB remodel](https://www.ynab.com/blog/the-great-ynab-remodel) ·
[Stripe Dashboard](https://docs.stripe.com/dashboard/basics) ·
[Linear's 2026 refresh](https://linear.app/now/behind-the-latest-design-refresh) ·
[Plum: Building a new Home](https://medium.com/plum-fintech/building-a-new-home-for-plum-841638fdf948) ·
[Plum Spend Insights](https://help.withplum.com/en/articles/11984738-spend-insights-feature) ·
[ProjectionLab on self-hosting](https://projectionlab.com/blog/update-on-self-hosting) ·
[Shopify Polaris: empty states](https://polaris-react.shopify.com/components/layout-and-structure/empty-state)

**Treat with caution** —
[MyAssets: Best Wealth Tracking Apps](https://myassets.com/blog/finance/wealth-tracking-app/).
Vendor content marketing; ranks its own product third in its own listicle. Its
one sourced design claim (an 80s→60s analysis-time improvement) is from an
obscure journal with an unstated sample size and is not about wealth apps. Its
chart advice is contradicted by every shipped product examined.
