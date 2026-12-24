"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { navItem } from "@/lib/navigation";
import { Page } from "@/components/ui/page";
import { Hero } from "@/components/ui/hero";
import { GettingStarted } from "@/components/overview/GettingStarted";
import type { Onboarding } from "@/lib/onboarding";
import { Attention, MonthSoFar } from "@/components/overview/Cockpit";
import { ScoreAside } from "@/components/overview/Health";
import { leftOverHero, moneyFlowTiles } from "@/components/overview/MoneyFlow";
import { Owned } from "@/components/overview/Owned";
import { Timeframe } from "@/components/overview/Timeframe";
import { Greeting } from "@/components/overview/Greeting";
import { IncomeStreams } from "@/components/overview/IncomeStreams";
import { WrappedNotice } from "@/components/overview/WrappedNotice";
import { choiceQuery, phraseOf, spanOf, type PeriodChoice } from "@/lib/overview-period";
import type { MoneyFlowWindow } from "@/lib/overview-period";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { MonthlyFlow } from "@/components/charts/MonthlyFlow";
import { RankedBars } from "@/components/charts/RankedBars";
import { CommitmentTimeline } from "@/components/charts/CommitmentTimeline";
import { bankDataNote } from "@/lib/pillars";
import { COMMITMENT_SCOPES } from "@/lib/planning/ladder";
import { cn } from "@/lib/utils";
import type { Overview as OverviewData } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The landing surface: what was left over, and what needs you.

   THE PAGE OPENS ON LEFT OVER (#105, ADR-0039): money in, less spent, less
   invested, over the closed months the timeframe names, a typical month of them.
   It is the money that was given no job, and the three terms it is made of are the
   stat row under it, so a reader checks the subtraction by reading across. The
   financial health score sits beside it rather than above it, and a greeting
   that names the window and carries the picker comes first. Every figure is over
   CLOSED months (`lib/baseline.ts`), because the version before measured the month
   still running. `Left over` is `lib/selectors.ts`'s one function, the same the
   Cashflow Sankey reads.

   ONE TIMEFRAME, AND EVERY LOOK-BACK CARD READS IT: the lead figure and its terms,
   where the money comes from, the month by month chart and where day-to-day money
   went. There is no switch of its own on any of them. The income card used to
   carry three windows behind a switch and, under it, an equation row restating
   the card in a third shape, so a reader could not say which period a figure
   covered; both are gone. What looks ahead or at now — the score, what needs you,
   the month in flight, what you own, what is committed ahead — stays put. A pick
   asks the server for that one window (`/internal/overview/flow`), never the whole
   overview, and the income card rides the same answer.

   THE TOP WAS FIRST RE-LAID AFTER MYCFO'S DASHBOARD (October 2026), and again for
   Register (#105). docs/concepts/design.md § The overview's top has the account of
   both and the reasons.

   Three constraints shaped it.

   AN OVERVIEW THAT REPEATS EVERY TAB IS A TABLE OF CONTENTS. So no gauge
   repeats the hero, and the chart and composition below are the two that
   explain it. The page grew no section to become a cockpit.

   AND IT MUST BE NO SLOWER. The gauges read data the page already loaded; the
   only new read is the connection list, memoised with the findings that share
   it.

   AND IT MUST NOT REPEAT ITSELF EITHER. The first version printed the model's
   plan and then printed the same findings again underneath as full cards:
   "Move EUR 50,000 of idle cash" as action two, then "Cash earning nothing" as
   its own panel. Findings already covered by the plan now collapse to a single
   line acknowledging they are handled. Saying a thing twice makes the reader
   trust it less, not more.
--------------------------------------------------------------------------- */


export function Overview({
  data, onNavigate, onboarding, flow: initialFlow, wrappedNotice,
}: {
  data: OverviewData;
  /** The timeframe the page opens on, read on the server from `?period=` or `?from=&to=`. */
  flow: MoneyFlowWindow;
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
  /**
   * The Wrapped year ready to wrap, or null (#161). Not drawn on a fresh install:
   * a year with nothing imported has nothing to wrap, and getting-started is the page.
   */
  wrappedNotice?: number | null;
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

  /* THE MONTH IN FLIGHT HAS NO CARD WHILE A BANK IS BROKEN (`MonthSoFar` draws
     nothing then), so the row of three would leave a hole in its middle; it is a
     row of two instead. */
  const monthCard = !!data.soFar && !data.soFar.incompleteBecause;
  const middle = monthCard || wrappedNotice != null;
  const over = "ids" in chosen ? chosen.span : undefined;
  const span = "withheld" in chosen ? chosen : { year: view.year };

  return (
    <Page
      /* LEFT OVER IS THE HEADLINE, THE SCORE BESIDE IT — #105. The hero slot holds
         both, so the page's one `h1` and its one `hero-value` are Left over and the
         score is a second reading in the same card, not a second headline. Its three
         terms are the stat row under them. */
      hero={
        /* THE ASIDE IS 25rem AND WAS 22rem (#113 review). At 22rem the ring (140px) and the
           score's words (220px minimum) cannot sit side by side, so they stacked, the aside
           stood 340px tall beside a 100px figure, and the card was 485px with a void under
           Left over: the page measured 2.56 screens against its 2.5 budget on the strength of
           that void. At 25rem they sit in a row and the card is about 170px shorter. */
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] lg:items-start lg:gap-10">
          {leftOverHero(span, data.savingsTarget, c, { over, pending })}
          <ScoreAside data={data} />
        </div>
      }
      /* THE GREETING, AND THE TIMEFRAME BESIDE IT, above the card — the owner's
         MyCFO header, allowed on this route only (`GREETING_ROUTES`). The card
         below carries no verdict sentence and no sync notice: both are in the
         list of what needs you, where the owner found them readable. */
      greeting={
        <Greeting name={data.greetName} over={phraseOf(choice)}
          aside={failed ? "That timeframe did not load; these figures are still the one before."
            : "ids" in chosen && chosen.open.length > 0 ? `${spanOf(chosen.open)} has not closed yet.` : undefined}>
          <Timeframe choice={choice} resolved={chosen} presets={flow.presets} closed={flow.closed}
            pending={pending} onChange={choose} />
        </Greeting>
      }
      /* THE THREE TERMS OF THE LEAD FIGURE, over the window the greeting names. */
      stats={moneyFlowTiles(span, data.savingsTarget, c, { pending })}
    >
      {/* WHAT NEEDS YOU, THE MONTH IN FLIGHT AND WHAT YOU OWN, in one row under the
          lead figure: three things about now, none of which follows the timeframe.
          What needs you is first and widest, because it is the list a reader acts
          on. */}
      <div data-slot="cockpit" className={cn("grid items-start gap-5", middle ? "lg:grid-cols-3" : "lg:grid-cols-2")}>
        <Attention data={data} />
        {/* THE WRAPPED NOTICE (#161) SITS UNDER THE MONTH IN FLIGHT, in the column
            the two taller cards beside it leave empty. As a row of its own it made
            the page 2.54 screens tall on the demo household against a 2.5 ceiling;
            here it costs a wide screen no height at all. */}
        {middle && (
          <div className="flex min-w-0 flex-col gap-5">
            <MonthSoFar data={data} />
            {wrappedNotice != null && <WrappedNotice year={wrappedNotice} />}
          </div>
        )}
        <Owned data={data} />
      </div>

      {/* THE MONTH BY MONTH CHART, over the timeframe: whether the lead figure is
          a trend or a bad month. */}
      <Section title="Month by month"
        badges={<span className="text-[12px] text-muted-foreground">
          {"ids" in chosen ? `${chosen.span} · closed months` : "no closed month in this window"}
        </span>}>
        <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-50")}>
          {"ids" in chosen
            ? <MonthlyFlow months={view.flow} currency={c} />
            : <p className="text-[12.5px] text-muted-foreground">{"withheld" in chosen && chosen.withheld}.</p>}
        </div>
      </Section>

      {/* WHERE THE MONEY COMES FROM, over the same timeframe (khipu-private#420,
          #105): no window of its own, and no equation under it. */}
      <IncomeStreams view={flow.income} currency={c} pending={pending} />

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
        {/* THE TITLE NAMES ITS SCOPE (#118), AND NOTHING TRACKED IS NOT €0 COMMITTED. The
            forecast is built only from subscriptions, so with none tracked every month is 0,
            and a €0 total told the reader nothing was owed when nothing is recorded. */}
        {data.committed.some((m) => m.total > 0) && (
          <Section title={`Committed to ${COMMITMENT_SCOPES.subscriptions.phrase}, next twelve months`}
            badges={<span className="text-[12px] text-muted-foreground">
              <Money n={data.committed.reduce((n, m) => n + m.total, 0)} currency={c} />
              {data.committedLeftOut > 0 && ` · ${data.committedLeftOut} more with no exchange rate, not counted`}
              {" · "}the diamonds are notice deadlines
            </span>}>
            <CommitmentTimeline months={data.committed} pins={data.pins} currency={c} />
          </Section>
        )}
      </div>

      {/* ONBOARDING IS A SECTION, NOT A PREFACE. It opened the page — 90px of
          "Getting set up" above the reader's own figures, on every visit, for
          as long as any step stayed unticked. On an empty database it IS the
          page (see the early return above); once there is data to show, the data
          goes first and setup is a collapsed row near the bottom, which is where
          YNAB puts its editorial content and for the same reason. */}
      <GettingStarted state={onboarding} onNavigate={go} />

    </Page>
  );
}
