"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { navItem } from "@/lib/navigation";
import { Page } from "@/components/ui/page";
import { Hero } from "@/components/ui/hero";
import { GettingStarted } from "@/components/overview/GettingStarted";
import type { Onboarding } from "@/lib/onboarding";
import { Attention, MonthSoFar } from "@/components/overview/Cockpit";
import { ScoreAside } from "@/components/overview/Health";
import { leftOverHero, MoneyFlowCords } from "@/components/overview/MoneyFlow";
import { Owned } from "@/components/overview/Owned";
import { Timeframe } from "@/components/overview/Timeframe";
import { Greeting } from "@/components/overview/Greeting";
import { WrappedNotice } from "@/components/overview/WrappedNotice";
import { choiceQuery, spanOf, type PeriodChoice } from "@/lib/overview-period";
import type { MoneyFlowWindow } from "@/lib/overview-period";
import { Section } from "@/components/ui/section";
import { MonthColumns } from "@/components/charts/MonthColumns";
import { monthsHeadline } from "@/components/charts/month-columns-model";
import { cn } from "@/lib/utils";
import type { Overview as OverviewData } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   The landing surface: what was left over, and what needs you.

   THE PAGE OPENS ON LEFT OVER (#105, ADR-0039): money in, less spent, less
   invested, over the closed months the timeframe names, a typical month of them.
   It is the money that was given no job, and the cords under it draw the
   subtraction. The financial health score sits beside it. Every figure is over
   CLOSED months (`lib/baseline.ts`), because the version before measured the month
   still running. `Left over` is `lib/selectors.ts`'s one function, the same the
   Cashflow page reads.

   FIVE QUESTIONS, IN THE ORDER A READER HAS THEM (ADR-0048), each a heading that is the
   answer and one picture that shows it:

     What is left over, and where did the rest go?    the figure and the cords
     What should I do?                                ranked by what it is worth a year
     How is this month going?                         a line against a typical month
     What am I worth?                                 two bars of one length
     Is that a trend or a bad month?                  a column for each closed month

   Two lists and a timeline left this page. Where the income comes from and where the
   day-to-day part goes are on Cashflow's Trend tab, which reads the same months; the
   commitments are what Subscriptions opens on and what Cashflow's Committed tab adds the
   rest to. AN OVERVIEW THAT REPEATS EVERY TAB IS A TABLE OF CONTENTS.

   ONE TIMEFRAME, AND EVERY LOOK-BACK CARD READS IT: the lead figure, its cords and the
   months. There is no switch of its own on any of them. What looks at now — the score, what is worth doing, the
   month in flight, what you own — stays put. A pick asks the server for that one window
   (`/internal/overview/flow`), never the whole overview.

   docs/concepts/design.md § The overview's top has the account of the arrangements before
   this one and why each went.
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

  const over = "ids" in chosen ? chosen.span : undefined;
  const span = "withheld" in chosen ? chosen : { year: view.year };
  const dim = cn("transition-opacity", pending && "opacity-50");
  const link = "text-base underline decoration-border underline-offset-4 hover:decoration-foreground";

  return (
    <Page
      hero={leftOverHero(span, data.savingsTarget, c, { over, pending })}
      /* THE SCORE BESIDE IT — #105. The page's one `h1` and its one `hero-value` are Left
         over, and the score is a second reading beside them, not a second headline. */
      aside={<ScoreAside data={data} sameWindow={flow.scoreWindow} />}
      /* THE GREETING, AND THE TIMEFRAME BESIDE IT, allowed above the figure on this route
         only (`GREETING_ROUTES`). */
      greeting={
        <Greeting name={data.greetName}
          aside={failed ? "That timeframe did not load; these figures are still the one before."
            : "ids" in chosen && chosen.open.length > 0 ? `${spanOf(chosen.open)} has not closed yet.` : undefined}>
          <Timeframe choice={choice} resolved={chosen} presets={flow.presets} closed={flow.closed}
            pending={pending} onChange={choose} />
        </Greeting>
      }
      /* WHERE THE REST WENT, over the window the greeting names. */
      figure={<MoneyFlowCords span={span} investTarget={data.savingsTarget} currency={c} pending={pending} />}
    >
      {wrappedNotice != null && <WrappedNotice year={wrappedNotice} />}

      {/* TWO THINGS ABOUT NOW, neither of which follows the timeframe. What is worth doing is
          first, because it is the list a reader acts on. The month in flight draws nothing
          while a bank is broken, and the list then has the row to itself. */}
      <div data-slot="cockpit" className="grid items-start gap-x-16 gap-y-10 sm:gap-y-16 lg:grid-flow-col lg:auto-cols-fr">
        <Attention data={data} />
        <MonthSoFar data={data} />
      </div>

      <Owned data={data} />

      <Section
        title={"ids" in chosen && view.flow.length > 1 ? monthsHeadline(view.flow) : "Month by month"}
        description={"withheld" in chosen ? `${chosen.withheld}.`
          : view.flow.length < 2 ? "One closed month, and it is the one drawn above. Pick a longer timeframe to compare it."
            : "Each column is what came in, split by where it went. Closed months only."}
        actions={<Link href="/cashflow/trend" className={link}>Trend</Link>}>
        {view.flow.length > 1 && (
          <div aria-busy={pending || undefined} className={cn("mt-2", dim)}>
            <MonthColumns months={view.flow} currency={c} />
          </div>
        )}
      </Section>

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
