# Roadmap

What is left to make Khipu a product rather than a working prototype.

Ordered by what unblocks what. Each item names **the hard part**, because most
of these are easy to build badly and the difficulty is rarely where it looks.

---

## 0. Where it stands

**Audited against the code in October 2026** (main at v0.7.0 plus the N26
adapter). Each heading below says DONE, PARTLY DONE or nothing, and a DONE names
the issues or files that closed it — so the next audit checks a pointer rather
than re-deriving the answer. The roadmap had drifted badly: Goals, Retirement,
Budgets, Subcategories, Equity, the job runner and the MCP server had all
shipped while their sections still read as unbuilt.

**Solid.** Import (bunq, Trading 212 and Kraken over their APIs; Trade Republic,
ING, Amex, Nubank, Wise, N26, bunq crypto and a pension template from files)
with drag-and-drop upload and a dry-run preview, the transaction grain and
idempotent import, categories with Subcategories and AI-proposed rules, budgets,
market data with real prices and FX, portfolio analysis, true time-weighted and
money-weighted returns, dividend tracking and forecasting, property, employer
equity, goals and retirement, the jurisdiction/profile model, the overview and
`/insights` with pre-computed advice, the public API and the MCP server on one
service layer, Postgres in production, multi-tenancy and Khipu's own sign-in
pages.

**Since the core split** ([#182](https://github.com/italolelis/khipu/pull/182),
December 2026), the model calls, Tax and its jurisdiction packs, Goals with
Retirement, the Insurance placeholder and `/insights` have left core (ADR-0043,
ADR-0044). The audit above predates that where it names them.

**Prototype-grade.** Everything below not marked DONE.

**Known gaps carried from earlier work**

- Trade Republic positions still show hand-entered February values because the
  CSV export starts 2026-01-02 and misses years of a savings plan. Fixed by
  re-exporting from account opening. The upload path this was waiting on now
  exists (§ 3.1), so this is a re-export away rather than blocked.
- The Portfolio priced-coverage caveat is no longer duplicated against the
  performance section: it is one folding `Callout`, gated on
  `pricedCoverage < 99.5`, that states why performance is *withheld* rather
  than restating it. It stays at page level deliberately — pushed into a
  per-view arrangement it would either repeat on every view or vanish from
  most, and the second is how a reader trusts a number the app disclaimed.
- The Insurance stub and Goals left core with ADR-0044 (§ 2.11, § 2.3).
  Property renders `propertyPresentation` with an `[id]` detail route behind it.
- The Trading 212 key lacks the `account` scope, so cash balance is missing.

---

## 1. Product feel

The difference between "it works" and "I trust this with my money" is almost
entirely here.

### 1.1 Home overview — DONE
One landing surface answering *how am I doing?* before any tab is clicked. Net
worth and its direction, this month's cashflow, portfolio return, and the
ranked actions across every domain.

**The hard part:** deciding what NOT to show. An overview that repeats every
tab is a table of contents, not an overview. It should carry at most six
figures and the things that changed.

### 1.2 Next best actions, everywhere — DONE
**Built:** `lib/signals.ts` produces findings across cash, portfolio, income,
commitments, data and, since khipu-private#360, property and employer equity. The
ones worth money are ranked by `annualValue`; the rest by severity, kept apart.
The overview's Attention cards carry money first, then the critical and high
ones, four at most, and the whole ranked report is read through `GET /signals`
and `get_signals` over MCP. Tax, off-track Goals (khipu-private#64) and Retirement
findings left with those features (ADR-0044), and `/insights`, the page that
listed every finding (ADR-0006), was removed in #174; Insights rebuilt is §1.6.

The areas khipu-private#360 added are each one pure module, read from the page's own read
model so a finding never disagrees with its page, and all of them are worth
attention (a severity, never an `annualValue`, so `totalOnTheTable` is
untouched):

- **Property** (khipu-private#362, `lib/property/signal.ts`): an overdue Committed cost or
  Instalment (`critical`, one per property), a fixed rate ending within twelve
  months with the balance to refinance in the Loan's own currency, and a large
  Instalment due within ninety days.
- **Retirement** (khipu-private#363): a Shortfall finding. REMOVED with Retirement by
  ADR-0044.
- **Equity** (khipu-private#364, `lib/equity-signal.ts`): a vesting cliff within ninety days,
  and a Scenario resting on a Share price older than the reader's
  `equityPriceAgeDays` (a year by default), the limit the Grant page uses.

The area itself (khipu-private#361) is the `Domain` value, the icon per area and an
extensible-enum value on `GET /signals`. The close-out (khipu-private#365) proves it on one
store: the findings reached the Attention cards and `/insights` (since removed)
and came back from the API, with the ranking asserted.

**Out of scope, by the spec (khipu-private#360):** an annual value for any of these findings;
property returns, IRR and the tax shield (§ 2.5's unbuilt half); thresholds as
reader preferences; equity financing-round news as a finding, which has no
persisted event to rank; insurance (§ 2.11) and household (#3) findings; and a
model producing any of them. Nor was `/insights` grouped by area — an area shows
as its icon's accessible name, and as `data-domain` on an Attention card.

The original brief: recommendations should span cash, portfolio, property, tax,
goals and retirement, be ranked across all of them, and surface on the home
page.

**The hard part:** ranking across domains. "Move €50k of idle cash" and
"rebalance a 3-point drift" are not comparable until both carry an estimated
annual value. Every action needs a quantified impact or it cannot be ranked —
and unrankable advice is what makes finance apps feel like nagging.

### 1.3 Tables that behave — PARTLY DONE
Pagination, sorting and sticky headers ship in `components/ui/data-table.tsx`,
and pagination is done by the database for the tables that grow with imports.
`ui/filter-bar.tsx` writes filters to the URL and is used by Transactions and
Realised. **Left:** keyboard navigation, bulk row selection, and filters on the
other tables (positions, dividends, securities).

**The hard part:** pagination must not break the aggregates. Totals belong to
the *filtered set*, not the visible page — a footer showing the sum of page 3
is worse than showing nothing.

### 1.4 Settings, reorganised — DONE
Five readings in `SUB_NAVS`, ordered by how often each is used: Connections,
Categories & rules, Providers, Financial profile, Preferences. (Categories & rules
has since moved to a Transactions tab, ADR-0038, leaving four; Financial profile is now
Your situation.) Settings holds
configuration only (ADR-0001, khipu-private#103). Accounts became a route of its own (khipu-private#112),
and each reading loads only its own panel. The 7,987px figure below was measured
before the split. **Still open:** #26, where Providers goes over the word
budget once there are enough instruments.

The original brief: a sectioned page or sub-navigation — Profile, Sources,
Market data, AI, Categories & rules, Data & backup.

**The hard part:** ordering by frequency, not by architecture. Sources and
rules are touched often; the profile is set once. The current order is
backwards because it follows how the code grew.

### 1.5 Consistent empty, loading and error states — PARTLY DONE

**Error and not-found: done.** There were no boundaries at all — any throw fell
through to Next's own unstyled screen, outside the app shell with no way back.
Four now exist, and the split between them is the point: `(dashboard)/error.tsx`
catches a page and keeps the nav, `app/error.tsx` catches the dashboard *layout*
(which is where `currentScope()` runs, so a boundary inside it cannot see the
failure), `global-error.tsx` is the last resort and shares no imports with
anything, and `not-found.tsx` at both levels replaces the built-in 404 —
`notFound()` was already being called from `property/[id]` and `equity/[id]`
with nothing of ours to render. None of them promises to explain itself:
production replaces a server throw's message before it reaches the browser, so
they show the digest that matches the server log instead.

**Empty: done for the four routes that had none.** `/`, `/cashflow`,
`/networth` and `/portfolio` each early-returned a bare `Empty` before reaching
`Page`, so on an empty database they rendered no hero and no `h1` at all while
the other eight put theirs at y=102 — the exact incoherence the page contract
exists to stop, surviving in the one state nothing checked. `views/NoData.tsx`
gives them the same shape, with the record count as the figure for the reason
`Stub` already argues. Two of them were also telling a new reader to "add a
`periods` array".

**This was failing CI, not just looking wrong.** The browser suite builds an
empty database on purpose and the page-contract loop asserts one `h1`
unconditionally, so those four routes were four of the six red tests. The other
two were cashflow tests that assume a month exists; they now skip on the
`no-data` marker rather than failing, which is the convention the rest of the
suite already follows.

**Left:** loading states below the route level. `(dashboard)/loading.tsx` covers
a navigation and is deliberately generic, but nothing covers a slow section
inside a rendered page — Portfolio's `analysePerformance` is the most expensive
computation in the app at 331ms and has no Suspense boundary of its own.

### 1.6 Insights, rebuilt

The `/insights` page is removed in the core split (spec #170, ADR-0043), because
its design was poor and its findings could be better, and keeping a weak page in
the meantime is worse than having none. This entry is the reset, not an
abandonment: the design and the quality of the findings will both be redone.

**It starts from `lib/signals.ts`**, which stays. The findings engine is
deterministic and tested, ranks by `annualValue` and then by severity (§ 1.2),
and is still served by the `signals` Operation and the MCP tool `get_signals`, so
a reader's agent can read the findings while no page shows them. The Tax and
Goals producers leave with their features; the others stay as they are.

What a rebuild has to settle, and none of it is settled yet:

- **Which findings are worth a reader's attention at all.** Measure each producer
  against real data before designing a surface for it: how often it fires, how
  often it is acted on, and how often it is wrong.
- **Where findings live.** A page of their own, or each finding on the page whose
  figure it is about, with the Overview's Attention cards as the summary.
- **No model in it.** ADR-0043 holds: a finding is computed, and narration over it
  is the reader's own agent's job, through MCP.

**The hard part:** findings a reader trusts. Twelve amber badges is not advice
(AGENTS.md § Goals), and a finding that is wrong once teaches the reader to ignore
the rest. The rebuild is judged on how few findings it shows and how often they
are right, not on how many areas it covers.

---

## 2. Money features

### 2.0 Subscriptions and recurring commitments — DONE

Detection from the reader's own history, plus the contract terms no import can
discover. `lib/subscriptions/` holds it: `cadence` (is this a rhythm or a
habit), `detect` (merchant × price series), `deadlines`, `insights`, `letter`.

**What made it hard was the false positives.** Against years of real history
the first version confidently reported a car park, three coffee shops and a
dozen restaurant meals as subscriptions, because amount stability plus a median
gap is not evidence. Three rules removed all of them: the gap must land on a
calendar cycle, MOST gaps must land there rather than the median, and short
cycles need more charges. And two charges is never enough — one interval agrees
with itself, so its regularity score is 1.0 and means nothing.

**The findings that justify the feature**, all found in testing: an annual policy
whose premium rose 10% while its renewal date drifted by almost a year; three other
silent price rises; and a service billed in a foreign currency whose euro cost
varies by a factor of two, which is FX and must never be reported as a price
change.

**The deadline is the product.** Not "renews on the 14th" but the last day
notice can be given — and the first renewal that can STILL be stopped, because
with a notice period longer than the billing cycle the next one already cannot
be.

**Terms are researched, not typed.** The first form had eighteen fields, which
is a form nobody completes — so the deadline feature would have shipped empty.
An agent reads the published terms and proposes them; `termsSource` records that
it was researched and every deadline built on it says so until a human confirms.
The check that matters is in `validateTerms`: a cancellation link is only
offered if it is on the provider's own domain, because a model-chosen URL
rendered as "their cancellation page" beside a real logo is a phishing page the
app built itself.

**Still open.** No plan catalogue and deliberately none — a stale price list
would claim savings that no longer exist, so monthly-versus-yearly arithmetic
runs on a figure the reader supplies. Half-yearly detection still admits the
occasional coincidence at trivial amounts; dismissing is one click.

### 2.1 Custom categories — DONE, except colour
Shipped through `services/categories.ts`: create, rename, re-bucket, reorder,
reparent into Subcategories (khipu-private#69–khipu-private#79), and merge or delete. Merge and delete
show a preview of what they will change and then re-run the rules over history.
**Left:** colour. The `categories` table has no column for it.

The original brief: create, rename, merge, delete, re-bucket, reorder, colour. Merging must
re-point transactions and rules rather than orphan them.

**The hard part:** merge and delete on a live ruleset. Deleting a category that
rules point at silently uncategorises history. Needs a "what will this affect"
preview and a way back.

### 2.2 Budgeting — DONE, except rollover
`/budget` and `services/budgets.ts`: `suggestBudgets` proposes a trimmed mean of
actual spend, `acceptBudgets` confirms it, a parent's budget covers its children
(khipu-private#77), and the variance is served over the API. **Left:** rollover. Nothing
carries an underspend forward, per category or otherwise.

The original brief: per-category monthly budgets, actual against budget, and a
rolling view of which categories are drifting.

**The hard part:** budgets are only useful if setting them is nearly free.
Proposing them from a trimmed mean of the last several months — excluding
one-offs the app already identifies — turns a chore into a confirmation.
Rollover behaviour (does an underspend carry?) must be a per-category choice,
because groceries and holidays behave differently.

### 2.3 Goals — REMOVED by ADR-0044
**Removed from core in #173 ([#182](https://github.com/italolelis/khipu/pull/182)).**
What follows is what was built, kept as history: khipu-private#55–khipu-private#61 and khipu-private#64. Pace, the monthly funding still required, and whether the set
fits within one surplus — emergency fund first, and what breaks first if it does
not (`lib/goals/plan.ts`).

The original brief: create a goal with a target, a date and a funding source. Show pace, required
monthly contribution, and whether it is still reachable.

**The hard part:** competing goals. Three goals each "on track" in isolation
can be jointly impossible against one surplus. The view has to allocate the
real surplus across goals and show what breaks.

### 2.4 Goal recommendation from the profile — REMOVED by ADR-0044
**Removed with Goals, and its model proposal by ADR-0043, which supersedes
ADR-0013.** What follows is history: khipu-private#286–khipu-private#301 and ADR-0013. The candidate ladder (emergency fund, high-interest
debt, idle cash, sinking funds, the retirement gap) is computed in TypeScript.
A model proposes from it, a validator holds it to the ladder, and each
suggestion is accepted one click at a time.

Propose goals and their sizing from risk tolerance, horizon, dependants and
surplus — an emergency fund before anything else, then tax-advantaged space,
then the rest.

**The hard part:** capacity is not the same as tolerance. Someone with an
aggressive appetite and no emergency fund should be told to build the buffer
first, and told *why*, without it reading as a lecture.

### 2.5 Property — PARTLY DONE
**Built** (#1–khipu-private#13, khipu-private#254, khipu-private#255): the purchase and its costs, loans with the
amortisation view, instalment plans, valuations by hand and AI-researched,
detection of costs and instalment series, and transactions claimed by a
property. **Left:** the analytical half — per-property operating cashflow and
rent, IRR to an exit year, and the tax shield and its cliff. Nothing in
`lib/property/` computes a return yet.

The original brief: per-property cashflow, loan amortisation, equity build, and IRR to a chosen
exit year, with the tax shield modelled separately from the operating result.

**The hard part:** the depreciation cliff has to be visible before it arrives.
A property that is cashflow-positive only because of a time-limited allowance
is a different asset once the allowance ends, and that date should be on the
chart rather than discovered later.

### 2.6 Property investment screening
Evaluate a candidate purchase against the existing portfolio and the profile:
yield, leverage capacity, concentration against current holdings, sensitivity
to rate and vacancy.

**The hard part:** an honest downside case. Any model will show a good IRR with
optimistic rent growth. The output has to lead with what has to go right.

### 2.7 Retirement — REMOVED by ADR-0044
**Removed with Goals, which held it.** Pensions stay, on Net worth, and
the retirement preferences stay stored for a later feature, read by nothing
today. What follows is history: khipu-private#60, khipu-private#62, khipu-private#63, khipu-private#65, khipu-private#66 and khipu-private#284. A Retirement reading under Goals, with
Reported and Funded pensions, state provision as future income (never a
balance), the projected pot with its assumptions beside it, and the shortfall in
today's money.

Projected pot against target income and the shortfall in today's money,
keeping state and private provision separate.

**The hard part:** stating the assumptions on the chart. A projection whose
real-return assumption is buried in a settings page is a fiction with a
confidence interval of nothing.

### 2.8 Target allocation and rebalancing
Set target weights, show drift against the user's tolerance, and compute the
trades that restore the target. `driftTolerance` already exists in preferences
and nothing consumes it.

**The hard part:** rebalance with new money first. Selling to rebalance
realises gains and a tax charge; directing the next contribution usually
achieves the same thing for free, and the recommendation should say so.

**THE BLOCKER IS CLASSIFICATION, NOT REBALANCING, and it is measured rather than
assumed.** 69.1% of this portfolio by value has an asset class this app INFERRED
from the instrument's name; only 30.9% was recorded by a source. Drift against a
target is therefore drift against a guess — and the guess is demonstrably wrong
in known cases: `ac8312e` found two genuine bond funds that the broker records as
`equity-etf`, and they sit in the Bonds slice only because their names say
"Bond". A statement like "your bonds are 7 pp below target" is precise about a
denominator the app invented.

So this stays deferred until an asset class can be SOURCED rather than read off a
name — which khipu-private#19 already called "a provider question, not a rendering one". A
plan-alignment score built on top of it would inherit the same defect and hide it
behind one number, which is worse. Considered and dropped deliberately in August
2026 after a competitor made it look attractive; the classification measurement
above is the reason, and it is the thing to re-check before reopening.

**Re-checked and unchanged, later in August 2026**, against a competitor shipping
Allocation targets, a Goal tracker and What-If Scenarios. Seeing the screen is not
the condition this entry names — a SOURCED asset class is — and the same 69.1%
kills the Scenarios screen too: "market crash by asset class" and "change strategy"
both take the guessed denominator and multiply it. The unblocker is its own piece
of work and the honest one: source `assetClass` from a provider rather than a name
match, measure the coverage again, and let this entry reopen itself when the
number justifies it. Nothing was built.

### 2.9 Per-position contribution to return
Which holdings actually drove the return, rather than which ones went up.

### 2.10 Household — link other Khipu users to a family
Invite another person who has their own account, and share a defined slice:
their net worth as a single figure, their cashflow into a joint bucket, or a
named set of shared accounts. Enough to answer "how are WE doing", and enough
to prepare a joint tax return, without either person handing over their whole
financial life.

The joint case is already live in the data. The Amex export carries two
cardholders on one account and is currently imported as one, with the
cardholder appended to each description so a rule can split by person — a
workaround this feature would replace properly. The tax profile already says
`jointAssessment: true` and tax class III, which is precisely the German
Zusammenveranlagung this would serve.

**The hard part:** it inverts the invariant the whole database is built on.
`docs/concepts/multi-tenancy.md` says no read may cross a user boundary and there is a test
that enforces it. Sharing is a deliberate hole in that, so its shape matters
more than its features:

- A **grant**, never a flag. `is_family = true` on a user is the version that
  quietly widens every query in the app; an explicit row saying "A grants B the
  net-worth summary" widens exactly one. The isolation test must keep passing
  for everything not granted, which means the grant has to be a parameter of
  the read, not an exception inside it.
- **Summaries by default, rows never.** Seeing a partner's net worth is a
  different act from reading their transactions, and conflating them is how a
  finance app becomes a surveillance tool during a divorce.
- **Revocation has to be total and immediate**, including anything already
  computed and cached, and it must not need the other person's cooperation.
- **A joint bucket must not double count.** Two people importing the same
  shared account is the ordinary case, not the edge case, and the existing
  transfer matcher only reconciles accounts within one user.

### 2.11 Insurance — a lens over Commitments, not a second store

**Not started, and out of core.** The `/insurance` stub was removed in #173
(ADR-0044); this design is kept for whichever plugin takes it up. The one
piece that exists is underneath: `insurance` is a kind of Commitment in
`lib/subscriptions/kinds.ts`, which is what this design reads.

A policy is already a recurring commitment: premium, cycle, notice period,
minimum term, rollover. All of that machinery exists and is the subtlest code in
the feature — the Kündigungsfrist arithmetic, the cliff-versus-rolling
distinction, the cancellation notice. Rebuilding it under an Insurance heading
would mean two renewal dates for one policy, and the wrong one would be
whichever screen the reader did not open.

So Insurance reads `subscriptions WHERE kind = 'insurance'` and adds the half a
bank feed can never show: sum insured, excess, what is covered, who benefits,
policy number. Then the questions that need those — what is uninsured, what is
doubly insured, whether the cover still matches the assets and dependants on the
profile.

**The coverage gauge is the one thing worth taking from getquin here.** Theirs
reads *"2/3 · Attention required · missing 1 essential insurance"* against a short
list of what everyone needs — health, private liability — and what a worker needs,
like occupational disability. It is a real finding stated as a fraction, and which
policies are essential is a fact about where you live, so the list belongs with
whatever knows the reader's country (the jurisdiction packs left core with #177).

**What is refused is the button beside it.** getquin puts *"Request free
consultation"* against the gap it just found, which is the gap being monetised —
the same growth surface as their `Upgrade` pill, and named in docs/concepts/design.md § Patterns
to refuse.

**The hard part is unchanged: a premium is not a policy.** The bank shows money
leaving and nothing else. Detection may propose a policy from a recurring
premium and must then stop; cover is entered by a human or it is not known. A gap
analysis resting on inferred cover is worse than none, because it is the one
people would act on.

**On comparison (the Check24 question).** Tempting and mostly not honest. A
quoted alternative premium depends on age, address, claims history, cover level
and excess — none of which this app holds, and a "you could save €200" derived
from the wrong ones is exactly the confident wrong number the project refuses to
print. Two honest versions exist: compare a policy against ITSELF over time (the
premium history is already computed, and a 10% annual rise on a policy is a real
finding this already surfaces), and record a quote the reader obtained
themselves, then do the arithmetic. A live catalogue would need a broker feed and
an affiliate relationship, which is a different product with a different
incentive.

### 2.12 Equity — what an employer granted, and what it would be worth IF — DONE

khipu-private#46–khipu-private#53 and khipu-private#256. Shipped as designed below, with one change to the shape: the
readings are **Grants · Employers**. Vesting ("If you stay"), the Scenario curve,
the schedule, the terms and what a grant has actually paid sit on each grant's
own page (`views/GrantDetail.tsx`), not on four readings.

The asset class nothing in this app models and nothing on the market models
honestly: VSOPs, ESOPs and RSUs. Secfi and Gaia both exist for it, and both are
built for a company or an advisor. This one is built for the holder, which changes
the answer to the only question that matters.

**IT IS NOT IN NET WORTH, and that is the whole design.** A VSOP in a private
company has no defensible price: no market, no quote, and a company-stated
valuation is its own estimate at a past date. Net worth is the one figure this app
promises, and §2.8 was killed for a *weaker* version of this problem — a guessed
asset class, not a guessed price. So Equity is its own section, reported beside
net worth and never inside it.

**And it still leads with a euro figure**, because a strike and a share price make
one that can be defended as far as its assumption goes:

    Scenario value = max(0, share price − strike) × VESTED units

Vested only. Unvested units are conditional on staying employed, which is a second
assumption nobody was asked for — they belong on the Vesting reading, as "if you
stay". Floored at zero, because an underwater grant is worth nothing rather than a
negative. Withheld, with `Stat`'s required reason, when no share price is on
file — *"needs a share price; nothing prices a private company"*.

**The share price is the reader's, dated, and never refreshed.** Three sources
worth telling apart, ranked as `valueBasis` already ranks Property's: a **round
price** from a funding letter, a **secondary offer** somebody actually bid, and an
**estimate**. The date is printed everywhere the figure is, for the reason
`marketValueAsOf` exists — the portfolio turns amber at two trading days stale and
a private company's price is stale by years.

**Every grant ever held, including the noughts.** Five states, all set by hand
because no feed will ever report them: `live`, `liquidated`, `partially
liquidated`, `cancelled`, `expired`. Partial liquidation is in v1 rather than
later because secondaries are how these actually pay out, and a model without it
forces a reader to lie about their own history.

**A liquidation is LINKED TO THE TRANSACTION that settled it**, exactly as a
property cost is. This is the anti-double-count rule and it is not optional: a
tender that paid a lump sum into a bank account is already in net worth as cash, so an Equity
section reporting it as an asset would report one euro twice. Linked instead, it
becomes the figure no competitor has — *what employer equity has actually paid
me, traced to the deposits* — and it is history, so it is a stat tile and never
the hero.

**Dilution is a share count, not a haircut.** The contract gives units; a scenario
needs a denominator; ownership percentage is then derived rather than typed, so
the two cannot disagree. A "assume 20% dilution" input is refused — it looks like
modelling and is only a smaller number. A **hurdle** is modelled, because it is one
comparison and leaving it out makes every scenario for a hurdled plan wrong in the
optimistic direction.

**FX at the date of the valuation**, per the non-negotiable, for the US-parent
grants denominated in dollars. Otherwise years of currency movement read as equity
upside.

#### One model-facing feature, and the exact line it stops at

**Plan documents are not read.** Prefilling a Grant from its plan document was
built and then removed: it parsed PDFs, then took pasted text, and sent the
contract to a model to save typing five fields. Typing them was never the hard
part.

**Watch for financing news, because rounds dilute.** The search is an LLM with a
web-search capability, which means **two hops** — the employer's name reaches
OpenRouter *and* whatever search backend it calls — and the UI says so in those
words rather than "we search the web".

- **It surfaces the EVENT, never the number.** *"Acme announced a Series C on 12
  March 2026 — the share count on your scenario is from June 2025 and may be
  stale."* An article does not contain a fully-diluted share count, so a model
  turning one into a dilution percentage invents the figure that decides the
  payout — and unlike a guessed asset class, nobody could ever check it.
- A headline **valuation** stated in the article may arrive as a Suggested term,
  with the sentence and the URL. Never a computed dilution.
- **Off by default, per-employer opt-in, and it sends the company name only.** Not
  the grant, not the unit count, not the reader.

#### Shape

`Wealth → Equity`, four readings: **Grants · Vesting · Scenario · Documents**.
Instruments in order: **VSOP first, then RSU, options third** — VSOP is what an
employee at a German startup holds and the one nothing models honestly; options add an
exercise-decision surface (strike against price, the window that closes when you
resign) that is its own epic.

**Multiple employers, multiple grants each.** Leaver terms are recorded as text
and a date, never as a computed haircut: *"your VSOPs are worth 40% less if you
resign"* is precisely the confident arithmetic this project refuses.

**A vest touches nothing outside Equity in v1**, and the omission is deliberate
rather than pending. An RSU vest is taxable income in many countries (Germany, for example), so putting it in
Cashflow as "income" without the withholding beside it overstates what landed —
and the withholding is on a payslip this app has never seen.

**The hard part:** every figure here is conditional and the app's whole voice is
built for figures that are not. The failure mode is not a wrong number, it is a
reader who screenshots a Scenario value and starts thinking of it as money. Which
is why the assumption is printed beside the figure, the word "value" never appears
without "Scenario" in front of it, and nothing computed here is ever stored.

### 2.13 The performance bridge — from money paid in to what it is worth

We hold every term and draw none of them. getquin's Performance Breakdown reads
invested capital → price gain → dividends → interest → realised losses →
transaction costs, and `performance.ts` computes `absoluteGain` as one subtraction
that hides all six.

**The hard part is that the terms must add up on screen.** A bridge whose parts do
not reconcile to the total is worse than the single figure it replaced, and two of
the terms are ones this app is careful about: realised is a different tense from
unrealised (`GLOSSARY.md` § Realised gain) and belongs in the bridge as its own
line rather than folded into gain. Transaction costs may simply not be in the data
for some brokers, in which case the line is withheld with a reason rather than
shown as zero.

### 2.14 Three dividend figures we do not compute

`dividends.ts` has total received, trailing twelve, projected twelve, a calendar
and yield on VALUE. getquin also shows **yield on COST**, **payout CAGR** and
**per-share year-on-year growth** — and the third is the one that answers "is this
holding actually raising its dividend", which none of ours do.

**The hard part is per-share.** A payment total rises when you buy more, which is
not a company raising anything; per-share needs the share count at each payment
date, which the lot ledger has and the dividend module does not currently read.
Yield on cost is the easy one and the most quietly misleading — it rises purely
because the cost base is old, so it needs saying beside it what it is not.

**Ex-date and pay-date on the calendar** is a fourth, conditional on the provider
carrying both fields; ours forecasts from rhythm, which is honest about being a
forecast but cannot name the day. Check before promising it.

### 2.15 Tax set aside from untaxed income streams

Salary arrives with its tax already withheld in most countries; side work, rent
and some capital income do not, and the bill arrives months later. A figure for
"set aside for tax" on each such Income stream would answer "how much of this
deposit is actually mine".

**The hard part is knowing which streams are untaxed and at what rate**, and
saying nothing when either is unknown. The rate comes from the jurisdiction
pack's `marginal()`, never a flat percentage a reader is nudged towards; a pack
that cannot answer means no figure, not a default. Marking a stream as untaxed is
the reader's statement, not an inference from the payer's name.

### 2.16 Expected income: planned and hoped for

A reader deciding whether they can afford something large now wants the next one
to six months of income as well as the last twelve. There are two kinds, and
they must not be summed as one: money already agreed (a signed contract, a known
invoice) and money hoped for (a launch, a seasonal peak).

**The hard part is the vocabulary as much as the arithmetic.** Both are
Expectations, which the glossary separates from Transactions for exactly this
reason, and "forecast" is on its avoid list. The view must show the agreed kind
and the hoped-for kind apart, and never fold either into a figure presented as
known.

### 2.17 Khipu Wrapped — BUILT

A yearly story of the reader's money in cards, frozen once wrapped. Designed in
`docs/research/wrapped-proposal.md`, decided in ADR-0042, prototyped on the
`prototype/wrapped-designs` branch. **Built for 2026** (spec #149): the snapshot
and its API and MCP tools, the story at `/account/wrapped/{year}` (it was under
`/insights` until #172) with its ten cards and eight animals, the share image, the
Overview notice and the list of years on Account's Wrapped tab. The 2026 design folder is pinned by a hash test. See
[Wrapped](concepts/wrapped.md). Left for v2: net worth over the year, which has no
history to draw from, and a model telling the story.

**The hard part is that it must not restate.** Every other figure in Khipu is a
projection of the grain and moves when a Rule does; a story the reader shared
has to keep saying what it said. So the facts come from the same selectors as
Cashflow on the day of wrapping, and are then never recomputed. The travel card
also needs a country on transactions, which no adapter records yet, and which
ships first as its own change.

---

## 3. Platform

### 3.1 File upload — DONE
Drag-and-drop with adapter detection and a dry-run preview, implemented by
running the real import inside a transaction and rolling it back, so the
preview cannot disagree with the commit.

### 3.2 Public API, then an MCP server — DONE
An API covering everything the UI can do, and an MCP server as a thin client of
it, so an agent can query the portfolio, run the analyses and act without going
through the UI. **Both are built:** the API and service layer (khipu-private#235), and the MCP
server in `packages/mcp` (khipu-private#268). It runs over stdio and Streamable HTTP, lists
only the tools a token may run, and confirms every write through a signed
dry-run handle. Still open from the API: #15–#18 and #20. The decisions are ADR-0009 (spec-first,
Zalando's guidelines, one service layer under every caller, every figure a
resource), ADR-0010 (bearer tokens only, Personal Access Tokens first, a token is
always its owner) and ADR-0011 (an agent with the owner's token acts as the owner;
the audit trail, not an approval step, keeps the figures explicable).

Built in four stages, each feature moving whole — spec, Operations, and its actions and
pages reduced to calls into them — and finished by khipu-private#258: every driving adapter
(actions, pages, route handlers, API handlers, scripts) reaches logic only through
`src/services`, guarded by tests that walk adapters by class. The MCP server comes
next, in its own package, authenticating with a token — designed in ADR-0012: a thin
client of the API in `packages/mcp`, stdio then Streamable HTTP, 46 curated
tools (each named by a ticket, not one per operation) filtered by the token's Permissions, and every write dry-run first then
confirmed with a signed, single-use handle.

**The hard part, now done:** not the HTTP. It was the service layer: 125 actions each
assembling their own steps, which had to become one Operation apiece without a
period in which a feature has two mutation paths.

"Read-only first" survives as configuration: a token holding only `khipu.read`.

**Two findings from a design session, recorded so the next attempt does not
rediscover them.**

*Auth0 cannot be the authorization server for a spec-conformant MCP client
today.* Under MCP's authorization spec the server is an OAuth 2.1 resource
server: the client MUST send an RFC 8707 `resource` parameter and the server
MUST validate it as the token audience. Auth0 ignores `resource` and requires
its own pre-RFC-8707 `audience`, so the client never receives an API-scoped
token. Closing it means either waiting on Auth0 or putting a shim in front of
`/authorize` and `/token` — a new security surface in an app whose auth design
is built around narrowing blast radius. A personal access token minted in
Settings sidesteps it entirely and is the only option that also works on a
self-hosted instance with `authEnabled === false`, which is the default
deployment and has no authorization server to discover at all.

*No bearer-token caller can reuse the server actions.* Every action resolves
identity through `currentScope()` → `auth0.getSession()`, which reads a
**cookie**. An MCP request carries a token and no cookie, so all ~110 actions
throw `NotAuthenticatedError`. Tools must sit on `src/lib/*` beneath the
actions, which already take `Scope` as a parameter — this is what the seam in
`docs/concepts/multi-tenancy.md` was for, and `systemScopeFor` is already the precedent for a
caller with no session acting on exactly one user's behalf. The actions are
thin enough that this costs little: `commitStatement` is `read()` + `ingest()`
+ `refreshAdviceAfterSync()` + three `revalidatePath` calls, and a tool wants
three of the four.

> **Superseded in its conclusion by ADR-0009.** The diagnosis stands (125
> actions by the later count). The remedy does not: a tool sitting on `src/lib/*`
> beside the action re-assembles the same three steps, and the first change made
> to one and not the other makes the agent and the screen disagree about what an
> import does. Both now call one Operation in `src/services/`. And the token is
> minted in `/account`, not Settings — ADR-0001 keeps Settings to configuration.

Also worth knowing before starting: "HTTP+SSE" is no longer an MCP transport.
The spec defines stdio and Streamable HTTP, with SSE surviving only as the
request-scoped reply stream inside the latter.

### 3.3 More adapters — PARTLY DONE
**Left:** Revolut, Interactive Brokers, Sparkasse (still in `PLANNED`). ADR-0016
records how banks would come through an aggregator.

Revolut, Interactive Brokers, Sparkasse. Formats already researched in `PLANNED`
— which held those three and never held Wise or Nubank, whatever this section
used to claim.

Wise and Nubank matter more than their size suggests: money routed
ING → Wise → Nubank currently leaves the app's world at the first hop and
reappears nowhere, so it can only be classified by guessing at the ING end.

**THE SECOND HOP CLOSES ONLY APPROXIMATELY.** A euro amount out of a Wise EUR balance
pairs with the real amount into Nubank when a name corroborates it and the two agree
at the ECB rate. Wise supplies the only exact oracle for it in any Source:
`GET /transfers` states both sides of one movement — `sourceValue`/`sourceCurrency`,
`targetValue`/`targetCurrency` and the `rate` — and the CSV's `Exchange To Amount` column states the target figure per row. `§ 3.3c`
is where that belongs; `RawTransaction` has no field today that can say "this
outflow is the same money as that inflow".

**Done:** bunq (API), Trading 212 (API), Trade Republic (CSV), ING DE (CSV),
Amex (CSV), Nubank (CSV), Wise (CSV — see `docs/adr/0002`, which records why the
one institution here with a real public API is read from a file), Kraken (API),
bunq crypto (CSV, khipu-private#23), N26 (CSV, khipu-private#352), and a Khipu CSV template for Funded
pensions (khipu-private#62).
API sources now take a range — 90 days, a year, or everything — with the
adapter declaring what a full pull costs so the UI can warn before it hangs.

### 3.3a Banks through an Aggregator — BUILT, SPIKE QUESTIONS OPEN
The decisions are in ADR-0016 (amended 2026-12-09), with ADR-0015 and ADR-0017; the
evidence is `docs/research/open-banking-research.md`. Enable Banking, free restricted
mode, each user bringing their own application. Plaid is the candidate for the US
later, not Europe. The slices, in order, each its own PR:

1. **Spike** (built: the mapper and `scripts/enablebanking-probe.ts`; the runs against
   the Mock ASPSP and the maintainer's bunq are the reader's, and their answers are
   not recorded here, so the assumptions marked `ASSUMPTION(spike #76)` stay open).
   The Enable Banking mapper as production code, under
   `src/lib/aggregators/enablebanking/`, with unit tests over invented fixtures built
   from the vendor's OpenAPI spec (both signed and unsigned amounts, a sign conflict,
   identical same-day rows, a missing entry reference, each balance type). A thin
   script around it (`scripts/`, on the storage-tools list) runs against the Mock
   ASPSP and then the maintainer's bunq, writes to no database, keeps raw responses in
   a scratch directory, and prints: a structural summary with no values, rows mapped
   and refused by reason, how often the optional fields arrive, which date bunq fills,
   the balance types seen, and the TLS group negotiated. No callback route: the
   redirect points at an HTTPS URL Khipu does not serve and the `code` is pasted from
   the address bar. It answers research § 8 and whether the vendor accepts a non-HTTPS
   redirect.
2. **Runtime** (built: Node 26, the Active LTS). Node 22 to the current LTS in both `Dockerfile` stages (check the
   distroless tag exists), for hybrid post-quantum TLS. Full verification, including
   `npm test`, since a major can break the native SQLite module.
3. **ADR-0017** (built, #78): sync only on the reader's act; `freshness.ts`'s cadence and
   `/internal/sources/refresh` went.
4. **The port and Enable Banking, for banks with no existing Route** (built).
   - Schema: Connections unique per user, Source and Route; a Consent record (session,
     valid until, accounts, status) replaced on renewal; a single-use consent `state`
     with a thirty-minute expiry. Both schemas, the chain, a rehearsal on a copy.
   - Settings › Providers, "Bank connections", the one place the vendor is named:
     (1) generate the RSA-3072 key on the server, download the public half;
     (2) a checklist for the vendor's console (create a restricted-production
     application, upload the key, whitelist the redirect URL shown with a copy button,
     link your accounts); (3) paste the application id and Test, which signs a token
     and lists banks, or names the vendor's error code. The key's age, and a
     suggestion to rotate after a year.
   - Settings › Connections, "Connect a bank": country (defaulting to residence), a
     searchable bank list with beta marked, validity defaulting to the bank's maximum.
     A row per bank: state, renew by, last sync, and what the bank actually sends.
   - The callback route, the full-history pull, `expired` from the error code, the
     fourteen-day renewal notice, disconnect. The fake port covers each failure case.
5. **ADR-0015** (built): accounts keyed on IBAN, spans; bunq's accounts re-keyed once,
   rehearsed on a copy.
6. **bunq comparison** (built): the Aggregator Connection in comparing mode, a comparison
   record per sync, condition 2's verdict on the bunq Connection.
7. **Switch** (built): the reader's act once the five conditions hold; the API Route retired;
   "revoke the key in the bunq app" stays on screen until marked done.

**The hard part** is not the API, which is small and well specified. It is that the
Consent belongs to the bank and the reader, not to Khipu: it ends on a date, can be
withdrawn without notice, and silently narrows to what was linked in a console Khipu
cannot see. Every one of those has to reach the screen as a stated condition rather
than an empty table.

### 3.3b Split transactions — DONE

**One payment, two purposes.** For example, a single monthly SEPA transfer to a
multi-currency account is part property instalment and part savings toward a
balloon payment. One row, one `category_id`, two answers — and no way to
say so. The whole transfer would sit under one category, which gets the
*bucket* right (both halves are investment, so cashflow and the savings
rate are correct) and the category wrong by the savings half every month.

This is not exotic. A supermarket run that is half groceries and half a
birthday present, a joint bill split with a partner, a card payment covering
three things — every budgeting app has this feature because every user hits it.

**Shipped as designed below.** `transaction_splits` holds the allocation
layer, `transaction_allocations` is the view every category aggregation reads,
and `setSplits` rejects anything that does not sum to the parent. Six queries
moved to the view; the mutation test confirms two of them fail without it.

One thing the design note did not anticipate: SQLite does not validate a
view's body at creation, so creating the view on a database that predates the
table succeeded and then hung `drizzle-kit push`, which reads every object
during introspection. The view is now created only once its table exists.

**The design, and the trap.** Do NOT implement it by rewriting the
transaction's amount and inserting a sibling row. The amount on a transaction
is what the bank says happened, and the account balance reconciles against it;
editing it breaks that reconciliation and, worse, re-import sees an amount that
no longer matches the statement. The ING adapter's idempotency key is
`(date, amount, balance)` — change the amount and the original comes back on
the next import as a brand new row.

Instead: a `transaction_splits` table of `(transaction_id, category_id,
amount)`, with the parent keeping the bank's figure untouched. A split must sum
to the parent or it is rejected. Then a single SQL view —
`transaction_allocations`, yielding the splits where they exist and the
transaction's own row where they do not — and every aggregation reads the view
instead of `transactions.category_id`. That keeps the change to one new table,
one view, and the handful of queries that group by category, rather than
touching every caller.

### 3.3c A map of where the money actually goes

For example, salary lands at one bank; a fixed amount goes to a second; part of that
leaves it for a broker; another amount leaves for a multi-currency account and then
a foreign savings pot. None of that is visible anywhere, and it is the shape of
the whole system — the Sankey on Cashflow shows income → buckets → categories,
which is a different question.

An account-to-account flow diagram would show it: nodes are institutions, edges
are the recurring transfers between them with their monthly amounts. It would
have made every bug in this section obvious on sight — an edge into a broker
that the app had classified as "movement", and an edge leaving
the system entirely with no destination node at all.

The data already exists: `transfer_peer_account_id` gives the corroborated
edges, and the orphan diagnostic in `scripts/net-transfers.ts` finds the ones
that leave for somewhere unknown. Those orphans are the interesting nodes —
they are where money exits the world the app can see.

### 3.3d Long syncs should not live inside a request — DONE

`lib/jobs.ts`: a sync is a row, not a request. One job runs per target at a
time, a heartbeat lets `sweepStale` mark dead jobs `interrupted`, the UI polls
`/internal/jobs`, and the API answers 202 with a job (khipu-private#247). The history below
is why it exists.

A full backfill has taken 2.2 minutes in one server action. It completed —
the server returned 200 — but the browser had stopped listening, and the
client saw a network rejection for work that had succeeded. The client now
distinguishes "still running" from "failed" and says so, which stops the crash
but does not fix the shape.

The shape is that a multi-minute pull runs inside a single request. Nothing
reports progress, a reload mid-sync tells you nothing, and two clicks start
two pulls. What it wants is a job row — source, started, progress, outcome —
written as the sync proceeds, with the UI reading that rather than awaiting a
promise. The `imports` table is already most of the record; it just gets
written at the end instead of along the way.

Worth doing before any adapter with a slower API than Trading 212 arrives.

### 3.4 Backup and portability
Export everything to a portable archive, and restore it. Today the answer is
"copy `data/`", which is true but not a feature.

### 3.5 Multi-user — DONE for data, NOT for onboarding

`userId` is on every user-data table, every function takes an explicit `Scope`,
and `src/lib/__tests__/isolation.test.ts` is the gate: two users, and no read
or write may cross. Auth0 is wired; the proxy mounts the auth routes but is
deliberately not the authorisation boundary — that stays at the query.

Onboarding has since shipped. The one thing still missing before a second real
person could use one instance is the first bullet:

- **Per-user encryption keys — NOT DONE.** `key()` in `lib/crypto.ts` still takes no
  argument, so every tenant's credentials share one server keyfile. No
  crypto-shredding, no rotation. See docs/self-hosting/encryption.md — passphrase first.
- **Registration and onboarding — DONE.** Khipu's own sign-in and sign-up pages
  (khipu-private#303, ADR-0014), a first-run step that asks for currency and country before
  anything else (`views/FirstRun.tsx`), and a getting-started card on the
  overview. khipu-private#311 (a real email sender) and #21 are still open.
- **A fixture database — DONE** (khipu-private#358). `npm run seed:demo` fills an empty
  database with an invented household through the Operations, and refuses any
  database that already has a user.

---

## 4. Correctness debt

Small, specific, worth doing before they are forgotten.

- Income floor is currency-blind in the rollup even though the preference now
  exists — wire the preference through. **Still open:** `db/rollup.ts` uses the
  constant `INCOME_FLOOR = 500`, and `preferences.incomeFloor` is read nowhere.
- `en-GB` and `en-US` are both hardcoded in places the locale preference should
  now drive. **Half done:** dates go through `formatDate` and the date-format
  preference. Numbers do not: `lib/format.ts` still sets `LOCALE = "en-US"`, and
  a handful of `toLocaleString` calls hardcode their own locale.
- ~~Privacy mode is stored but not yet honoured~~ **DONE** (khipu-private#369): blur every
  amount until hovered, toggled by "Hide amounts" in the account menu. Compact numbers are
  still open: `<Money>` is now the right place to add them, but the formatter
  does not read the preference yet, so Settings no longer offers the switch. It
  is still stored and served over the API; put the switch back in
  `AppPreferences` when the formatter honours it.
- ~~Reconciliation runs only on demand~~ **DONE:** `signals.ts` runs
  `reconcilePositions` and raises a data finding when a position stops
  matching.
- Yahoo is a single point of failure with no fallback provider behind the port.
  **Still open:** Binance prices a different asset class; it is not a fallback.

---

## 4b. Design debt, from the July research pass

`docs/concepts/design.md` records what was read and why the overview looks as it does. Two
findings are not yet acted on:

- **DONE — truncate and delegate, rather than collapse.** The signals and the
  advice moved to `/insights` (ADR-0006), so the overview no longer has the two
  accordions this bullet describes. Plum's home has no
  accordions: every breakdown row is a chevron into its own screen. An
  accordion costs a tap, hides state and leaves the reader unsure whether they
  have seen everything. The overview still collapses "Also worth doing" and
  "Worth a look" because those lists have no detail screen to navigate to.
  Giving the signals their own destination — probably alongside the advice —
  removes the last two accordions from the page.

  **The hard part:** the destination has to be worth arriving at. A screen that
  is just the same list unfolded is worse than the accordion, because it costs
  a navigation instead of a tap.

- **HALF DONE — a scope chip and a selectable comparison period on the hero.**
  The overview has a timeframe picker (`ui/range-picker.tsx`) for the figures
  that look back, but there is still no scope chip. Range puts
  `All Accounts ▾` directly under its hero so the reader knows what the big
  number counts; Vyzer puts `Since previous month ▾` next to the delta. Khipu
  currently states the comparison in prose ("portfolio, past year") and states
  the scope nowhere.

  **The hard part:** the scope control is only honest if it actually filters.
  A chip that describes the scope without changing it is decoration.

### 4c. ~~The chart palette under all-pairs~~ — CLOSED by ADR-0048

The eight numbered slots are gone. Three hues and a grey are drawn beside each other, always
in the same order and always labelled, and they pass the validator in both modes. The entry
is kept for what it says about reading the validator's answer.

An earlier version of this entry claimed the categorical ramp "fails its own
validator". That overstated it, and the correction is worth keeping.

On the check that applies — **adjacent** pairs, which is how fixed-order slots
are actually assigned — the palette PASSES in both themes:

    light  worst adjacent  --chart-5 ↔ --chart-4  ΔE 9.1 protan, 19.6 normal
    dark   worst adjacent  --chart-5 ↔ --chart-4  ΔE 8.4 protan, 19.3 normal

Under `--pairs all` it fails: orange against red is ΔE 7.1 to normal vision,
and orange against green is ΔE 3.2 under protanopia. But eight categorical
slots cannot clear all-pairs inside a bounded lightness band, and the
validator's own guidance for that case is to cut series or facet rather than
to re-step — which is why the charts direct-label instead.

What IS worth doing, if a chart ever draws non-adjacent slots together without
labels: check that specific pair rather than the whole ramp. The Sankey and the
ranked bars both direct-label today, so neither is affected.

## 5. From the first visual pass

Screenshots at 1440px and 412px, both themes, captured by `npm run screens`.
Page heights are the blunt measure and they were damning.

| Surface | Before | After pagination |
|---|---|---|
| Transactions | 7,227px | **1,877px** |
| Portfolio | 9,168px | 5,272px |
| Settings | 13,455px | 7,987px |
| Settings (mobile) | **58,456px** | — |

**Status, re-checked October 2026: five of the six are fixed.** 1: covered
findings collapse to one line, and the signals moved to `/insights`. 2: the
advice rests as one line per action, with *why* and *how* inside an
`ExpandableRow`. 3: the spend-trend chart is gone, and `MonthlyFlow` draws
closed months only. 4: net worth's note reads "assets, less … owed", and the
composition is labelled gross before debt. 6: one folding `Callout`. Only 5
(Settings) remains, and it is tracked in § 1.4. The original list follows.

1. **The overview repeats itself.** The model's plan restates the signals
   printed below it — "Move €40,000 idle cash" as action 2, then "Cash earning
   nothing €800/yr" as its own card. Exactly the table-of-contents failure
   §1.1 warned about. Once advice exists, the signals it already covers should
   collapse to a one-line reference rather than repeat in full.
2. **The advice card fills the first screen.** Four actions at three paragraphs
   each. Title, horizon and impact should be the resting state, with *why* and
   *how* expanding — the same treatment the signal rows already get.
3. **The spend-trend chart renders badly for partial months.** March and April
   are near-zero bars under a floating income line, which reads as a bug rather
   than as missing data. Partial months need their own treatment — hatched, or
   excluded with a note.
4. **Gross and net sit side by side unexplained.** The net-worth tile says
   €300,000; the composition bar beneath says €700,000 of assets. Both true,
   read together as a contradiction. The bar should show the debt.
5. **Settings is still 7,987px** — §1.4.
6. **Portfolio still stacks two warning banners** saying overlapping things
   about unpriced positions.
