# The overview cockpit: research and critique

What this is: a review of the Overview cockpit on `feat/overview-cockpit` (b8cff4a,
c90805c). It asks whether this is the most useful cockpit Khipu could build from the
data it actually has. The design is judged against the frameworks the cockpit names,
the home screens of the best comparable products, and Khipu's own data and rules.
This document only proposes; nothing here has been implemented.

Researched 2026-10-03. Every external claim carries its URL.

- **VERIFIED**: read on the primary page.
- **SUMMARY**: came back through a fetch tool's summariser. The gist is reliable, but
  check the exact wording against the page before quoting it in code or copy.
- **UNREACHABLE**: the page refused the fetch (HTTP 403). Anything said about it came
  from a search snippet only.

Code claims were made by reading the code. Nothing was measured against `data/`.
Anything marked *by reading* should be measured on a `VACUUM INTO` copy before it is
acted on.

---

## 1. Summary

- **The frame is right, but two of the four gauges are measured wrong.** A typical
  closed month, statuses in words, a link from each gauge to the page that changes
  it, a notice that separates a data gap from a finance gap, and no engagement
  metrics are all sound. They match Few's definition of a dashboard and both
  frameworks. The problems are in the arithmetic under two gauges, not in the
  layout.
- **Surplus counts investing as spending.** `surplus = income − (fixed + invest +
  variable)`. A reader who moves everything left over into a broker sits near
  €0 surplus and reads "Coping" on Spend. The Financial Health Network (FHN) asks
  whether *spending* is below income, and investing is not spending. Surplus and
  Saving are also two halves of one quantity, shown as two gauges with two verdicts.
- **Runway divides by the wrong costs.** `committed = fixed + invest`. The divisor
  leaves out groceries, which sit in `variable`, and includes contributions, which
  stop in a shock. So the more someone saves, the shorter their runway reads. FHN's
  question is "at your current level of spending … cover expenses". The
  `emergency-short` finding uses the same divisor.
- **Debt ÷ assets is not a framework measure, and it misleads a mortgage holder.**
  FHN's Borrow pillar asks whether debt is *manageable*. The CFPB defines
  debt-to-income as *payments* over income. Property is valued at cost by default, so
  a recent buyer with an ordinary mortgage reads "Vulnerable" here. Khipu can work
  out debt *service* from the amortisation schedules it already keeps.
- **The cockpit has no Plan pillar and nothing forward-looking.** Being "on track to
  meet your financial goals" is one of the CFPB's four elements of financial
  well-being, and Plan is one of FHN's four pillars. Copilot, Lunch Money, Finanzguru
  and Rocket Money all put upcoming charges first or near the top. Khipu already has
  goal funding requirements, a forecast of committed charges, notice deadlines and
  fixed-rate expiry dates. None of them reach the cockpit as gauges.
- **Top proposals, ranked by usefulness ÷ cost:**
  1. Fix the two definitions (Surplus becomes Saving, and Runway divides by living
     costs). Small effort, no new reads, corrects figures.
  2. Replace "Month so far" with **"Next 30 days"**, which adds committed charges
     and deadlines to the existing pace line. Medium effort, reuses memoised reads.
  3. Add a **Plan gauge** for goal funding against what is actually put away, built
     from data already loaded. Small to medium effort.
  4. Change **Debt** to debt service against take-home pay, with no borrowed
     threshold. Medium effort.
  5. Remove **"Is spending drifting?"** from the home page. Cashflow owns that
     chart, and the Saving sparkline already shows the trend.
- **Two free fixes found on the way.** By reading, the page computes
  `analysePerformance` twice: once without a benchmark (`buildOverview`) and once
  with one (`page.tsx`), under different memo keys. This is the most expensive
  analysis in the app. Separately, the Pensions slice of "Where the money is" links
  to `goTo: "retirement"`, which has no nav item, so clicking it reloads `/`.

---

## 2. What the frameworks say

### Financial Health Network, FinHealth Score (VERIFIED)

Source: FinHealth Score Toolkit 2021,
https://finhealthnetwork.org/wp-content/uploads/2021/11/FinHealthScoreToolkit-2021.pdf.
Methodology page:
https://finhealthnetwork.org/tools/financial-health-score/finhealth-score-methodology/

| Pillar | Indicator (exact) | Survey question, abridged | Khipu can measure? |
|---|---|---|---|
| Spend | "Spend less than income" | total spending vs total income **"over the last 12 months"** | **Yes**, from transactions |
| Spend | "Pay bills on time" | over the last 12 months | Partly: `stopped` and `overdueDays` on commitments are a weak proxy |
| Save | "Have sufficient liquid savings" | "At your current level of spending, how long could you … cover expenses … only the money you have readily available, without withdrawing money from retirement accounts or borrowing?" Bands: **6 mo+ = 100, 3–5 mo = 75, 1–2 mo = 50**, 1–3 wk = 25 | **Yes** (runway) |
| Save | "Have sufficient long-term savings" | *confidence* in meeting longer-term goals | Indirectly, from goal funding |
| Borrow | "Have manageable debt" | self-rated manageability | Debt service from loan schedules |
| Borrow | "Have a prime credit score" | self-rated | **No.** There is no data, and it does not carry across jurisdictions |
| Plan | "Have appropriate insurance" | confidence that policies suffice | **No.** Insurance is a stub (ROADMAP § 2.11) |
| Plan | "Plan ahead financially" | agree or disagree | Indirectly: whether goals exist and are funded |

**What follows for Khipu.** Healthy, Coping and Vulnerable are bands of the
*composite* score: 80–100 is Healthy, 40–79 Coping, 0–39 Vulnerable. A pillar is the
average of two indicators. FHN never sets thresholds on a savings rate, a runway or
a debt ratio. The cockpit's thresholds are Khipu's own, wearing FHN's vocabulary.
`lib/pillars.ts` admits as much ("the thresholds are each gauge's own"), but the
commit message says the statuses are "in that network's words", which overstates
FHN's authority. Two indicators can be checked against FHN directly: Spend uses
**12 months**, not a typical month, and Save uses **expenses**, not commitments.

### CFPB financial well-being (VERIFIED)

https://files.consumerfinance.gov/f/201501_cfpb_report_financial-well-being.pdf, p.5:
financial well-being means you *"Have control over day-to-day, month-to-month
finances; Have the capacity to absorb a financial shock; Are on track to meet your
financial goals; and Have the financial freedom to make the choices that allow you to
enjoy life."* The same report adds that income or net worth "do not necessarily or
fully capture" the last element.

Mapped onto the cockpit, the first element is Surplus, Saving and Month so far. The
second is Runway. **The third, on track for goals, is absent.** The fourth is the
only one not measurable. The net-worth hero is supporting context, not a well-being
measure, by the CFPB's own wording.

### Ratio guidance (VERIFIED unless noted)

- **Debt-to-income** is "all your monthly debt payments divided by your **gross**
  monthly income":
  https://www.consumerfinance.gov/ask-cfpb/what-is-a-debt-to-income-ratio-en-1791/.
  The 43% figure was the General Qualified Mortgage (QM) limit. A later CFPB rule
  "removes the General QM loan definition's 43 percent DTI limit and replaces it with
  price-based thresholds":
  https://www.consumerfinance.gov/rules-policy/final-rules/qualified-mortgage-definition-under-truth-lending-act-regulation-z-general-qm-loan-definition/.
  It is a US mortgage-underwriting line, not a health threshold, and it is measured
  on *gross* income, which Khipu does not have.
- **Emergency savings.** CFPB research bands households as none, less than one month
  of *income*, or one month or more:
  https://files.consumerfinance.gov/f/documents/cfpb_mem_emergency-savings-financial-security_report_2022-3.pdf.
  The Fed's Survey of Household Economics and Decisionmaking (SHED) for 2024: 63% of
  adults would cover a $400 expense with cash or its equivalent:
  https://www.federalreserve.gov/publications/2025-economic-well-being-of-us-households-in-2024-savings-and-investments.htm.
- **Savings rate.** **No primary source sets a target.** 50/30/20 comes from a
  popular book (Warren & Tyagi, *All Your Worth*), not from a regulator. The user's
  own target, defaulting to 20, is therefore the only honest threshold, which is what
  the code does.
- **Debt ÷ assets.** The ≤50% line in `pillars.ts` cites U.S. News, which is a
  listicle. No primary source was found.
- **The 4% rule.** Bengen (1994) found that a 4% first-year withdrawal, adjusted for
  inflation, survived 30+ years in US history at 50/50 stocks and bonds:
  https://www.financialplanningassociation.org/sites/default/files/2021-04/MAR04%20Determining%20Withdrawal%20Rates%20Using%20Historical%20Data.pdf.
  The Trinity study, Table 3 (inflation-adjusted), gave 95–98% success over 30 years:
  https://www.aaii.com/journal/199802/feature.pdf. **Both use US data and assume a
  particular allocation.** AGENTS.md's goal 4 ("be generic") rules the rule out as a
  default.
- **Fee drag** (SEC Investor Bulletin 164): against a 0.25% fee, a 1.00% fee costs
  "nearly $30,000" on $100k over 20 years at 4%:
  https://www.sec.gov/investor/alerts/ib_fees_expenses.pdf. **Khipu stores no expense
  ratios**, so this cannot be built yet.

### Dashboard design

- **Few** (VERIFIED, "Dashboard Confusion", 2004,
  https://www.perceptualedge.com/articles/ie/dashboard_confusion.pdf): *"A dashboard
  is a visual display of the most important information needed to achieve one or more
  objectives; consolidated and arranged on a single screen so the information can be
  monitored at a glance."* Also: *"It quickly tells you what's happening, but not why
  … Diagnosis requires further investigation."* On gauge-like displays, he would use
  one if it is "relevant and appropriate", but "insisting on sexy widgets … is
  counterproductive".
- **NN/g** (SUMMARY, https://www.nngroup.com/articles/dashboards-preattentive/):
  dashboards provide "information that can be consumed fast, with a minimum of
  interaction". Analog car-style gauges "consume a lot of precious space … and are
  also harder to interpret than linear graphs". Khipu's meters are already linear
  bars, which is correct.
- docs/concepts/design.md already cites Apple's HIG and NN/g on scroll depth and pie charts. This
  review does not repeat them.

---

## 3. What the best products put first

| Product | Home screen, in order | Status / source |
|---|---|---|
| **Copilot Money** | "Free to Spend" chart (ideal pace dotted, actual solid) → To Review → Budgets → **Upcoming** recurrings → Net This Month → referral | VERIFIED https://help.copilot.money/en/articles/6045480-dashboard-tab-overview |
| **Monarch** | Customisable widgets: net worth, budget, investments, savings goals, credit score, spending trend, **recurring**, weekly recap | VERIFIED (marketing) https://www.monarch.com/features/tracking. Widget list UNREACHABLE: https://help.monarch.com/hc/en-us/articles/360058127551-Customizing-Your-Dashboard |
| **YNAB** | Home: pinned categories, **current goal**, month summary, assigned in future months, "For You" at the bottom. Age of Money ("how many days go by, on average, between earning your money and when you spend it"; "no universal target") lives in Reflect | VERIFIED https://support.ynab.com/en_us/spotlight-BkdHBZUokg, https://support.ynab.com/en_us/age-of-money-H1ZS84W1s |
| **Empower** | Net worth (365 days), cash flow this month vs last. Retirement planner and fee analyzer sit under Planning | Dashboard UNREACHABLE. Tools VERIFIED: https://www.empower.com/tools |
| **Kubera** | Balance sheet as home. "Recap" shows change over time. Beneficiary hand-over after inactivity | VERIFIED https://www.kubera.com/, https://help.kubera.com/article/114-what-is-recap-in-kubera |
| **ProjectionLab** | Assets and liabilities, net-worth history, **plans and projections**, chance of success | SUMMARY https://projectionlab.com/blog/getting-started-with-projectionlab |
| **Lunch Money** | Period picker → accounts and est. net worth → period summary ("net income and **savings rate**", plus **projections from unpaid recurring items**) → spending breakdown → needs-attention cards | SUMMARY https://support.lunchmoney.app/home/overview |
| **Rocket Money** | Accounts → watchlist. Upcoming bills calendar (next 2 weeks) on the Recurring tab | SUMMARY https://help.rocketmoney.com/en/articles/3117398-where-can-i-view-my-subscriptions-and-bills |
| **Origin** | Net worth and assets/liabilities on "one screen", transactions, performance, **vested equity**, planner | SUMMARY https://useorigin.com/resources/blog/origin-fall-launch |
| **Finanzguru** (DE) | Contracts tab with notice periods. Vertragswecker reminder before a contract renews. **Prognose** of upcoming bookings, normally "der Median der letzten 3 Buchungen" | SUMMARY https://hilfe.finanzguru.de/de/articles/1509506, https://hilfe.finanzguru.de/de/articles/1346434 |

**The pattern.** The budgeting apps (Copilot, Lunch Money, YNAB, Finanzguru) lead
with **this period's pace plus what is about to leave**. The wealth apps (Kubera,
Origin, Empower, ProjectionLab) lead with **net worth plus a trajectory**. Only the
planners (ProjectionLab, YNAB's goals) put **goal progress** on the first screen.
None of them shows a health score of their own. Khipu's hero plus gauges is a hybrid
nobody else ships. That is defensible, but the cockpit currently lacks the
"upcoming" element that nearly every budgeting app treats as essential.

---

## 4. What Khipu can measure

"Loaded" means the Overview already computes it in this request: `buildOverview`,
`buildSignals`, or `page.tsx`.

| Figure | Where computed | Loaded? | Trust |
|---|---|---|---|
| Income, fixed / invest / variable by month | `db/rollup.ts` via `getFinanceData`, `selectors.cashflowMetrics` | Yes | High for API sources. Depends on categorisation; uncategorised spend is a finding |
| Typical closed month (median of 3) and previous 3 | `lib/baseline.ts` | Yes | High. Excludes annual items and bonuses by design |
| Monthly bars (57 months) | `selectors.monthlyBars` | Yes | High |
| Category spikes | `lib/category-spike.ts` | Yes (signals) | High |
| Budgets and variance | `getFinanceData.budgets`, `selectors.budgetVariance` | Budgets yes, variance no | High; cheap |
| Net worth: liquid, investments, property, pensions, liabilities | `selectors.netWorth` | Yes | Medium. Property is **at cost** unless an admissible valuation exists. Investments are at cost where unpriced. **By reading, `credit`-kind accounts reach neither assets nor liabilities**, so card debt is missing from net worth and from the Debt gauge. Verify |
| Net-worth history | `reports.multiAccountBalanceDates` | Yes (flag only) | **None honest** (docs/concepts/design.md) |
| Runway (liquid ÷ committed) | `selectors.emergencyRunway` | Yes | Divisor is **mis-specified** (§ 5) |
| Idle cash, interest forgone | `selectors.idleCash` | Yes (signal) | Medium. The benchmark rate is a preference |
| Commitments, notice deadlines, price rises, trials | `lib/subscriptions` `review` / `listSubscriptions` (memoised) | Yes (signals) | High where terms are entered; `terms-unknown` is itself a finding |
| Expected charges, next N months (subscriptions + property) | `lib/planning` `expectations` (memoised) | **No** (Budget and Cashflow only) | High. Always future-dated; excluded items named |
| Loans: rate, next payment, fixed-until, balance at fixed end | `lib/property` `listProperties` (memoised), `refinancingSoon` | **No** (inside planning only) | High; derived from the schedule |
| Portfolio TWR, MWR (XIRR), drawdown, volatility, benchmark | `lib/performance` | Yes, **twice** (§ 1) | High where priced; withheld otherwise |
| Portfolio 1-year change | `buildOverview` | Yes (hero delta) | High, labelled as the portfolio's |
| Concentration, overlap, duplicates | `lib/portfolio` | Yes (signals) | Asset class and geography **inferred** from names and ISINs |
| Reconciliation against the broker | `performance.reconcilePositions` | Yes (signals) | High |
| Dividends, forward 12 months | `lib/dividends` | Yes, **computed and not rendered** (only `ai/advice.ts` reads it) | Medium. Median cadence; closed positions excluded |
| Goals: progress, remaining, required monthly, overdue | `lib/goals` `goalsFrom(data)` (pure) | Inputs yes, plan no | High. Withheld without a funding source. **Joint reachability not built** |
| Pensions: current, contribution, projected, retirement date | `getFinanceData.pensions` | Yes (in net worth) | Provider-reported. No Retirement route exists |
| Employer equity: grants, vested units, scenarios | `lib/equity*` | No | Deliberately never in net worth |
| Tax: marginal rate, allowances | `lib/tax` | Allowances yes (signals) | Pack-dependent; `XX` says nothing |
| Data freshness: last sync, failing sources | `baseline-read.ts` | Yes | High |
| **Missing** | — | — | Credit score; insurance adequacy (stub); fund expense ratios (fee drag); gross income (true DTI); debt repayments split into principal and interest **in transactions** (the schedule has it); bills paid on time beyond the `stopped` proxy |

---

## 5. Critique of the current cockpit

| Element | Verdict | Reason |
|---|---|---|
| Hero (net worth + portfolio delta, labelled) | **Keep** | Honest about which delta it is. Matches Kubera, Origin and Empower |
| Verdict line | **Keep** | Deterministic, carries its provenance, not repeated by the warning lights |
| Data-gap notice | **Keep** | Exactly "a gap in the data, said apart from the finances" |
| "N of 4 healthy" count | **Change** | It reads as a score. FHN's bands belong to a *composite* score, and these thresholds are Khipu's. Keep the words per gauge and drop the count, or call it "N of 4 on target", which is what it measures |
| Surplus gauge | **Change → merge into Saving** | It counts investing as spending (§ 1), so it penalises the behaviour Saving rewards. FHN asks about spending against income over 12 months |
| Saving gauge (invest ÷ income) | **Change** | It counts only the invest bucket, so cash left in a current account is "not saved", while Surplus counts it. One gauge, *(income − living spend) ÷ income*, should state "of which invested X%" |
| Runway | **Change the divisor** | It includes contributions and leaves out groceries. FHN: "at your current level of spending … cover expenses". The `emergency-short` finding changes with it. Note too that the median of three months drops annual premiums, which overstates runway slightly |
| Debt ÷ assets | **Change** | Not a framework measure. Uses property at cost, misses card balances, and calls an ordinary mortgage "Vulnerable". See proposal 4 |
| Warning lights | **Keep** | Ranked, three, link to Insights. This is Few's "exceptions" |
| Month so far | **Change → extend** | Pace is good (Copilot's "Free to Spend" is the same idea). It looks only backwards; see proposal 2 |
| WealthChart (portfolio vs paid in) | **Keep, lower priority** | It explains the hero delta and docs/concepts/design.md argues for it. It is the page's tallest element, though, and a Portfolio reading. If phone height binds, it should go before anything else in the cockpit |
| "Where the money is" bar | **Keep** | It answers "where", which nothing else does. Fix the Pensions link |
| "Is spending drifting?" (collapsed) | **Remove** | docs/concepts/design.md § 5 says "truncate and delegate, rather than collapse". Cashflow owns this chart, and the Saving sparkline already shows the trend |
| Onboarding (collapsed) | **Keep** | It sits at the bottom, YNAB-style |
| `projectedDividends`, `portfolioReturn` computed for the page | **Note** | Unused by the page and used by the advice prompt. Not a problem, but they are not free |

**Is a typical closed month the right lens?** For *health*, mostly yes: it is honest
and stable. FHN, however, measures Spend over **12 months**, and a median of three
months hides both an annual premium and a bonus. The fix belongs to the gauge, not
the frame: Saving should use trailing-12-month sums (Σ saved ÷ Σ income) when 12
closed months exist, and fall back to the typical month with a label otherwise. For
*what to do next*, the lens is wrong by construction, because it cannot see anything
ahead. That is the case for proposal 2.

---

## 6. Proposed changes, ranked by usefulness ÷ cost

### P1. Fix the two definitions: Saving replaces Surplus, Runway divides by living costs. **S**

- **What.** (a) One **Saving** gauge: *(income − fixed − variable) ÷ income*, with
  the note "of which invested X%" and the reader's target. Over trailing 12 closed
  months where they exist, otherwise the typical month, labelled either way. (b)
  **Runway** = liquid ÷ (fixed + variable) of a typical month, which is "living
  costs". It would stay in `cashflowMetrics` as a new field, `living`, so there is
  still one definition, and both `buildOverview` and `emergency-short` read it.
- **Why.** FHN's Spend and Save questions (§ 2). This removes a gauge pair that
  disagrees with itself, and frees a slot for Plan.
- **Data.** `lib/baseline.ts` and `selectors.cashflowMetrics`, all already loaded.
- **Cost.** No new reads, fewer words (one gauge fewer). Changing a figure is a
  `fix:` and must say in the release notes that runway and savings figures moved.
- **Refuse.** A Saving figure on no income (already withheld). A 12-month figure
  where fewer than 12 closed months exist, or where any of them sits behind
  `heldBackBy`.

### P2. Replace "Month so far" with "Next 30 days". **M**

- **What.** One card. The first line is committed money still to leave in the next
  30 days, from `expectations(scope, 1)`, plus the discretionary pace line that
  already exists. Under it, up to three dated items with a state that clears when the
  reader acts: notice deadlines, trials ending, a loan's fixed rate ending
  (`refinancingSoon`, which today appears only on the property detail page), and a
  large one-off property instalment. Each item links to its page.
- **Why.** CFPB's "control over day-to-day, month-to-month finances". Copilot's
  "Upcoming", Lunch Money's "projections from unpaid recurring items", Finanzguru's
  Prognose, and Rocket Money's bills calendar. docs/concepts/design.md's own Stripe observation:
  interrupt only with "things that have a state that clears when you act".
- **Data.** `planning.expectations` (memoised, already used by Budget and Cashflow).
  `listSubscriptions` is already loaded by the signals. `listProperties` is memoised.
  Deadlines already arrive as `commitmentSignal`s, so the card must **take** them out
  of the warning lights, not repeat them there.
- **Cost.** One memoised walk of the subscription and property schedules, which
  Cashflow already pays for. Measure it on a copy and expect tens of milliseconds.
  About +15 words net once Month so far is gone. A fixed-rate expiry also earns a
  finding of its own in `signals.ts`, since today no finding raises it.
- **Refuse.** A projected *balance* ("you will have €X on the 31st"). Khipu has no
  income expectation source, so a balance forecast would be half a forecast. State
  only what is committed, and name what is excluded (`expectations().excluded`).
  Hide the pace line while a source is stale, as today.

### P3. A Plan gauge: are the goals funded? **S–M**

- **What.** The slot P1 frees. "Goals need €A/mo; you put away €B/mo" (B is the
  typical invest bucket, or Saving from P1). Status: Healthy if A ≤ B and no goal is
  overdue, Coping if A ≤ B but one is overdue, Vulnerable if A > B. Links to
  `/goals`.
- **Why.** CFPB's "on track to meet your financial goals". FHN's Plan pillar and its
  long-term savings indicator. YNAB puts "Current Goal" on Home.
- **Data.** `goalsFrom(data)`, which is pure over `goals` and `accounts`, both
  already in `getFinanceData`. `funding.perMonth` is already computed per goal.
- **Cost.** Microseconds, about +12 words, small effort.
- **Refuse.** With no goals, say "no goals set". That is a gap in the plan, not a
  zero, and the gauge must not count toward any total. With any goal lacking a
  funding source or withheld, the status is withheld and named. Never claim the set
  is *jointly* reachable: summing requirements against one saving rate is the
  honest version, and the caption should say so. Never treat pension contributions
  as goal funding unless the goal is funded by that account.

### P4. Debt service, not debt ÷ assets. **M**

- **What.** **Debt**: scheduled loan payments for the next month (`nextPayment` per
  loan, plus `otherLoans`) ÷ typical net income, captioned "of take-home pay". The
  remaining balance moves into the note. **No status word**, or none until the owner
  picks a threshold: the only primary line, 43%, is gross-income, US,
  mortgage-specific and since repealed. The gauge then counts as "not judged" in any
  tally.
- **Why.** CFPB defines DTI as payments over income. FHN's "manageable debt" is about
  carrying the payments, not about the balance sheet. A mortgage-holder's debt ÷
  assets mostly measures how recently they bought, and with property at cost it
  measures it badly.
- **Data.** `lib/property` `listProperties` (memoised; the planning source already
  reads it). The loan reading carries `nextPayment`, `annualRate` and `fixedUntil`.
- **Cost.** One memoised read already paid for if P2 lands. Words unchanged.
- **Refuse.** A ratio when any loan has no schedule (`schedulable` false): withhold
  it and name the loan. Any implied gross-income comparison. First, verify whether
  credit-card balances belong in liabilities; if they do, that is a net-worth `fix:`
  in its own right, separate from this gauge.

### P5. Remove "Is spending drifting?" from the home page. **S**

- **Why.** docs/concepts/design.md § 5. It is a Cashflow reading, the Saving sparkline carries the
  trend, and it pays back phone height for P2.
- **Cost.** Negative words and height. `monthlyBars` is still needed for the
  sparkline.

### P6. Free performance and correctness fixes. **S**

- Compute `analysePerformance` once. `buildOverview` should take its
  `portfolioChange` from the benchmarked call, or both should use the same options.
  By reading, the memo keys differ, so the heaviest analysis in the app runs twice.
  Measure before and after.
- Point the Pensions slice at a real route (`/networth`) until Retirement exists.

### P7. Options considered and rejected for the cockpit

- **Benchmark-relative return.** Neither framework counts it as health, docs/concepts/design.md
  moved return to Portfolio on purpose, and it invites trading on noise. It stays on
  Portfolio.
- **Financial-independence number or date (4% rule).** Bengen and Trinity are US,
  allocation-specific results, so a date would be an assumption at hero scale. A
  softer, assumption-free fact — "investable assets cover N years of living costs" —
  is defensible and cheap. It still belongs on Goals or Retirement (ROADMAP § 2.7),
  not here.
- **Net-worth trend.** There is no honest history yet (docs/concepts/design.md). The portfolio
  delta stays labelled.
- **Fee drag, credit score, insurance adequacy.** The data does not exist. Insurance
  arrives with ROADMAP § 2.11, at which point FHN's Plan pillar could gain its
  insurance half.
- **Forward dividends on home.** Already computed, but it is income detail and
  belongs on Portfolio.

### Sketch of the proposed page

```
┌ Net worth  €—,———            ▲ €—— portfolio, past year ┐
│ €—— of it invested                                       │
│ <verdict: top finding, one sentence · based on …>        │
└──────────────────────────────────────────────────────────┘
[notice, only when a source is stale: Bank X since <date> · figures stop at <month>]

┌ Financial health · a typical month, Jul–Sep ──────┐ ┌ Next 30 days ─────────────┐
│ SAVING   ✓ Healthy  │ RUNWAY   ⚠ Coping           │ │ €—— committed still to go │
│ 31%  target 20%     │ 4.2 mo  target 6            │ │ Discretionary on course   │
│ of which invested…  │ ▬▬▬▬▬▬▬▬▬▬|▭▭▭              │ │ for €—— — about typical    │
│ ~sparkline~         │ of living costs             │ │ ─────────────────────────  │
├─────────────────────┼─────────────────────────────┤ │ 14 Oct  Notice: Gym       →│
│ PLAN     ⚠ Coping   │ DEBT                        │ │ 02 Nov  Trial ends: X     →│
│ goals need €—/mo    │ 18% of take-home            │ │ Mar 27  Fixed rate ends   →│
│ you put away €—/mo  │ €—— owed · next €—— 01 Nov  │ └───────────────────────────┘
└─────────────────────┴─────────────────────────────┘ ┌ Also worth your attention ┐
                                                      │ 3 lights · N on Insights →│
                                                      └───────────────────────────┘
[Portfolio: value vs paid in — 1Y 3Y Max]
[Where the money is — composition bar]
[Getting started — collapsed]
```

Net effect: one gauge swapped for Plan, Month so far grown into Next 30 days, one
collapsed section removed. The word count should land near today's and must be
re-measured against `WORD_BUDGET`. Phone height should fall slightly.

---

## 7. Open questions for the owner

1. **Saving over 12 months or over the typical month?** Twelve months is FHN's
   window and counts the bonus. The typical month is steadier. The proposal: 12
   months when available, labelled either way. Do you agree?
2. **Should Debt carry a status at all?** There is no defensible primary threshold
   for debt service against *net* income. The options are a figure with no verdict,
   or a threshold you set as a preference, which is how savings rate already works.
3. **Does "N of 4 healthy" stay?** It reads like a FinHealth score, which this is
   not.
4. **Credit cards in net worth.** By reading, `credit` accounts reach no total. Is
   that intended, for example because cards are settled monthly?
5. **Does a fixed-rate expiry belong on home?** It is the largest dated money event
   most homeowners have, and today it appears only on the property detail page.
6. **Is the Retirement reading next?** It unlocks the long-term half of Plan and an
   honest "years of costs covered" figure.

---

## 8. Sources

Frameworks and ratios
- https://finhealthnetwork.org/wp-content/uploads/2021/11/FinHealthScoreToolkit-2021.pdf
- https://finhealthnetwork.org/tools/financial-health-score/finhealth-score-methodology/
- https://files.consumerfinance.gov/f/201501_cfpb_report_financial-well-being.pdf
- https://www.consumerfinance.gov/consumer-tools/financial-well-being/
- https://files.consumerfinance.gov/f/documents/cfpb_mem_emergency-savings-financial-security_report_2022-3.pdf
- https://www.federalreserve.gov/publications/2025-economic-well-being-of-us-households-in-2024-savings-and-investments.htm
- https://www.consumerfinance.gov/ask-cfpb/what-is-a-debt-to-income-ratio-en-1791/
- https://www.consumerfinance.gov/rules-policy/final-rules/qualified-mortgage-definition-under-truth-lending-act-regulation-z-general-qm-loan-definition/
- https://www.financialplanningassociation.org/sites/default/files/2021-04/MAR04%20Determining%20Withdrawal%20Rates%20Using%20Historical%20Data.pdf
- https://www.financialplanningassociation.org/learning/publications/journal/NOV23-revisiting-william-bengens-safemax-portfolio-withdrawal-rate-OPEN
- https://www.aaii.com/journal/199802/feature.pdf
- https://www.sec.gov/investor/alerts/ib_fees_expenses.pdf

Dashboard design
- https://www.perceptualedge.com/articles/ie/dashboard_confusion.pdf
- https://www.nngroup.com/articles/dashboards-preattentive/
- https://www.nngroup.com/articles/vanity-metrics/

Products
- https://help.copilot.money/en/articles/6045480-dashboard-tab-overview
- https://help.copilot.money/en/articles/9834331-adding-widgets
- https://www.monarch.com/features/tracking
- https://www.monarch.com/blog/customizable-dashboard-manual-transactions
- https://help.monarch.com/hc/en-us/articles/360058127551-Customizing-Your-Dashboard (UNREACHABLE)
- https://support.ynab.com/en_us/age-of-money-H1ZS84W1s
- https://support.ynab.com/en_us/spotlight-BkdHBZUokg
- https://support.ynab.com/en_us/reflect-in-ynab-B1GJsrWkj
- https://www.ynab.com/guide/stop-living-paycheck-to-paycheck
- https://www.empower.com/tools
- https://support-personalwealth.empower.com/hc/en-us/articles/201169740-Dashboard-Overview (UNREACHABLE)
- https://www.kubera.com/
- https://help.kubera.com/article/114-what-is-recap-in-kubera
- https://projectionlab.com/blog/getting-started-with-projectionlab
- https://projectionlab.com/help/plan-vs-chance-of-success
- https://support.lunchmoney.app/home/overview
- https://help.rocketmoney.com/en/articles/3117398-where-can-i-view-my-subscriptions-and-bills
- https://help.rocketmoney.com/en/articles/2185531-managing-your-bills-and-subscriptions
- https://useorigin.com/resources/blog/origin-fall-launch
- https://hilfe.finanzguru.de/de/articles/1366658
- https://hilfe.finanzguru.de/de/articles/1509506
- https://hilfe.finanzguru.de/de/articles/1346434
