"use client";
import { Fragment, useMemo, type ReactNode } from "react";
import Link from "next/link";
import { NoData } from "@/views/NoData";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { RankedBars } from "@/components/charts/RankedBars";
import { OwnedBars } from "@/components/charts/OwnedBars";
import { MonthBlocks } from "@/components/charts/MonthBlocks";
import { PartsBar, Swatch } from "@/components/charts/PartsBar";
import { OTHER_COLOR, OWNED_COLOR, TONE_TEXT } from "@/components/ui/tone";
import type { FinanceData } from "@/lib/schema";
import type { Preferences } from "@/lib/preferences";
import { formatDate, pct } from "@/lib/format";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { propertyShare, usableRows } from "@/lib/net-worth-parts";
import { cn } from "@/lib/utils";
import { Money } from "@/components/ui/money";
import { pensionConflicts } from "@/lib/pensions/conflicts";
import { ReportedPensions } from "@/components/net-worth/ReportedPensions";
import {
  accountGroups, emergencyRunway, idleCash, netWorth, STALE_PRICE_DAYS,
} from "@/lib/selectors";
import { ACCOUNT_KIND_LABEL } from "@/lib/schema";

// `ACCOUNT_KIND_LABEL` lives with the kinds themselves. This copy was missing
// `credit` and would have been missing `custody`, and a kind with no label here
// rendered as its own raw key beside "Checking" and "Brokerage".

/** "Name (€1,200), Other (R$30,000)" — each balance in its own currency, inside a marker. */
function NamedBalances({ accounts }: { accounts: { name: string; balance: number; currency: string }[] }) {
  return <>{accounts.map((a, i) => (
    <Fragment key={i}>
      {i > 0 && ", "}{a.name} (<Money n={a.balance} currency={a.currency} />)
    </Fragment>
  ))}</>;
}

/* The two hand-written tables here, set like `DataTable`: neither sorts or pages, and both
   have rows that component cannot draw (a group's heading, a swatch). */
const TH = "border-b border-border py-2 font-medium";
const TD = "border-b border-border py-2.5 align-top";
const LINK = "underline decoration-border underline-offset-4 hover:decoration-foreground";

/** At most this many names inline; the rest are counted. */
const NAMED_LIMIT = 3;

/**
 * An amount and what qualifies it, on ONE line where there is room. The note under the figure
 * made every brokerage two lines tall and the list a screen longer. The amount is first in the
 * markup, so it is read first, and stands on the column's edge.
 */
function Noted({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <span className="flex flex-col items-end gap-x-4 sm:flex-row-reverse sm:items-baseline">
      <span>{children}</span>
      {note && <span className="text-sm font-normal text-pretty text-muted-foreground">{note}</span>}
    </span>
  );
}
function NamedList({ names }: { names: string[] }) {
  const shown = names.slice(0, NAMED_LIMIT).join(", ");
  return <>{shown}{names.length > NAMED_LIMIT && ` and ${names.length - NAMED_LIMIT} more`}</>;
}

export function NetWorth({ data, equity, baselineLiving }: {
  data: FinanceData;
  /**
   * What employer equity comes to, and it is NOT in any figure on this page.
   *
   * SEPARATE FROM `data` IN THE TYPE, not merely on the screen. `netWorth(data)`
   * cannot reach this, which is what makes "equity is never in the total" a fact
   * about the code rather than a promise in a comment — the same reason there is
   * no column anywhere for a Scenario value.
   */
  equity: {
    /** The Scenario total, or null when nothing could be priced. */
    scenario: number | null;
    /** Why, when there is no figure. */
    withheld: string | null;
    grants: number;
    /** What has actually been paid out — and this IS already in the total, as cash. */
    realised: number | null;
    /** Agreed and not yet paid. Also not in the total, because it has not arrived. */
    owed: number | null;
  };
  /** Living costs (fixed + day-to-day) in a typical closed month; absent with none. */
  baselineLiving?: number;
}) {
  const currency = data?.meta.currency ?? "EUR";
  const df = useDateFormat();

  const nw = useMemo(() => (data ? netWorth(data) : null), [data]);
  /* FROM THE SERVER'S BASELINE, NOT THE NEWEST PERIOD. This picked the newest
     month, which for an importing reader is the one still running — so the
     runway below divided a whole balance by a few days of commitments.
     `lib/baseline.ts`. */
  /* LIVING COSTS, not committed spend: a runway is how long cash covers
     living, and contributions are the first thing a shock stops. */
  const committed = baselineLiving ?? 0;
  // Memoised on content: the object identity changes every render, which
  // would otherwise recompute every dependent metric on each keystroke.
  const prefsJson = JSON.stringify(data?.meta.preferences ?? {});
  const prefs = useMemo(() => JSON.parse(prefsJson) as Partial<Preferences>, [prefsJson]);
  const runway = useMemo(
    () => (data ? emergencyRunway(data, committed, prefs) : null),
    [data, committed, prefs],
  );
  const idle = useMemo(() => (data ? idleCash(data, prefs) : null), [data, prefs]);
  const groups = useMemo(
    () => accountGroups({ accounts: data?.accounts ?? [], holdings: data?.holdings ?? [] }),
    [data?.accounts, data?.holdings],
  );

  if (!data || !nw || !runway || !idle) return null;
  if (!data.accounts.length && !data.holdings.length && !data.properties.length) {
    /* THE COPY USED TO NAME THE TABLES — "add `accounts`, `holdings`, `properties`,
       `pensions` or `loans`" — which tells the reader what the schema is called and
       not one thing they can do. */
    return (
      <NoData label="Net worth" unit="accounts">
        <p>
          Net worth adds up what is owned and subtracts what is owed, so it needs at
          least one account, holding or property before it can state anything.{" "}
          <Link href="/sources/import" className="underline">Bring a statement in</Link>, or connect
          a bank or broker under <Link href="/sources/connections" className="underline">Connections</Link>.
        </p>
        <p>
          The figure above counts accounts, not money. A net worth of €0 is not shown in
          the meantime, because a zero total reads as a measurement rather than as the
          absence of one.
        </p>
      </NoData>
    );
  }

  const usable = usableRows(data, nw);
  const mine = propertyShare(data);
  const planTwice = pensionConflicts(data);
  /* THE RUNWAY'S FIGURE IS OF WHAT IS KNOWN, and the notice under the total says the same of
     the total: a liquid account with no balance is not in `liquid`, so it is named beside
     that figure too, whether or not there is a month to divide it by. */
  const notCounted = runway.unvalued.length > 0 && (
    <p className="text-base text-muted-foreground">
      {runway.unvalued.length === 1 ? "One cash account is" : `${runway.unvalued.length} cash accounts are`}
      {" "}not counted here, because no balance is known for{" "}
      {runway.unvalued.length === 1 ? "it" : "them"}: <NamedList names={runway.unvalued.map((a) => a.name)} />.
    </p>
  );

  return (
    <Page
      /* The tab the overview's hero links into, so it opens with the same
         number — Apple's continuity rule: a detail view shows more of what
         was already seen, never something different. */
      hero={
        <Hero
          label="Net worth"
          value={<Money n={nw.net} currency={currency} />}
          note={<>
            You own <Money n={nw.assets} currency={currency} />
            {nw.liabilities > 0 && <> and owe <Money n={nw.liabilities} currency={currency} /></>}.
            {/* THE OLDEST PRICE, because the total is a sum and a sum is only as current as its stalest term. */}
            {nw.oldestPriceDate && <> Investments are priced as of <Dt iso={nw.oldestPriceDate} />.</>}
            {/* NO TREND, AND THE REASON IS HERE because it is the first thing a reader looks for
                under this figure. A balance is known on the days a source gave one. */}
            {" "}There is no line over time, because balances are only known for the days a source gave one.
          </>}
        />
      }
      /* A TOTAL THAT LEFT SOMETHING OUT MUST SAY SO, beside the total.
         Excluding an account with no exchange rate is the honest choice —
         counting it at par overstates net worth, which is the bug this
         replaced — but excluding it silently understates net worth just as
         badly. The only defensible version names what is missing. */
      /* GUARDED, BECAUSE A FRAGMENT IS ALWAYS TRUTHY. `Page` renders
         `{notices && <div className="flex flex-col gap-2.5">…</div>}`, so an
         unconditional fragment put an empty flex child in the hero card on every
         render — one gap of dead space between the figure and the tiles for every
         reader with nothing to be warned about, which is most of them. */
      notices={(nw.unconvertible.length > 0 || nw.unvalued.length > 0 || nw.derived.length > 0 || planTwice.length > 0
        || nw.costFallbackPositions.length > 0 || nw.stalePositions.length > 0) && <>
        {/* THE TOTAL IS AT MARKET VALUE WHERE A PRICE EXISTS, AND AT COST WHERE IT DOES NOT.
            A mixed basis is only defensible when it says so beside the figure: a position
            held at what it cost is not worth that, and a price older than a week is not
            today's. Names are capped at three because this sits above the fold under the
            word budget; the Portfolio page lists every position. */}
        {nw.costFallbackPositions.length > 0 && (
          <Callout variant="warn">
            Held at cost, because no market price is stored: <NamedList names={nw.costFallbackPositions} />.
          </Callout>
        )}
        {nw.stalePositions.length > 0 && (
          <Callout variant="warn">
            Priced more than {STALE_PRICE_DAYS} days ago:{" "}
            <NamedList names={nw.stalePositions.map((p) => `${p.name} (${formatDate(p.asOf, df)})`)} />.
          </Callout>
        )}
        {/* THE SAME PLAN, REPORTED AND FUNDED, IS COUNTED TWICE HERE: this total adds
            both, and surfacing the conflict is the only honest answer (neither is
            dropped on a guess about which is right). */}
        {planTwice.length > 0 && (
          <Callout variant="warn">
            {planTwice.length === 1 ? "One pension plan is" : `${planTwice.length} pension plans are`}
            {" "}recorded as both a reported pension and a funded one, so Pensions may count{" "}
            {planTwice.length === 1 ? "it" : "them"} twice:{" "}
            {planTwice.map((c) => c.funded.name).join(", ")}.
          </Callout>
        )}
        {nw.unconvertible.length > 0 && (
          <Callout variant="warn">
            {nw.unconvertible.length === 1 ? "One account is" : `${nw.unconvertible.length} accounts are`}
            {" "}not in these totals, because no exchange rate is available for{" "}
            {[...new Set(nw.unconvertible.map((a) => a.currency))].join(", ")}:{" "}
            <NamedBalances accounts={nw.unconvertible} />.
          </Callout>
        )}
        {/* AN ACCOUNT NOBODY HAS A BALANCE FOR IS A GAP IN THE DATA, NOT AN EMPTY
            ACCOUNT, and it is amber because a number is MISSING from the total, the
            same as the rate case above. A bank can send no booked balance; this
            used to be summed as a zero, so the total read as complete. It is left
            out and named instead, with what the bank sent when its Connection
            recorded that (`balanceWithheld`, `lib/accounts.ts` has the same words).
            Capped at three names under the word budget: Accounts lists them all. */}
        {nw.unvalued.length > 0 && (
          <Callout variant="warn">
            {nw.unvalued.length === 1 ? "One account is" : `${nw.unvalued.length} accounts are`}
            {" "}not in these totals, because no balance is known for{" "}
            {nw.unvalued.length === 1 ? "it" : "them"}.{" "}
            {nw.unvalued.slice(0, NAMED_LIMIT).map((a) => `${a.name}: ${a.reason}`).join(" ")}
            {nw.unvalued.length > NAMED_LIMIT && ` And ${nw.unvalued.length - NAMED_LIMIT} more.`}
            {nw.unvalued.length > NAMED_LIMIT && " The list of accounts below names every one, with its reason."}
          </Callout>
        )}
        {/* AND A TOTAL THAT TOOK SOMETHING IN ON THE APP'S OWN AUTHORITY MUST SAY
            SO, which is the same rule as the one above read the other way round.
            Some sources state no balance — Trade Republic's export has no such
            column — so Khipu sums the rows instead, under the preconditions in
            `lib/balances.ts`. That is a better answer than the `0` this used to
            read, and it is Khipu's arithmetic rather than anybody's statement, so
            the figure it lands in has to name it.

            `info` RATHER THAN `warn`, and the difference is the point: nothing
            here is wrong or actionable. The amber above says a number is MISSING
            from the total; this says where a number in it came from. Making both
            amber would teach a reader that neither matters. */}
        {nw.derived.length > 0 && (
          <Callout variant="info">
            {/* "its" AND "their" ARE BOTH NEEDED, and the singular branch had
                "their" — an account is a thing, so the pronoun follows the number
                rather than being the safe one. */}
            {nw.derived.length === 1
              ? "One account's balance is worked out from its transactions"
              : `${nw.derived.length} balances are worked out from their transactions`}
            , because the source states none:{" "}
            <NamedBalances accounts={nw.derived} />.
          </Callout>
        )}
      </>}
      /* THE TWO BARS ARE THE TILES THAT WERE HERE. Liabilities and leverage were two figures
         about one length ("Owed" beside "Yours"), and liquid cash and the runway each have a
         place below where they are drawn. */
      figure={
        <OwnedBars tall legend={false} currency={currency} owned={{
          cash: nw.liquid, investments: nw.investmentsValue, property: nw.property, pension: nw.pensions, owed: nw.liabilities,
        }} />
      }
    >
      <Section title="How soon you could use it" description="The darker the colour, the longer you would wait.">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-base">
            <thead>
              <tr className="text-left text-sm text-muted-foreground">
                <th className={cn(TH, "pr-4")}>When</th>
                <th className={cn(TH, "px-4 max-sm:hidden")}>What</th>
                <th className={cn(TH, "px-4 max-sm:hidden")}>Made of</th>
                <th className={cn(TH, "px-4 text-right")}>Share</th>
                <th className={cn(TH, "pl-4 text-right")}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {usable.map((r) => (
                <tr key={r.key} data-part={r.key}>
                  <td className={cn(TD, "pr-4 font-semibold")}>
                    <span className="flex items-center gap-2"><Swatch color={OWNED_COLOR[r.key].fill} />{r.when}</span>
                    <span className="block pl-5 font-normal text-muted-foreground sm:hidden">{r.what}</span>
                  </td>
                  <td className={cn(TD, "px-4 max-sm:hidden")}>{r.what}</td>
                  <td className={cn(TD, "px-4 text-muted-foreground max-sm:hidden")}>{r.madeOf}</td>
                  <td className={cn(TD, "px-4 text-right text-muted-foreground tnum")}>{pct(r.share, 0)}</td>
                  <td className={cn(TD, "pl-4 text-right font-semibold tnum")}><Money n={r.amount} currency={currency} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {equity.grants > 0 && (
          /* OUTSIDE THE TABLE, AND THE LAYOUT IS THE ARGUMENT. A row in it would be a part of
             the total: same weight, same scale, one of the things the number above is made of.
             This sits after it with no colour and no share, the shape of a footnote because that
             is what it is.

             THE REASON IS NOT OPTIONAL. "Not counted" without "because a price nobody can
             verify, and staying employed" reads as an oversight somebody will one day helpfully
             fix. */
          <div className="flex flex-col gap-1">
            <p className="flex items-baseline justify-between gap-4 text-base">
              <span>Employer equity <span className="text-muted-foreground">not counted above</span></span>
              <span className="text-right text-muted-foreground tnum">
                {equity.scenario === null
                  ? equity.withheld ?? "no price on file"
                  : <Money n={equity.scenario} currency={currency} />}
              </span>
            </p>
            <p className="max-w-[72ch] text-base text-pretty text-muted-foreground">
              {equity.grants} grant{equity.grants === 1 ? "" : "s"} on file. Left out because the figure
              rests on a share price you supplied for a company with no market, and most of it is
              conditional on staying employed.{" "}
              {equity.realised !== null && (
                <>What it has paid so far, <Money n={equity.realised} currency={currency} />, is in the total already, as cash.{" "}</>
              )}
              {equity.owed !== null && (
                <><Money n={equity.owed} currency={currency} /> is agreed and not yet paid, so it is in neither figure.{" "}</>
              )}
              <Link href="/equity" className={LINK}>Open Employee equity</Link>
            </p>
          </div>
        )}
      </Section>

      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-2">
        {runway.months === undefined ? (
          <Section title="How long your cash would last">
            <p data-slot="runway-withheld" className="text-base text-muted-foreground">
              <Money n={runway.liquid} currency={currency} /> in cash, and no closed month of living costs
              to measure it against yet.
            </p>
            {notCounted}
          </Section>
        ) : (
          <Section
            title={`Cash covers ${runway.months.toFixed(1)} months`}
            description={<>At <Money n={committed} currency={currency} /> a month, your typical living costs.</>}
          >
            <MonthBlocks covered={runway.months} target={runway.target} />
            <p className="flex justify-between gap-4 text-base text-muted-foreground">
              <span>{runway.target} {runway.target === 1 ? "month" : "months"}, your target</span>
              {runway.ok
                ? <span><Money n={runway.liquid} currency={currency} /> in cash</span>
                : <span className={TONE_TEXT.warn}>
                    <Money n={Math.max(runway.target * committed - runway.liquid, 0)} currency={currency} /> short of it
                  </span>}
            </p>
            {notCounted}
          </Section>
        )}

        {mine && (
          <Section
            title={mine.yours <= 0
              ? `The loan is larger than ${mine.name ? `what ${mine.name} is recorded at` : "what your property is recorded at"}`
              : `${pct(mine.pct, 0)} of ${mine.name ?? "your property"} is yours`}
            description={<>
              <Money n={Math.max(mine.yours, 0)} currency={currency} /> of the <Money n={mine.value} currency={currency} />{" "}
              {mine.atCost ? "it cost" : "it is recorded at"}. The rest is borrowed.
            </>}
          >
            <PartsBar parts={[
              { key: "yours", label: "Yours", value: Math.max(mine.yours, 0), color: "var(--foreground)", on: "var(--background)" },
              { key: "owed", label: "Owed", value: mine.owed, color: OTHER_COLOR, on: "var(--on-flow-fixed)" },
            ]} />
            <p className="flex justify-between gap-4 text-base text-muted-foreground">
              <span>Yours</span><span>Owed, <Money n={mine.owed} currency={currency} /></span>
            </p>
          </Section>
        )}
      </div>

      {(idle.total > 0 || idle.unrated.length > 0) && (
        <Section
          title={idle.total > 0
            ? <><Money n={idle.total} currency={currency} /> in cash earns almost nothing</>
            : "What your cash earns is not known"}
          description={idle.total > 0
            ? <>At {pct(idle.benchmarkRate)} it would earn about <Money n={idle.forgone} currency={currency} /> more a year.</>
            : undefined}
        >
          <RankedBars
            currency={currency}
            rows={idle.accounts.map((a) => ({
              label: `${a.name}${a.institution ? ` · ${a.institutionLabel ?? a.institution}` : ""}`,
              amount: a.balance, color: OWNED_COLOR.cash.fill, meta: `at ${pct(a.interestRate ?? 0, 2)}`,
            }))}
          />
          {/* A rate nobody entered is not a rate of zero: these accounts add nothing
              to the figure above, and the reader is told why and what would change it. */}
          {idle.unrated.length > 0 && (
            <p className="max-w-[72ch] text-base text-pretty text-muted-foreground">
              Rate not set for {idle.unrated.map((a) => a.name).join(", ")} (
              <Money n={idle.unratedTotal} currency={currency} />), so not counted until you enter one.
            </p>
          )}
        </Section>
      )}

      <Section title="Accounts">
        {/* `overflow-x-auto`: the cash cell carries a positions line, and a table wider than a
            phone widens the page, which moves the fixed bottom bar (#113 review). */}
        <div className="overflow-x-auto">
        <table className="w-full border-collapse text-base">
          <thead>
            <tr className="text-left text-sm text-muted-foreground">
              <th className={cn(TH, "pr-4")}>Account</th>
              <th className={cn(TH, "px-4 max-sm:hidden")}>Institution</th>
              <th className={cn(TH, "px-4 text-right max-sm:hidden")}>Rate</th>
              <th className={cn(TH, "pl-4 text-right")}>Balance</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.kind}>
                <tr className="font-semibold">
                  <td className={cn(TD, "pt-6 pr-4")}>{ACCOUNT_KIND_LABEL[g.kind]}</td>
                  <td className={cn(TD, "max-sm:hidden")} />
                  <td className={cn(TD, "max-sm:hidden")} />
                  {/* WHAT NET WORTH COUNTS FOR THE GROUP, in the reporting currency: cash plus the positions
                      its accounts hold. A group with nothing to total withholds, with the reason, rather
                      than printing the zero the cash column alone used to give a brokerage. */}
                  <td className={cn(TD, "pt-6 pl-4 text-right tnum")}>
                    {"withheld" in g.total
                      ? <Noted note={g.total.withheld}>–</Noted>
                      : (
                        <Noted note={g.cashUnknown > 0
                          && `${g.cashUnknown === 1 ? "one account's cash" : `${g.cashUnknown} accounts' cash`} not known, so not in it`}>
                          <Money n={g.total.value} currency={currency} />
                        </Noted>
                      )}
                  </td>
                </tr>
                {g.items.map(({ account: a, positions, cashKnown }) => (
                  <tr key={a.id}>
                    <td className={cn(TD, "pr-4")}>{a.name}</td>
                    <td className={cn(TD, "px-4 text-muted-foreground max-sm:hidden")}>{a.institutionLabel ?? a.institution ?? "–"}</td>
                    <td className={cn(TD, "px-4 text-right tnum text-muted-foreground max-sm:hidden")}>
                      {a.interestRate != null ? pct(a.interestRate, 2) : "–"}
                    </td>
                    {/* A DASH, NOT A €0: the read model carries a zero for an account
                        nobody has a balance for. A dash with its reason only in a tooltip is the thing
                        AGENTS.md § "A figure that is not there says why" forbids, so the reason is on the
                        row (the notice above names only the first few; this list names every one).

                        THE CELL IS CASH, AND THE POSITIONS ARE STATED BESIDE IT, in the accounts page's
                        words: `value` is cost basis and `marketValue` is market value, so the line says
                        which basis the positions are on rather than calling a mix "market value". A
                        brokerage with no known cash but positions shows the dash for the cash and the
                        positions' value beside it; the group row above totals both. */}
                    <td className={cn(TD, "pl-4 text-right tnum")} title={a.balanceWithheld}>
                      <Noted note={(!cashKnown || positions) && <>
                        {positions && <>
                          + <Money n={positions.value} currency={currency} /> in {positions.count}{" "}
                          {positions.count === 1 ? "position" : "positions"}
                          {positions.atCost === 0 ? ", at market" : positions.atCost === positions.count ? ", at cost" : `, ${positions.atCost} at cost`}
                        </>}
                        {!cashKnown && positions && ". "}
                        {!cashKnown && a.balanceWithheld}
                      </>}>
                        {cashKnown ? <Money n={a.balance} currency={a.currency ?? currency} /> : "–"}
                      </Noted>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        </div>
      </Section>

      <ReportedPensions pensions={data.pensions} currency={currency} />
    </Page>
  );
}
