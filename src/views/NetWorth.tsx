"use client";
import { Fragment, useMemo } from "react";
import Link from "next/link";
import { NoData } from "@/views/NoData";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Stat } from "@/components/ui/stat";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { RankedBars } from "@/components/charts/RankedBars";
import { Donut } from "@/components/charts/Donut";
import type { FinanceData } from "@/lib/schema";
import type { Preferences } from "@/lib/preferences";
import { money, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { pensionConflicts } from "@/lib/goals/provision";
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

/** At most this many names inline; the rest are counted. */
const NAMED_LIMIT = 3;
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

  const composition = [
    { label: "Liquid cash", amount: nw.liquid, color: "var(--chart-1)" },
    { label: "Investments", amount: nw.investmentsValue, color: "var(--chart-2)" },
    { label: "Property", amount: nw.property, color: "var(--chart-3)" },
    { label: "Pensions", amount: nw.pensions, color: "var(--chart-4)" },
  ].filter((r) => r.amount > 0);

  const planTwice = pensionConflicts(data);
  const unknownSchedules = data.properties.filter(
    (p) => p.paymentScheduleUnknown && p.valueBasis === "cost" && p.baseValue !== null,
  );
  const runwayPct = runway.months === undefined ? 0 : Math.min((runway.months / runway.target) * 100, 100);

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
            <Money n={nw.assets} currency={currency} /> of assets, less <Money n={nw.liabilities} currency={currency} /> owed
            {/* THE OLDEST PRICE, because the total is a sum and a sum is only as current as its stalest term. */}
            {nw.oldestPriceDate && <>, investments priced as of {nw.oldestPriceDate}</>}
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
      notices={(nw.unconvertible.length > 0 || nw.unvalued.length > 0 || nw.derived.length > 0 || planTwice.length > 0 || unknownSchedules.length > 0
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
            <NamedList names={nw.stalePositions.map((p) => `${p.name} (${p.asOf})`)} />.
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
        {unknownSchedules.length > 0 && (
          <Callout variant="warn">
            <NamedList names={unknownSchedules.map((p) => p.name)} />: full contract price counted; payment schedule unknown.
          </Callout>
        )}
      </>}
      /* FOUR, AND GROSS ASSETS IS THE ONE THAT WENT. Five tiles drew as
         three-then-two, which reads as two grids that failed to line up. It was
         also the least useful of the five: the hero's own note already says
         "€X of assets, less €Y owed", so the tile repeated a number from four
         lines above it. See the page contract in docs/concepts/design.md. */
      stats={<>
        <Stat label="Liabilities" value={<Money n={nw.liabilities} currency={currency} />} tone="neg" />
        <Stat
          label="Leverage" value={pct(nw.leverageRatio)}
          tone={nw.leverageRatio > 60 ? "warn" : "default"}
          note="debt ÷ gross assets"
        />
        <Stat label="Liquid cash" value={<Money n={nw.liquid} currency={currency} />} accent="var(--chart-1)" />
        {runway.months === undefined
          ? <Stat label="Emergency runway"
              withheld="no closed month of living costs to measure it against yet" />
          : <Stat
              label="Emergency runway" value={`${runway.months.toFixed(1)} mo`}
              tone={runway.ok ? "pos" : "warn"}
              note={`target ${runway.target} mo of living costs`
                + (runway.unvalued.length ? ` · ${runway.unvalued.length} account${runway.unvalued.length === 1 ? "" : "s"} not counted` : "")}
            />}
      </>}
    >
      <div className="grid gap-5 lg:grid-cols-2">
        <Section
          title="What the assets are"
          description={<>Gross, before <Money n={nw.liabilities} currency={currency} /> of debt.</>}
        >
          {/* A DONUT HERE, A BAR ON THE OVERVIEW. The same four parts are the
              overview's first chart, where comparing them is the point and a
              length is the honest mark; here they are the shape of the total
              this page is about, with every figure in the legend beside it.
              docs/concepts/design.md § 6 records where each belongs. */}
          <Donut
            slices={composition.map((r) => ({ label: r.label, value: r.amount, color: r.color }))}
            currency={currency} centre="gross assets"
          />

          {equity.grants > 0 && (
            /* ---------------------------------------------------------------
                OUTSIDE THE BARS, AND THE LAYOUT IS THE ARGUMENT.

                A row inside `RankedBars` would be a category of the total — same
                weight, same scale, one of the things the number above is made
                of. This sits after them, above a rule, with no bar and no
                colour: it is the same shape as a footnote because that is what
                it is.

                THE REASON IS NOT OPTIONAL. "Not counted" without "because a
                price nobody can verify, and staying employed" reads as an
                oversight somebody will one day helpfully fix.
            --------------------------------------------------------------- */
            <div className="flex flex-col gap-1.5 border-t border-dashed border-border pt-3">
              <div className="flex items-baseline justify-between gap-4 text-[12.5px]">
                <span className="text-muted-foreground">
                  Employer equity
                  <span className="ml-1.5 opacity-70">not counted above</span>
                </span>
                <span className="tnum text-muted-foreground">
                  {equity.scenario === null
                    ? equity.withheld ?? "no price on file"
                    : <Money n={equity.scenario} currency={currency} />}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                {equity.grants} grant{equity.grants === 1 ? "" : "s"} on file. Left out on
                purpose: the figure rests on a share price you supplied for a company with
                no market, and most of it is conditional on staying employed.{" "}
                {equity.realised !== null && (
                  <>
                    What it has actually paid — <Money n={equity.realised} currency={currency} /> — IS in
                    the total already, as cash in your accounts.{" "}
                  </>
                )}
                {equity.owed !== null && (
                  <>
                    <Money n={equity.owed} currency={currency} /> is agreed and not yet paid, so it is not
                    in either figure.{" "}
                  </>
                )}
                <Link href="/equity" className="underline hover:text-foreground">
                  Open Equity
                </Link>
              </p>
            </div>
          )}
        </Section>

        <Section
          title="Emergency fund"
          description={<>Liquid cash measured against <Money n={committed} currency={currency} />/mo of living costs, in a typical recent month.</>}
        >
          <div className="relative h-6 overflow-hidden rounded-md bg-surface-2">
            <div
              className="h-6 rounded-r-md transition-[width]"
              style={{ width: `${runwayPct}%`, background: runway.ok ? "var(--pos)" : "var(--chart-4)" }}
            />
          </div>
          <div className="flex items-start gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
            {runway.ok ? (
              <CheckCircle2 className="mt-px size-4 shrink-0 text-[var(--pos)]" aria-hidden />
            ) : (
              <AlertTriangle className="mt-px size-4 shrink-0 text-[var(--chart-4)]" aria-hidden />
            )}
            {runway.months === undefined ? (
              <span>
                <Money n={runway.liquid} currency={currency} /> liquid, and no closed month of living costs
                to measure it against yet.
              </span>
            ) : (
            <span>
              <Money n={runway.liquid} currency={currency} /> liquid covers{" "}
              <strong className="text-foreground">{runway.months.toFixed(1)} months</strong>.{" "}
              {runway.ok
                ? `Above the ${runway.target}-month target.`
                : <>
                    Below the {runway.target}-month target — a gap of{" "}
                    <Money n={Math.max(runway.target * committed - runway.liquid, 0)} currency={currency} />.
                  </>}
            </span>
            )}
          </div>
          {/* THE RUNWAY'S FIGURE IS OF WHAT IS KNOWN, and the net-worth notice above says the same of the total:
              a liquid account with no balance is not in `liquid`, so it is named here too. */}
          {runway.unvalued.length > 0 && (
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {runway.unvalued.length === 1 ? "One liquid account is" : `${runway.unvalued.length} liquid accounts are`}
              {" "}not counted in the runway, because no balance is known for{" "}
              {runway.unvalued.length === 1 ? "it" : "them"}: <NamedList names={runway.unvalued.map((a) => a.name)} />.
            </p>
          )}
        </Section>
      </div>

      {(idle.total > 0 || idle.unrated.length > 0) && (
        <Section
          title="Idle cash"
          description={<>Liquid accounts yielding under {idle.threshold}%, against a {pct(idle.benchmarkRate)} benchmark.</>}
        >
          {idle.total > 0 && (
            <div className="text-[13px] leading-relaxed text-muted-foreground">
              <strong className="text-foreground"><Money n={idle.total} currency={currency} /></strong> is earning
              close to nothing, giving up roughly{" "}
              <strong className="text-[var(--neg)]"><Money n={idle.forgone} currency={currency} />/year</strong>.
            </div>
          )}
          {/* A rate nobody entered is not a rate of zero: these accounts add nothing
              to the figure above, and the reader is told why and what would change it. */}
          {idle.unrated.length > 0 && (
            <div className="text-[13px] leading-relaxed text-muted-foreground">
              Rate not set for {idle.unrated.map((a) => a.name).join(", ")} (
              <Money n={idle.unratedTotal} currency={currency} />) — not counted until you enter one.
            </div>
          )}
          <RankedBars
            currency={currency}
            rows={idle.accounts.map((a) => ({
              label: `${a.name}${a.institution ? ` · ${a.institution}` : ""}`,
              amount: a.balance,
              color: "var(--chart-4)",
              // The chart's own label — drawn by the chart, outside privacy mode (khipu-private#369).
              meta: `${a.name} — ${money(a.balance, currency)} at ${pct(a.interestRate ?? 0)}`,
            }))}
          />
        </Section>
      )}

      <Section
        title="Accounts"
      >
        {/* `overflow-x-auto`: the cash cell carries a positions line, and a table wider than a
            phone widens the page, which moves the fixed bottom bar (#113 review). */}
        <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12.5px]">
          <thead>
            <tr className="text-[11.5px] font-medium text-muted-foreground">
              <th className="border-b border-border px-2.5 py-2 text-left">Account</th>
              <th className="border-b border-border px-2.5 py-2 text-left">Institution</th>
              <th className="border-b border-border px-2.5 py-2 text-right">Rate</th>
              <th className="border-b border-border px-2.5 py-2 text-right">Cash balance</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.kind}>
                <tr className="bg-surface-2 font-bold">
                  <td className="border-b border-border px-2.5 py-2">{ACCOUNT_KIND_LABEL[g.kind]}</td>
                  <td className="border-b border-border px-2.5 py-2" />
                  <td className="border-b border-border px-2.5 py-2" />
                  {/* WHAT NET WORTH COUNTS FOR THE GROUP, in the reporting currency: cash plus the positions
                      its accounts hold. A group with nothing to total withholds, with the reason, rather
                      than printing the zero the cash column alone used to give a brokerage. */}
                  <td className="border-b border-border px-2.5 py-2 text-right tnum">
                    {"withheld" in g.total
                      ? <>—<span className="mt-0.5 block text-[10.5px] font-normal leading-snug text-muted-foreground">{g.total.withheld}</span></>
                      : <>
                          <Money n={g.total.value} currency={currency} />
                          {g.cashUnknown > 0 && (
                            <span className="mt-0.5 block text-[10.5px] font-normal leading-snug text-muted-foreground">
                              {g.cashUnknown === 1 ? "one account's cash" : `${g.cashUnknown} accounts' cash`} not known, so not in it
                            </span>
                          )}
                        </>}
                  </td>
                </tr>
                {g.items.map(({ account: a, positions, cashKnown }) => (
                  <tr key={a.id}>
                    <td className="border-b border-border py-2 pr-2.5 pl-6">{a.name}</td>
                    <td className="border-b border-border px-2.5 py-2 text-muted-foreground">{a.institution ?? "—"}</td>
                    <td className="border-b border-border px-2.5 py-2 text-right tnum text-muted-foreground">
                      {a.interestRate != null ? pct(a.interestRate, 2) : "—"}
                    </td>
                    {/* A DASH, NOT A €0: the read model carries a zero for an account
                        nobody has a balance for. A dash with its reason only in a tooltip is the thing
                        AGENTS.md § "A figure that is not there says why" forbids, so the reason is on the
                        row (the notice above names only the first few; this list names every one).

                        THE CELL IS CASH, AND THE POSITIONS ARE STATED BESIDE IT, in the accounts page's
                        words: `value` is cost basis and `marketValue` is market value, so the line says
                        which basis the positions are on rather than calling a mix "market value". A
                        brokerage with no known cash but positions shows the dash for the cash and the
                        positions' value under it; the group row above totals both. */}
                    <td className="border-b border-border px-2.5 py-2 text-right tnum" title={a.balanceWithheld}>
                      {!cashKnown
                        ? <>—<span className="mt-0.5 block text-[10.5px] font-normal leading-snug text-muted-foreground">{a.balanceWithheld}</span></>
                        : <Money n={a.balance} currency={a.currency ?? currency} />}
                      {positions && (
                        <span className="mt-0.5 block text-[10.5px] font-normal leading-snug text-muted-foreground">
                          + <Money n={positions.value} currency={currency} /> in {positions.count}{" "}
                          {positions.count === 1 ? "position" : "positions"}
                          {positions.atCost === 0 ? ", at market" : positions.atCost === positions.count ? ", at cost" : `, ${positions.atCost} at cost`}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        </div>
      </Section>
    </Page>
  );
}
