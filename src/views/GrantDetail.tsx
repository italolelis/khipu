"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Banknote, CalendarClock, Pencil, Sigma } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Empty, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { GrantDialog } from "@/components/equity/GrantDialog";
import { LiquidationDialog } from "@/components/equity/LiquidationDialog";
import { VestingTimeline } from "@/components/equity/VestingTimeline";
import { ScenarioCurve } from "@/components/equity/ScenarioCurve";
import { WhatIfPrice } from "@/components/equity/WhatIfPrice";
import { FinancingNews } from "@/components/equity/FinancingNews";
import { PriceDialog } from "@/components/equity/PriceDialog";
import { stalenessOf } from "@/lib/equity-news";
import { elapsedLabel, pct, unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import {
  VESTING_LABELS, instrumentLabel, isPaid, liquidatedUnits, ownershipOf, priceSourceLabel, scenarioOf,
  stateLabel, vestingOf, type Assumption, type Tranche,
} from "@/lib/equity";
import type { EmployerRow } from "@/lib/equity-records";
import type { LinkCandidate, ScenarioRow } from "@/lib/equity-present";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   ONE GRANT, ON ONE PAGE.

   THE LIST AGGREGATES AND THAT IS WHAT MADE IT HARD TO READ. A hero summing a
   grant that is 20% vested with one that is at the money and 0% vested produces a
   figure describing neither — and the two things a reader actually wants, "how
   far through am I" and "what would it be worth", were on two different readings
   of a section rather than beside each other.

   A GRANT IS A RECORD, LIKE A PROPERTY. `/property/12` has been the answer to
   exactly this shape since long before Equity existed: the list is for choosing,
   the record is for reading. This is that, and it takes no new mechanism.

   AND IT KEEPS EVERY RULE THE SECTION IS BUILT ON. The euro figure is a Scenario
   value with the assumption and its date printed under it; the unvested count
   says "if you stay"; a payout is money that arrived and sits apart from the
   conditional figure; and none of it is in net worth. What changed is the layout,
   not what the app is willing to claim.
--------------------------------------------------------------------------- */

export function GrantDetail({ data, currencies }: {
  data: {
    row: ScenarioRow;
    employer: EmployerRow;
    baseCurrency: string;
    asOf: string;
    employers: EmployerRow[];
    candidates: LinkCandidate[];
    aiConnected: boolean;
    /** How old a price may be before it is called old. A preference. */
    priceAgeDays: number;
  };
  /** What the three dialogs' currency pickers offer. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
}) {
  const { row, employer, baseCurrency, asOf } = data;
  const grant = row.grant;
  const v = vestingOf(grant, asOf);

  /* THE WHAT-IF LIVES HERE AND NOWHERE ELSE. khipu-private#46's story 32: try several and have
     none of them saved. It is component state, so it dies with the page — there
     is no action to persist it with and deliberately no column to persist it to. */
  const [whatIf, setWhatIf] = useState<Assumption | null>(null);
  /* A VALUATION AN ARTICLE STATED, HELD UNTIL THE READER DECIDES. It opens the
     price form filled in and is gone if they close it — khipu-private#52's Suggested term,
     which persists only on confirmation. Nothing here writes a price. */
  const [offeredPrice, setOfferedPrice] =
    useState<{ valuation: number; currency: string; on: string } | null>(null);
  const assumption = whatIf ?? employer.assumption;
  const scenario = whatIf ? scenarioOf(grant, whatIf, asOf) : row.scenario;

  const [editing, setEditing] = useState(false);
  const [payouts, setPayouts] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const refresh = useRefresh();

  const announce = (message: string) => { setFlash(message); refresh(); };
  const own = ownershipOf(grant.units, employer.assumption?.fullyDilutedShares);
  /* AGAINST THE PRICE ON FILE, NEVER THE WHAT-IF. A figure the reader typed one
     second ago cannot be stale, and warning them that it is would be the card
     arguing with itself — the same mistake the "If you stay" description made
     before it learned to follow the price it was actually drawn at. */
  const priceStale = stalenessOf(
    employer.assumption, employer.news.events, asOf, data.priceAgeDays,
  );
  /* PAID AND OWED, COUNTED APART, because they are not the same money. An
     acquisition routinely settles part now and the rest months later; one figure
     covering both tells the reader they have money they cannot spend. */
  const realised = grant.liquidations
    .filter(isPaid).reduce((n, l) => n + (l.amount ?? 0), 0);
  /* THE GROSS, BECAUSE THAT IS ALL AN UNPAID PAYOUT HAS. What lands will be less,
     by an amount that depends on a payslip this app has never seen. */
  const owed = grant.liquidations
    .filter((l) => !isPaid(l)).reduce((n, l) => n + (l.gross ?? l.amount ?? 0), 0);
  /* OBSERVED, NEVER COMPUTED. Two figures the reader gave, subtracted. Not a tax
     rate, and never applied to anything — khipu-private#46 forbids a tax figure at payout and
     this is the difference between a letter and a bank statement. */
  const withheld = grant.liquidations
    .filter((l) => isPaid(l) && l.gross !== null && l.amount !== null)
    .reduce((n, l) => n + Math.max(0, l.gross! - l.amount!), 0);
  const owedNext = grant.liquidations
    .filter((l) => !isPaid(l) && l.dueOn)
    .map((l) => l.dueOn!).sort()[0] ?? null;

  return (
    <>
      <Page
        hero={
          <Hero
            label={scenario.value === null ? grant.employer : "Scenario value"}
            {...(scenario.value === null
              ? { withheld: scenario.withheld ?? "nothing to compute this from yet" }
              : {
                /* THE WHAT-IF IS NOT CONVERTED, because the rate to convert it at
                   would be the real assumption's date and the figure is not the
                   real assumption. Shown in the grant's own money instead, which
                   is the currency the reader typed a price in. */
                value: whatIf
                  ? <Money n={scenario.value} currency={scenario.currency} />
                  : <Money n={row.baseValue ?? scenario.value}
                    currency={row.baseValue == null ? scenario.currency : baseCurrency} />,
                /* THE ASSUMPTION UNDER THE FIGURE, always. This is the number a
                   reader would screenshot, and the guess it rests on has to be in
                   the same glance. */
                /* MARKUP, NOT A TEMPLATE LITERAL, so the price's date goes
                   through `Dt` — as a string it printed "as at 2026-03-31"
                   whatever format the reader had chosen. Found by the raw-date
                   check `pageContract` runs on every view. */
                note: assumption
                  ? <>
                    {unitCount(v.held ?? 0)} vested units · IF a share were worth{" "}
                    <Money n={assumption.sharePrice} currency={assumption.currency} decimals />
                    {whatIf
                      ? " — YOUR WHAT-IF, not on file and not saved."
                      : <>, {priceSourceLabel(assumption.source).toLowerCase()} as at{" "}
                        <Dt iso={assumption.on} />.</>}
                    {" "}Not part of net worth.
                  </>
                  : "Not part of net worth.",
              })}
          >
            {/* THE IDENTITY BESIDE THE FIGURE, NOT UNDER IT IN A CALLOUT. It was
                in one, which is the wrong primitive twice over: a Callout is for a
                caveat that qualifies the figure, and this is a breadcrumb and a
                subtitle. `Hero`'s children are for "anything that belongs beside
                the figure", which is exactly what whose-grant-is-this is. */}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
              <Link href="/equity" className="text-muted-foreground hover:underline">
                <ArrowLeft className="mr-1 inline size-3" />
                Equity
              </Link>
              <span className="text-muted-foreground">·</span>
              <span className="font-medium">{grant.employer}</span>
              <span className="text-muted-foreground">
                {instrumentLabel(grant.kind)} · {unitCount(grant.units)} units ·{" "}
                <Dt iso={grant.grantedOn} />
              </span>
              {grant.state !== "live" && (
                <Badge variant="outline">
                  {stateLabel(grant.state)}
                  {grant.stateReason ? ` — ${grant.stateReason}` : ""}
                </Badge>
              )}
              <Button size="xs" variant="secondary" onClick={() => setEditing(true)}>
                <Pencil className="size-3" />
                Terms
              </Button>
            </span>
          </Hero>
        }
        notices={
          <>
            {flash && <Callout variant="info">{flash}</Callout>}
            {/* DIRECTLY UNDER THE FIGURE IT QUALIFIES, which is what this slot is
                for. A price that predates a funding round cannot account for it,
                and the reader has to meet that where the Scenario value is — not
                further down beside the card that found it. The notice says WHICH
                assumption and HOW OLD, because "may be stale" with no date is
                interesting rather than actionable. */}
            {priceStale?.stale && employer.assumption && (
              <Callout variant="warn">
                {priceStale.event ? (
                  <>
                    {grant.employer} announced {priceStale.event.event} on{" "}
                    <Dt iso={priceStale.event.on} /> — the price this page is figured
                    from is from <Dt iso={employer.assumption.on} />
                    {", "}{elapsedLabel(employer.assumption.on, asOf)} old, so it cannot account
                    for it. Nothing here has been changed; the share count is yours
                    to revise.
                  </>
                ) : (
                  <>
                    The price this page is figured from is from{" "}
                    <Dt iso={employer.assumption.on} /> — {elapsedLabel(employer.assumption.on, asOf)}{" "}
                    old. Nothing refreshes it and nothing can, so every figure below
                    is as current as that date.
                  </>
                )}
              </Callout>
            )}
          </>
        }
        /* THE ONE ASSIST SLOT, WHICH IS WHERE AI GOES AND NOT A CHOICE. AGENTS.md:
           "AI is `Assist`, once per page, below the numbers." `Page` puts it after
           the hero and the stats and there is no prop that would let this page put
           it anywhere else — which is the point, because this is the only control
           in the section that reaches off the machine. */
        assist={
          <FinancingNews
            employerId={employer.id}
            employer={grant.employer}
            news={employer.news}
            priceOn={employer.assumption?.on ?? null}
            connected={data.aiConnected}
            onUse={setOfferedPrice}
          />
        }
        stats={
          <>
            <Stat
              label={VESTING_LABELS.vested}
              {...(v.vested == null
                ? { withheld: "no vesting schedule on file" }
                : {
                  value: `${unitCount(v.held ?? 0)} units`,
                  note: v.proportion == null ? undefined : `${Math.round(v.proportion)}% of the grant`,
                })}
            />
            <Stat
              label={VESTING_LABELS.unvested}
              {...(v.unvested == null
                ? { withheld: "the same schedule says this" }
                : {
                  value: `${unitCount(v.unvested)} units`,
                  note: "conditional on staying employed",
                })}
            />
            {own == null ? (
              <Stat
                label="Of the company"
                /* SHORT ENOUGH TO FIT THE TILE. The first version ran past the
                   edge and was clipped mid-word — a withheld reason nobody can
                   read is the dash it was written to replace. */
                withheld="needs a fully-diluted share count"
              />
            ) : (
              <Stat label="Of the company" value={pct(own, 3)} note="derived from the share count" />
            )}
          </>
        }
      >
        <Section
          title="Vesting"
          icon={CalendarClock}
          description="The axis is time; the bar is what has vested. The gap between the bar and today is the cliff."
        >
          <VestingTimeline grant={grant} asOf={asOf} />
        </Section>

        <Section
          title="If you stay"
          icon={Sigma}
          /* THE DESCRIPTION FOLLOWS THE PRICE, and the first version did not: it
             said "at the price on file" and "nothing here assumes the company
             grows" while a 4× what-if was driving every figure in the card. The
             card asserted the opposite of what it was showing, which is precisely
             the failure this section is built to prevent. */
          description={whatIf
            ? "Every unit, vested or not, at YOUR what-if price. Two guesses at once: that the share is worth what you typed, and that you stay."
            : "Every unit, vested or not, at the price on file. The second assumption — that you stay — is why this is apart from the figure above."}
          actions={<WhatIfPrice
            current={employer.assumption}
            currency={grant.currency}
            onChange={setWhatIf}
          />}
        >
          {scenario.ifYouStay == null ? (
            <Stat
              label="By the end of vesting"
              withheld={scenario.withheld ?? "needs a share price and a vesting schedule"}
            />
          ) : (
            <Stat
              label="By the end of vesting"
              value={<Money n={scenario.ifYouStay} currency={scenario.currency} />}
              /* THE COMPARABLE'S FOURTH TILE, MINUS ITS GROWTH GUESS. Its
                 "estimated value by end of vesting" implies a share price 4.25×
                 the one on file, applied silently. This is the same count of
                 units at the same price the rest of the page uses, and the
                 difference between the two numbers IS somebody's growth model. */
              /* THE COUNT IS WHAT THE FIGURE WAS COMPUTED OVER, not the grant's
                 total — those differ the moment anything is liquidated, and two
                 numbers labelled "all N units" on one card is the failure this
                 section has now made four times. */
              note={`${unitCount(Math.max(0, grant.units - liquidatedUnits(grant)))} units still held`
                + (whatIf
                  ? " · at your what-if price, which is not on file"
                  : " · nothing here assumes the company grows")}
            />
          )}
          <ScenarioCurve
            grant={grant}
            assumption={assumption}
            asOf={asOf}
            baseCurrency={baseCurrency}
          />
        </Section>

        {v.tranches.length > 0 && (
          <Section
            title="The schedule"
            description={v.source === "stated"
              ? "Typed by hand, because the plan does not fit a cliff and a period."
              : "Worked out from the terms on the grant. Nothing here is stored."}
            badges={<Badge>{v.tranches.length} tranches</Badge>}
            collapsible
            defaultOpen={false}
          >
            <DataTable
              rows={v.tranches}
              rowKey={(t: Tranche) => t.vestsOn}
              pageSize={25}
              columns={[
                {
                  key: "vestsOn",
                  header: "Vests on",
                  sort: (t: Tranche) => t.vestsOn,
                  render: (t: Tranche) => <Dt iso={t.vestsOn} />,
                },
                {
                  key: "state",
                  header: "",
                  render: (t: Tranche) => (t.vestsOn <= asOf
                    ? <Badge>vested</Badge>
                    : <span className="text-[12px] text-muted-foreground">{VESTING_LABELS.condition}</span>),
                },
                {
                  key: "units",
                  header: "Units",
                  align: "right",
                  sort: (t: Tranche) => t.units,
                  render: (t: Tranche) => <span className="tnum">{unitCount(t.units)}</span>,
                  total: (ts: Tranche[]) => (
                    <span className="tnum">{unitCount(ts.reduce((n, t) => n + t.units, 0))}</span>
                  ),
                },
              ]}
            />
          </Section>
        )}

        <Section
          title="What it has actually paid"
          icon={Banknote}
          description="Money that arrived, and money agreed but not yet paid. Kept apart, because one is a bank balance and the other is a promise with a date on it."
          actions={
            <Button size="sm" variant="secondary" onClick={() => setPayouts(true)}>
              {grant.liquidations.length ? "Edit payouts" : "Record a payout"}
            </Button>
          }
        >
          {grant.liquidations.length === 0 ? (
            <Empty>Nothing paid out yet.</Empty>
          ) : (
            <>
              <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2">
                <span className="flex flex-col gap-1">
                  <span className="font-display text-[26px] leading-none tnum">
                    <Money n={realised} currency={grant.currency} />
                  </span>
                  <span className="text-[11.5px] uppercase tracking-wide text-muted-foreground">
                    arrived
                  </span>
                </span>
                {owed > 0 && (
                  /* NEVER SUMMED WITH THE FIGURE BESIDE IT, and drawn as its own
                     figure rather than a note under that one. A promise and a
                     bank balance render alike the moment they share a total. */
                  <span className="flex flex-col gap-1">
                    <span className="font-display text-[26px] leading-none tnum text-muted-foreground">
                      <Money n={owed} currency={grant.currency} />
                    </span>
                    <span className="text-[11.5px] uppercase tracking-wide text-muted-foreground">
                      agreed, not yet paid
                      {owedNext && <> · due <Dt iso={owedNext} /></>}
                    </span>
                  </span>
                )}
              </div>
              <DataTable
                rows={grant.liquidations}
                rowKey={(l) => String(l.id)}
                pageSize={25}
                columns={[
                  {
                    key: "receivedOn",
                    header: "Date",
                    /* SORTED ON WHICHEVER DATE THE ROW HAS. An owed payout has no
                       received date, and sorting on a null puts a June payment
                       above an October one that already happened. */
                    sort: (l) => l.receivedOn ?? l.dueOn ?? "",
                    render: (l) => (l.receivedOn
                      ? <Dt iso={l.receivedOn} />
                      : (
                        /* AND IT SAYS WHICH KIND OF DATE IT IS. A bare date in a
                           column headed "Received" would report money that has
                           not arrived as money that has. */
                        <span className="text-muted-foreground">
                          {l.dueOn ? <>due <Dt iso={l.dueOn} /></> : "no date"}
                        </span>
                      )),
                  },
                  {
                    key: "units",
                    header: "Units",
                    align: "right",
                    render: (l) => <span className="tnum">{unitCount(l.units)}</span>,
                  },
                  {
                    key: "amount",
                    header: "Amount",
                    align: "right",
                    render: (l) => (
                      <span className="tnum">
                        {/* THE NET WHERE IT LANDED, THE GROSS WHERE IT HAS NOT.
                            One column, two facts, and the header cannot say both
                            — so the row says which it is showing rather than
                            printing a gross under a heading a reader will read as
                            money they got. */}
                        {l.amount !== null
                          ? <Money n={l.amount} currency={l.currency} />
                          : l.gross !== null
                            ? <span className="text-muted-foreground">
                              <Money n={l.gross} currency={l.currency} /> gross
                            </span>
                            : <span className="text-muted-foreground">—</span>}
                      </span>
                    ),
                  },
                  {
                    key: "traced",
                    header: "",
                    secondary: true,
                    /* TRACED OR THE READER'S WORD, on every row. The figure above
                       is only as good as this. */
                    render: (l) => (
                      <span className="text-[11.5px] text-muted-foreground">
                        {l.transactionId != null ? "traced to a deposit" : "no deposit linked"}
                      </span>
                    ),
                  },
                ]}
              />
            </>
          )}
        </Section>

        <Section
          title="The terms"
          icon={Sigma}
          description="What the plan states, as recorded. Nothing here is derived."
        >
          <dl className="grid gap-x-8 gap-y-3 text-[13px] sm:grid-cols-2">
            {[
              ["Instrument", instrumentLabel(grant.kind)],
              ["Units", unitCount(grant.units)],
              ["Granted", <Dt key="g" iso={grant.grantedOn} />],
              ["Currency", grant.currency],
              ["Strike", grant.strike == null
                ? "none stated"
                : <Money key="s" n={grant.strike} currency={grant.currency} decimals />],
              ["Hurdle", grant.hurdle == null
                ? "none stated"
                : <Money key="h" n={grant.hurdle} currency={grant.currency} decimals />],
              ["Share price on file", employer.assumption
                ? <>
                  <Money n={employer.assumption.sharePrice} currency={employer.assumption.currency} decimals />
                  {" · "}{priceSourceLabel(employer.assumption.source).toLowerCase()}
                  {" · "}<Dt key="p" iso={employer.assumption.on} />
                </>
                : "none — nothing prices a private company"],
              ["What became of it", stateLabel(grant.state)],
            ].map(([label, value]) => (
              <div key={String(label)} className="flex justify-between gap-4 border-b border-border pb-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-right">{value}</dd>
              </div>
            ))}
          </dl>
          {grant.note && (
            <p className="text-[12.5px] text-muted-foreground">{grant.note}</p>
          )}
        </Section>

      </Page>

      {offeredPrice && (
        <PriceDialog
          employer={employer}
          prefill={{ ...offeredPrice, source: "round" }}
          currencies={currencies}
          onClose={() => setOfferedPrice(null)}
          onSaved={(m) => { setOfferedPrice(null); announce(m); }}
        />
      )}

      {editing && (
        <GrantDialog
          existing={grant}
          employers={data.employers}
          currencies={currencies}
          onClose={() => setEditing(false)}
          onSaved={announce}
        />
      )}

      {payouts && (
        <LiquidationDialog
          grant={grant}
          /* THE PRICE ON FILE, NEVER THE WHAT-IF. A payout is a settled fact and
             deriving its gross from a figure the reader was speculating with
             would put a guess into the one part of this section that is history. */
          assumption={employer.assumption}
          candidates={data.candidates}
          asOf={asOf}
          currencies={currencies}
          onClose={() => setPayouts(false)}
          onSaved={announce}
        />
      )}
    </>
  );
}
