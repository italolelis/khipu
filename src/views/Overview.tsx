"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { navItem } from "@/lib/navigation";
import { Page } from "@/components/ui/page";
import { Hero } from "@/components/ui/hero";
import { GettingStarted } from "@/components/overview/GettingStarted";
import type { Onboarding } from "@/lib/onboarding";
import { Attention, MonthSoFar } from "@/components/overview/Cockpit";
import { ScoreHero } from "@/components/overview/Health";
import { moneyFlowTiles } from "@/components/overview/MoneyFlow";
import { Timeframe } from "@/components/overview/Timeframe";
import { Greeting } from "@/components/overview/Greeting";
import { IncomeStreams } from "@/components/overview/IncomeStreams";
import type { IncomeChoice, IncomeFlows } from "@/lib/income-flow";
import { choiceQuery, phraseOf, spanOf, type PeriodChoice } from "@/lib/overview-period";
import type { MoneyFlowWindow } from "@/lib/overview-period";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { MonthlyFlow } from "@/components/charts/MonthlyFlow";
import { RankedBars } from "@/components/charts/RankedBars";
import { Donut } from "@/components/charts/Donut";
import { CommitmentTimeline } from "@/components/charts/CommitmentTimeline";
import { slot } from "@/components/ui/tone";
import { bankDataNote } from "@/lib/pillars";
import { cn } from "@/lib/utils";
import type { Overview as OverviewData } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The landing surface: the cockpit of the reader's financial health.

   A COCKPIT IS A FEW TRUE GAUGES AND ONE WARNING LIGHT, not every instrument.
   A greeting that names the months the page reads, the score, where a month's
   income goes as four tiles that subtract to what is left, and one banner of
   cards for what needs you — a bank that stopped syncing among them. Every figure is over CLOSED months
   (`lib/baseline.ts`), because the version before measured the month still
   running.

   THE TOP WAS RE-LAID AFTER MYCFO'S DASHBOARD (October 2026), which the owner
   liked for how quickly it reads and how plainly it says what to do. Three of
   its ideas were taken: the money-flow equation (`MoneyFlow.tsx`), the
   attention banner across the page (`Attention` in `Cockpit.tsx`), and — asked
   for by the owner once the first two were built — a timeframe picker, in the
   shape of one they liked elsewhere (`ui/range-picker.tsx`). Its greeting, its fifth tile and its net-worth delta
   were not, each for a rule this app already keeps — docs/concepts/design.md § The
   overview's top, after MyCFO, has the list and the reasons.

   THE TIMEFRAME MOVES WHAT LOOKS BACK AND NOTHING ELSE: the tiles, the month by
   month chart and where day-to-day money went. The score, the verdict, what
   needs you, the month in flight, what you own and what is committed ahead are
   about now or next and stay put. A pick asks the server for that one window
   (`/internal/overview/flow`), never the whole overview.

   Three constraints shaped it.

   AN OVERVIEW THAT REPEATS EVERY TAB IS A TABLE OF CONTENTS. So no gauge
   repeats the hero, and the chart and composition below are the two that
   explain it. The page grew no section to become a cockpit.

   AND IT MUST BE NO SLOWER. The gauges read data the page already loaded; the
   only new read is the connection list, memoised with the findings that share
   it. Measured on a copy of the real database: about 0.9s before, 0.8s after.

   AND IT MUST NOT REPEAT ITSELF EITHER. The first version printed the model's
   plan and then printed the same findings again underneath as full cards:
   "Move EUR 50,000 of idle cash" as action two, then "Cash earning nothing" as
   its own panel. Findings already covered by the plan now collapse to a single
   line acknowledging they are handled. Saying a thing twice makes the reader
   trust it less, not more.
--------------------------------------------------------------------------- */


export function Overview({
  data, onNavigate, onboarding, flow: initialFlow, income, incomeChoice,
}: {
  data: OverviewData;
  /** The timeframe the page opens on, read on the server from `?period=` or `?from=&to=`. */
  flow: MoneyFlowWindow;
  /** Income by stream and the chain, all three windows, and the one the URL names (khipu-private#420). */
  income: IncomeFlows;
  incomeChoice: IncomeChoice;
  /**
   * Jump to the section that answers a finding.
   *
   * Optional and defaulted, because the sections are ROUTES now: the default
   * pushes the route rather than flipping a tab, so a recommendation that hands
   * you to Budget produces a real navigation with a real URL and a working back
   * button. Callers may still override it.
   */
  onNavigate?: (tab: string) => void;
  onboarding: Onboarding;
}) {
  const router = useRouter();
  const go = onNavigate ?? ((key: string) => router.push(navItem(key)?.href ?? "/"));
  const c = data.currency;
  /* THE CHOICE MOVES AT ONCE; THE FIGURES WHEN THEY ARRIVE. A pick asks the
     server for that one window (`/internal/overview/flow`) — queried when chosen,
     as the owner asked, and never the whole overview — and the old figures stay,
     dimmed, until the new ones land, so nothing flashes empty. A second pick
     abandons the first: only the window last chosen may be drawn. */
  const [choice, setChoice] = useState<PeriodChoice>(initialFlow.choice);
  const [flow, setFlow] = useState<MoneyFlowWindow>(initialFlow);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inflight = useRef<AbortController | null>(null);
  /* THE URL CARRIES THE CHOICE so a link opens on it, written with
     `replaceState`: a navigation would recompute the whole overview to redraw
     four tiles and two charts. Replaced rather than pushed: stepping Back through
     timeframes is not a history. */
  const writeUrl = (c: PeriodChoice) => {
    const url = new URL(window.location.href);
    for (const k of ["period", "from", "to"]) url.searchParams.delete(k);
    for (const [k, v] of Object.entries(choiceQuery(c))) url.searchParams.set(k, v);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const choose = (next: PeriodChoice) => {
    inflight.current?.abort();
    const ask = new AbortController();
    inflight.current = ask;
    setChoice(next);
    setPending(true);
    setFailed(false);
    writeUrl(next);
    fetch(`/internal/overview/flow?${new URLSearchParams(choiceQuery(next))}`, { signal: ask.signal })
      .then((r) => (r.ok ? r.json() as Promise<MoneyFlowWindow> : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((w) => { if (!ask.signal.aborted) { setFlow(w); setPending(false); } })
      .catch(() => {
        if (ask.signal.aborted) return;
        /* A WINDOW THAT DID NOT ARRIVE IS NOT DRAWN AS IF IT HAD: the choice goes
           back to the one the figures are for, and the greeting says so. */
        setChoice(flow.choice);
        writeUrl(flow.choice);
        setPending(false);
        setFailed(true);
      });
  };
  const chosen = flow.resolved;
  const view = flow.view;

  /* WITH NO TRANSACTIONS THERE IS NO DASHBOARD, only zeroes arranged to look
     like one. Showing a €0 net worth beside a savings rate of nothing invites
     a reader to believe the app has looked and found this — so on an empty
     database the getting-started card IS the page. */
  if (onboarding.empty) {
    /* AND IT IS STILL A PAGE. This branch used to return the card in a bare
       `div`, which left the app's FIRST screen — the one a new install opens on
       — as the only route with no hero and no `h1` at all. Measured: eleven
       routes put their figure at y=102 and this one had none, and the page
       contract's own test failed here in CI, which builds an empty database on
       purpose.

       THE FIGURE IS THE SETUP PROGRESS, which is the only thing true at this
       point. The objection above still stands and is not being reversed — a €0
       net worth beside a savings rate of nothing is a measurement the app has
       not made. A count of completed steps is not that: it is a fact about the
       install, the reader can check it, and it is the same argument `Stub` makes
       for showing a record count rather than a currency total. */
    return (
      <Page
        hero={
          <Hero
            label="Getting started"
            value={`${onboarding.done} of ${onboarding.total}`}
            note="steps done — Khipu cannot say anything about your money until it has some"
          />
        }
      >
        <GettingStarted state={onboarding} onNavigate={go} />
      </Page>
    );
  }

  return (
    <Page
      /* THE SCORE IS THE HEADLINE — the owner's decision, and the reason this
         page exists. Net worth is a line inside the same card: still the first
         figure a reader looks for, no longer the one the page is about. The
         score's whole working is on the page below it. */
      hero={<ScoreHero data={data} />}
      /* THE GREETING, AND THE TIMEFRAME BESIDE IT, above the score card — the
         owner's MyCFO header, allowed on this route only (`GREETING_ROUTES`).
         The score card below carries no verdict sentence and no sync notice any
         more: both are cards in the banner, where the owner found them readable. */
      greeting={
        <Greeting name={data.greetName} over={phraseOf(choice)}
          aside={failed ? "That timeframe did not load; these figures are still the one before."
            : "ids" in chosen && chosen.open.length > 0 ? `${spanOf(chosen.open)} has not closed yet.` : undefined}>
          <Timeframe choice={choice} resolved={chosen} presets={flow.presets} closed={flow.closed}
            pending={pending} onChange={choose} />
        </Greeting>
      }
      /* WHERE THE MONEY WENT, BESIDE THE SCORE: in, less spent, less invested, is
         what is left, two by two where the card had an empty half. Over the window
         the greeting names; the score itself does not follow the timeframe. */
      stats={moneyFlowTiles("withheld" in chosen ? chosen : { year: view.year }, data.savingsTarget, c, { pending })}
      statsBeside
    >
      {/* WHAT NEEDS YOU, ACROSS THE PAGE, under the money flow — where MyCFO
          puts its banner, under its tiles. It shared a row with the month in
          flight first, and since that card is absent whenever a bank has stopped
          syncing, the banner sat at two-thirds width beside a hole. */}
      <Attention data={data} />

      {/* WHERE THE MONEY COMES FROM LEADS THE SECTIONS (khipu-private#420): a reader asks where
          it comes from before where it goes. Over its own window switch, not the
          timeframe picker, whose presets are calendar spans of the money flow. */}
      <IncomeStreams flows={income} initial={incomeChoice} currency={c} />


      {/* FOUR CHARTS, EACH POINTING AT SOMETHING TO DO — and each read from
          data this request already has. The year shows whether the flow
          checks are a trend or a bad month, and the month in flight sits
          beside it as the one figure no closed month can give; what you own
          is the Spread check's subject; day-to-day is the bucket a reader can
          move this month; and the committed year ahead is the one forward look
          on the page, with the notice dates that cost money to miss. */}
      <div data-slot="cockpit" className="grid gap-5 lg:grid-cols-3">
        <Section className="lg:col-span-2" title="Month by month"
          badges={<span className="text-[12px] text-muted-foreground">
            {"ids" in chosen ? `${chosen.span} · closed months` : "no closed month in this window"}
          </span>}>
          <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-50")}>
            {"ids" in chosen
              ? <MonthlyFlow months={view.flow} currency={c} />
              : <p className="text-[12.5px] text-muted-foreground">{"withheld" in chosen && chosen.withheld}.</p>}
          </div>
        </Section>
        <div className="flex flex-col gap-5">
          <MonthSoFar data={data} />
          <Section title="What you own" badges={<span className="text-[12px] text-muted-foreground">by kind</span>}>
            <Donut stacked currency={c} centre="gross assets"
              slices={data.assets.map((a, i) => ({ label: a.label, value: a.value, color: slot(i) }))} />
          </Section>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Where day-to-day money goes"
          badges={"ids" in chosen && view.year.months > 0 && <span className="text-[12px] text-muted-foreground">
            <Money n={view.year.variable / view.year.months} currency={c} /> a month · {chosen.span}
            {view.year.uncoveredMonths ? ` · ${bankDataNote({ months: view.year.uncoveredMonths, of: view.year.ids.length })}` : ""}
          </span>}>
          <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-50")}>
            {view.dayToDay.length
              ? <RankedBars currency={c} rows={view.dayToDay.map((x) => ({ label: x.label, amount: x.amount, color: "var(--chart-3)" }))} />
              : <p className="text-[12.5px] text-muted-foreground">
                  {"withheld" in chosen ? `${chosen.withheld}.` : "No day-to-day spending in a closed month of this window."}
                </p>}
          </div>
        </Section>
        {/* NOTHING TRACKED IS NOT €0 COMMITTED. The forecast is built only from
            subscriptions, so with none tracked every month is 0, and "€0 already
            committed" told the reader nothing was owed when the truth is that
            nothing is recorded. /cashflow's CommittedAhead leaves itself out in
            the same state; so does this. */}
        {data.committed.some((m) => m.total > 0) && (
          <Section title="The next twelve months, already committed"
            badges={<span className="text-[12px] text-muted-foreground">
              <Money n={data.committed.reduce((n, m) => n + m.total, 0)} currency={c} /> · the diamonds are notice deadlines
            </span>}>
            <CommitmentTimeline months={data.committed} pins={data.pins} currency={c} />
          </Section>
        )}
      </div>

      {/* NO PORTFOLIO CHART AND NO COMPOSITION BAR HERE ANY MORE. Both were on
          this page to explain its hero, and the hero was net worth; it is now the
          health score, and net worth is one line of it that links to the page
          where both charts live in full. Kept here they were the page's longest
          two sections explaining its smallest figure. */}

      {/* ONBOARDING IS A SECTION, NOT A PREFACE. It opened the page — 90px of
          "Getting set up" above the reader's own net worth, on every visit, for
          as long as any step stayed unticked. On an empty database it IS the
          page (see the early return above); once there is data to show, the data
          goes first and setup is a collapsed row near the bottom, which is where
          YNAB puts its editorial content and for the same reason. */}
      <GettingStarted state={onboarding} onNavigate={go} />

    </Page>
  );
}
