"use client";
import type { ReactNode } from "react";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Empty, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { PropertyDialog } from "@/components/property/PropertyDialog";
import { CostProposals } from "@/components/property/CostProposals";
import type { CostProposal } from "@/lib/property/detect";
import type { ValuationConflict } from "@/lib/property/conflicts";
import type { DismissedProposal, HoldingReading, UnlinkedInstalment } from "@/lib/property";
import type { InstalmentProposal } from "@/lib/property/series";
import { SeriesProposals } from "@/components/property/SeriesProposals";
import { ValuationAssist } from "@/components/property/ValuationAssist";
import { CostDialog } from "@/components/property/CostDialog";
import { PropertyLoans } from "@/components/property/PropertyLoans";
import { PropertyInstalments } from "@/components/property/PropertyInstalments";
import { UnlinkedPayments } from "@/components/property/UnlinkedPayments";
import { PropertyValuations } from "@/components/property/PropertyValuations";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import { removeCost, removeProperty } from "@/app/property/actions";
import {
  COST_STATE_LABEL, PURPOSE_SHORT, STATUS_LABEL, basisNote, refinancingSoon,
} from "@/lib/property/labels";
import { DataTable } from "@/components/ui/data-table";
import type { CostOptions, PropertyFormOptions } from "@/lib/property/options";
import type { CostView } from "@/lib/property";
import type { PropertyInBase } from "@/lib/property/present";
import type { CurrencyOption } from "@/lib/money/currency";
import { Dt } from "@/components/ui/date-text";
import { PROPERTY_VIEWS } from "@/lib/navigation";

/* ---------------------------------------------------------------------------
   One property.

   THE HERO SAYS WHICH KIND OF NUMBER IT IS, every time. `valueBasis` is either
   cost — a fact, checkable against the transactions that paid it — or a
   valuation somebody made and the reader chose to believe. The same 46px figure
   means two different things depending on which, so the note under it says so
   rather than leaving the reader to infer.

   FOUR TILES, CHOSEN. At cost, debt, equity at cost, instalments outstanding. A
   fifth would mean the page has not decided what matters, and five cannot lay
   out as one row anyway — they draw three-then-two and read as two grids that
   failed to line up.

   THE SECTIONS THAT ARE STILL EMPTY SAY WHY. Instalments land in their own
   ticket; an empty section that names what will fill it is more honest than
   hiding the shape of the thing until it is finished. Loans have their own
   component, because this file was being edited for four unrelated reasons.
--------------------------------------------------------------------------- */

export function PropertyDetail({
  property, reading: readingKey, options, costOptions, proposals, dismissedProposals, seriesProposals,
  aiConnected, holding, unlinked, currencies, conflicts = [], taxRow = null,
}: {
  property: PropertyInBase;
  /** Which reading this route is, from the segment beneath the record (ADR-0030). */
  reading: string;
  options: PropertyFormOptions;
  /** What the property and loan dialogs' currency pickers offer. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
  costOptions: CostOptions;
  proposals: CostProposal[];
  dismissedProposals: DismissedProposal[];
  seriesProposals: InstalmentProposal[];
  aiConnected: boolean;
  /**
   * The holding period of the READER'S RESIDENCE applied to this property: a date,
   * or the reason there is none, plus the treaty notice on a property abroad.
   *
   * THE RESIDENCE DECLARES IT, NOT THE PROPERTY'S COUNTRY (spec #43, ADR-0036).
   * Neither half set draws nothing; a withheld reason draws the reason, so a
   * missing date is told apart from a rule that does not exist.
   */
  holding: HoldingReading;
  /* --- #48 --- */
  /**
   * The one row linking to this property's lines in the Tax section. A link and
   * nothing else: no tax figure appears on this page (spec #43).
   */
  taxRow?: { href: string; form: string; year: number } | null;
  /* --- end #48 --- */
  /**
   * Paid instalments with no bank payment linked, each with its candidate.
   *
   * The link is what claims the charge, so an unlinked one leaves the money
   * counted twice — as the plan and as the month's spending. Computed on the
   * server because it reads every unclaimed charge in the database.
   */
  unlinked: UnlinkedInstalment[];
  /**
   * Estimates Khipu produced that disagree with the one a person stands behind.
   * REPORTED, NOT RESOLVED: the property stays carried at the manual figure and
   * this says the computed one is more than ten per cent away (AGENTS.md: a
   * manual figure outranks a computed one, and a conflict is surfaced).
   */
  conflicts?: ValuationConflict[];
}) {
  const p = property;
  const soon = refinancingSoon(p.loans, new Date().toISOString().slice(0, 10));
  /* COUNTED BY CURRENCY, not by subtracting `debtExcluded` — that list is
     filtered to loans with a balance, so a foreign loan sitting at zero was
     counted as one of the property's own and reintroduced the miscount this
     figure exists to fix. */
  const loansCounted = p.loans.filter((l) => l.currency === p.currency).length;
  /* NOTHING DRAWN IS THE THIRD STATE OF THIS TILE. `Outstanding` prints a dash
     rather than €0 (see the tile), so a signed facility nobody has called yet
     renders exactly like a figure that failed to arrive — and the note is the
     only place that can tell the reader which. It is a gap in the finances, not
     a gap in the data, and it has to say so in those words. */
  const nothingDrawn = p.debt === 0 && loansCounted > 0
    && p.loans.every((l) => l.currency !== p.currency || l.drawn === 0);
  const largestIsIndexed = p.instalments.some(
    (i) => i.dueOn === p.largestInstalmentAhead?.dueOn && i.indexed,
  );
  const [editing, setEditing] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [costEditing, setCostEditing] = useState<CostView | null | undefined>(undefined);
  const [costToRemove, setCostToRemove] = useState<CostView | null>(null);

  /* THE SAME IDIOM AS `destroy()` BELOW, which it did not use at first: the trash
     button fired immediately, ignored `r.ok`, and had no pending state — so a
     refusal looked like a success and a double click sent two deletes. Confirming
     also matters more here than for the property, because a cost is one line in a
     list and the click target is small. */
  async function removeTheCost(c: CostView) {
    setPending(true);
    const r = await removeCost(c.id);
    setPending(false);
    setFlash(r.message);
    setCostToRemove(null);
    if (r.ok) refresh();
  }
  const [pending, setPending] = useState(false);
  const refresh = useRefresh();
  const router = useRouter();

  async function destroy() {
    setPending(true);
    const r = await removeProperty(p.id);
    setPending(false);
    if (!r.ok) { setFlash(r.message); setConfirming(false); return; }
    router.push("/property");
  }

  /* THE READING IS THE ROUTE'S, handed down by the page that read the segment, and
     validated rather than trusted: an unknown key lands on the first reading rather
     than on a page with a hero, an assist and no body at all. The tab strip marks the
     same reading from the same pathname (`tabActive`), so they cannot disagree. */
  const view = PROPERTY_VIEWS.some((v) => v.key === readingKey) ? readingKey : PROPERTY_VIEWS[0]!.key;
  const reading = PROPERTY_VIEWS.find((v) => v.key === view)!;

  return (
    <>
      <Page
        hero={
          <Hero label={p.name} value={<Money n={p.value} currency={p.currency} />} note={basisNote(p.valueBasis, p.chosenValuation?.methodLabel)}>
            <div className="flex items-center gap-2">
              <Badge variant="secondary">{STATUS_LABEL[p.status]}</Badge>
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" />
                Edit
              </Button>
            </div>
          </Hero>
        }
        notices={
          <>
            {p.baseValue == null && (
              <Callout variant="warn">
                No exchange rate is available for {p.currency}, so this property is excluded from
                net worth rather than counted at par. It is named on the total it is missing from.
              </Callout>
            )}
            {p.valuations.some((v) => !v.admissible) && p.valueBasis === "cost" && (
              <Callout
                variant="info"
                title="An estimate on file is not being used as the value"
              >
                {p.valuations.filter((v) => !v.admissible).map((v) => (
                  <p key={v.id}>
                    The {v.methodLabel.toLowerCase()} of <Money n={v.value} currency={v.currency} /> from{" "}
                    <Dt iso={v.asOf} /> is recorded with its source, and cannot be an asset value — it is an
                    estimate, not evidence. The property stays at cost.
                  </p>
                ))}
              </Callout>
            )}
            {/* WITHIN TWELVE MONTHS ONLY. Earlier than that it is not yet a
                decision and would sit on the page for years, which is how a
                notice stops being read. The balance is the one that has to be
                refinanced, and it is knowable now. */}
            {soon.map((l) => (
              <Callout key={l.id} variant="warn">
                {l.name} is fixed only until <Dt iso={l.fixedUntil} />
                {l.balanceAtFixedEnd != null
                  ? <>, with <Money n={l.balanceAtFixedEnd} currency={l.currency} /> still to refinance at that date</>
                  : ""}
                . That is the figure to plan against, not the end of the term.
              </Callout>
            ))}
            {/* LOUDER THAN A BILL THAT IS NOT YET DUE, which is the whole reason
                these are here rather than in the forecast. The planning port
                refuses anything that is not strictly ahead, so an overdue cost
                would otherwise vanish from every figure in the app. */}
            {p.overdueCosts.length > 0 && (
              /* `<p>` PER ROW, not `<span>`. `Callout` renders its children in one
                 div with no separation, so two overdue costs ran together into
                 "…has not left yet.€1,200 was due…". The valuations callout above
                 already used `<p>`; this copied the wrong neighbour. */
              <Callout
                variant="danger"
                /* "costs past THEIR due date". The plural branch was written for
                   the noun and not for the pronoun, so two overdue costs read as
                   "2 unpaid costs past its due date" — and this title is the whole
                   claim, because a titled `Callout` starts collapsed. */
                title={p.overdueCosts.length === 1
                  ? "1 unpaid cost past its due date"
                  : `${p.overdueCosts.length} unpaid costs past their due date`}
              >
                {p.overdueCosts.map((c) => (
                  <p key={c.id}>
                    {COST_KIND_LABEL(c.kind)}: <Money n={c.amount} currency={c.currency} />, due <Dt iso={c.dueOn} />
                    {c.daysOverdue === 0 ? " — today" : ` — ${c.daysOverdue} day${c.daysOverdue === 1 ? "" : "s"} ago`}
                    , and still unpaid. It is kept out of the cashflow forecast, which is about
                    money that has not left yet.
                  </p>
                ))}
              </Callout>
            )}
            {p.committedExcluded.length > 0 && (
              <Callout
                variant="warn"
                title={`${p.committedExcluded.length} unpaid cost${p.committedExcluded.length === 1 ? "" : "s"} in another currency`}
              >
                {p.committedExcluded.map((c) => (
                  <p key={c.id}>
                    <Money n={c.amount} currency={c.currency} /> is not in {p.currency}, so it is left out of the
                    committed figure above rather than added at par. The cashflow forecast converts
                    it separately, at today&apos;s rate, where a rate exists.
                  </p>
                ))}
              </Callout>
            )}
            {p.instalmentsExcluded.length > 0 && (
              <Callout variant="warn">
                {p.instalmentsExcluded.map((i) => (
                  <p key={i.id}>
                    The instalment due <Dt iso={i.dueOn} /> is <Money n={i.baseAmount} currency={i.currency} />, which is not
                    this property&apos;s currency, so it is excluded from the total above rather
                    than added at par.
                  </p>
                ))}
              </Callout>
            )}
            {p.debtExcluded.length > 0 && (
              <Callout variant="warn">
                {p.debtExcluded.map((l) => (
                  <p key={l.id}>
                    {l.name} owes <Money n={l.outstanding} currency={l.currency} />, which is not this
                    property&apos;s currency, so it is excluded from the figures above rather than
                    added at par.
                  </p>
                ))}
              </Callout>
            )}
            {conflicts.length > 0 && (
              <Callout
                variant="warn"
                title={conflicts.length === 1
                  ? "1 computed estimate disagrees with your valuation"
                  : `${conflicts.length} computed estimates disagree with your valuation`}
              >
                {conflicts.map((c) => (
                  <p key={c.computed.id}>
                    The {c.computed.methodLabel.toLowerCase()} of <Money n={c.computed.value} currency={c.computed.currency} />{" "}
                    is {Math.abs(c.differencePct)}% {c.differencePct < 0 ? "below" : "above"} the{" "}
                    {c.manual.methodLabel.toLowerCase()} of <Money n={c.manual.value} currency={c.manual.currency} />.
                    The property stays at the figure you stand behind; a gap this size usually means
                    one of the inputs is wrong.
                  </p>
                ))}
              </Callout>
            )}
            {flash && <Callout variant="warn">{flash}</Callout>}
          </>
        }
        stats={
          <>
            <Stat
              label="At cost"
              value={<Money n={p.atCost} currency={p.currency} />}
              /* THE NOTE CARRIES WHAT THE FIGURE LEAVES OUT. Committed costs are
                 certain and still excluded, so a reader looking at a number that
                 seems too low needs to see why here rather than by counting the
                 list below. No fifth tile: the cap is four. */
              note={<>
                {p.acquisitionCosts > 0
                  ? <>price plus <Money n={p.acquisitionCosts} currency={p.currency} /> paid</>
                  : "price alone — nothing paid yet"}
                /* "unpaid", not "invoiced": `committedCosts` also carries any
                   dateless legacy row, and calling one of those invoiced asserts
                   something no column says. The row itself is flagged. */
                {p.committedCosts > 0 && (
                  <>{" · "}<Money n={p.committedCosts} currency={p.currency} /> unpaid, so not counted</>
                )}
              </>}
            />
            <Stat
              /* "Outstanding", not "borrowed" and not "debt". Borrowed reads as
                 the original principal, which is the precise misreading this
                 model exists to prevent — €290,000 owed against €300,000 lent.
                 And GLOSSARY.md lists "debt" under Loan's _Avoid_. */
              label="Outstanding"
              /* figure-audit: keeps its dash because nothing is owed — and that is
                 a FIGURE, not an absence. €0 outstanding would be the honest
                 rendering, except that a zero in this slot reads as "the loan is
                 settled" on a property whose loan is simply in another currency and
                 excluded from the total. The note below says which of the two it
                 is, in both directions, and the mark stays neutral between them. */
              value={p.debt > 0 ? <Money n={p.debt} currency={p.currency} /> : "—"}
              tone={p.debt > 0 ? "neg" : "muted"}
              /* COUNTS ONLY WHAT THE FIGURE COVERS. It said "3 loans" beside a
                 total that included two of them, because the third is in another
                 currency and excluded — a note that contradicts the number it
                 sits under is worse than no note. */
              note={loansCounted === 0
                ? (p.loans.length ? "none in this property's currency" : "no loan recorded")
                : `${loansCounted} loan${loansCounted === 1 ? "" : "s"}`
                  + (nothingDrawn ? ", none of it drawn yet" : "")
                  + (p.debtExcluded.length ? `, ${p.debtExcluded.length} excluded` : "")}
            />
            <Stat label="Equity at cost" value={<Money n={p.equityAtCost} currency={p.currency} />} />
            <Stat
              label="Instalments outstanding"
              /* figure-audit: keeps its dash because a plan with nothing left to
                 pay is not a plan with an unknown balance. Zero would be a claim
                 that every instalment is settled, which is exactly what an
                 index-linked balloon cannot promise — the note beside it carries
                 that caveat and would contradict a confident €0. */
              value={p.instalmentsOutstanding > 0 ? <Money n={p.instalmentsOutstanding} currency={p.currency} /> : "—"}
              /* THE NOTE SAYS WHICH KIND OF FIGURE IT IS. The balloon is usually
                 index-linked, and quoting it bare here — beside a labelled row in
                 the table below — implied a precision the contract never had. */
              note={
                p.largestInstalmentAhead
                  ? <>
                    largest <Money n={p.largestInstalmentAhead.amount} currency={p.currency} /> due{" "}
                    {p.largestInstalmentAhead.dueOn}
                    {largestIsIndexed ? " (contract figure)" : ""}
                  </>
                  : "no plan recorded"
              }
            />
          </>
        }
        assist={
          <ValuationAssist
            propertyId={p.id}
            currency={p.currency}
            areaSqm={p.areaSqm}
            connected={aiConnected}
            onDone={(m) => { setFlash(m); refresh(); }}
          />
        }
      >
        {/* WHAT THE OPEN READING IS FOR, which a one-word rail label cannot carry.
            Same three classes `Section` gives its own description — `leading-relaxed`
            included, because dropping it is the drift docs/concepts/design.md records. */}
        <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">
          {reading.blurb}
        </p>

        {/* ON EVERY READING, because it qualifies the SPENDING FIGURES rather than any
            one list: the claimed transactions are what Costs, Instalments and Loans
            have each taken out of the run rate. A caveat that appears on one of the
            three readings that caused it is a caveat two thirds of readers never see. */}
        {p.claimedTransactions > 0 && (
          <Callout
            variant="info"
            title={`${p.claimedTransactions} transaction${p.claimedTransactions === 1 ? "" : "s"} claimed by this property`}
          >
            <p>
              They are excluded from your spending run rate, because they bought an asset rather
              than being consumed — a transfer duty averaged into a typical month reports a month
              nobody had. The subscription detector stops offering them too.
            </p>
            <p>
              Nothing is stored: the exclusion follows the cost, instalment or loan payment that
              claims it, so deleting that record puts the transaction straight back.
            </p>
          </Callout>
        )}

        {view === "purchase" && (
        <Section title="The purchase" description="What is recorded about the property itself.">
          <dl className="grid gap-x-6 gap-y-3 text-[12.5px] sm:grid-cols-2">
            <Detail label="Purchase price" value={<Money n={p.purchasePrice} currency={p.currency} />} />
            <Detail label="Country" value={p.countryCode ?? "—"} />
            <Detail label="Region" value={p.region ?? "—"} />
            <Detail label="Use" value={p.use} />
            <Detail label="Area" value={p.areaSqm != null ? `${p.areaSqm} m²` : "—"} />
            <Detail label="Currency" value={p.currency} />
            {/* All THREE, because they are three separate dates and on an
                off-plan purchase they can be years apart. Showing two of the
                three made the completion date write-only. */}
            <Detail label="Contract date" value={<Dt iso={p.contractDate} />} />
            <Detail label="Completion date" value={<Dt iso={p.completionDate} />} />
            <Detail label="Handover date" value={<Dt iso={p.handoverDate} />} />
            {p.financingCosts > 0 && (
              <Detail
                label="Financing costs"
                value={<Money n={p.financingCosts} currency={p.currency} />}
                hint="Bought no asset, so deliberately not part of what the property cost."
              />
            )}
            {p.address && <Detail label="Address" value={p.address} />}
          </dl>
        </Section>
        )}

        {view === "costs" && (
        <Section
          title="Costs"
          description="Transfer duty, notary, registration, agent — what buying involved. Only paid costs count toward what the property cost."
          actions={
            <Button variant="outline" size="sm" onClick={() => setCostEditing(null)}>
              <Plus className="size-3.5" />
              Add cost
            </Button>
          }
        >
          {p.costs.length === 0 ? (
            <Empty>
              No costs recorded yet, so this property is carried at its price alone. That is
              correct rather than incomplete — it is what a transaction can support today.
            </Empty>
          ) : (
            /* A TABLE, AND CLIENT-PAGED. Acquisition costs are bounded by one
               purchase, but `running` costs — repairs, improvements — accrue with
               every year the property is owned, and that is the growth test in
               AGENTS.md: bounded by time, not by effort. Paging it now costs
               nothing and means the fiftieth repair does not lengthen the page. */
            <DataTable
              rows={p.costs}
              rowKey={(c) => String(c.id)}
              pageSize={15}
              initialSort={{ key: "when", dir: "desc" }}
              searchPlaceholder="Filter costs…"
              columns={[
                {
                  key: "kind",
                  header: "Cost",
                  search: (c) => `${c.label} ${c.kind} ${c.note ?? ""}`,
                  sort: (c) => c.label,
                  render: (c) => (
                    <button type="button" onClick={() => setCostEditing(c)} className="font-medium hover:underline">
                      {c.label}
                    </button>
                  ),
                },
                {
                  key: "purpose",
                  header: "Purpose",
                  secondary: true,
                  sort: (c) => c.purpose,
                  render: (c) => (
                    <span className="text-muted-foreground">{PURPOSE_SHORT[c.purpose]}</span>
                  ),
                },
                {
                  key: "when",
                  header: "State",
                  sort: (c) => c.paidOn ?? c.dueOn ?? "",
                  render: (c) => (
                    <span className="flex items-baseline gap-1.5">
                      <Badge variant={c.state === "incurred" ? "secondary" : "outline"}>
                        {COST_STATE_LABEL[c.state]}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        {c.paidOn ?? c.dueOn ?? ""}
                      </span>
                    </span>
                  ),
                },
                {
                  key: "amount",
                  header: "Amount",
                  align: "right",
                  sort: (c) => c.amount,
                  render: (c) => <span className="tnum"><Money n={c.amount} currency={c.currency} /></span>,
                  /* Over every FILTERED row, which is what DataTable's footer
                     does — and it is deliberately not `atCost`: this totals what
                     is on screen, including costs that are not capitalised. */
                  total: (rows) => (
                    <span className="tnum">
                      <Money n={rows.reduce((n, c) => n + c.amount, 0)} currency={p.currency} />
                    </span>
                  ),
                },
                {
                  key: "remove",
                  header: "",
                  align: "right",
                  render: (c) => (
                    <button
                      type="button"
                      aria-label={`Remove ${c.label}`}
                      disabled={pending}
                      onClick={() => setCostToRemove(c)}
                      className="text-muted-foreground hover:text-destructive disabled:opacity-55"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  ),
                },
              ]}
            />
          )}

          {costToRemove && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <span className="text-[12.5px]">
                Remove {costToRemove.label} of <Money n={costToRemove.amount} currency={costToRemove.currency} />?
              </span>
              <Button variant="destructive" size="sm" disabled={pending}
                      onClick={() => void removeTheCost(costToRemove)}>
                {pending ? "Removing…" : "Yes, remove it"}
              </Button>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => setCostToRemove(null)}>
                Keep it
              </Button>
            </div>
          )}
        </Section>
        )}

        {/* AFTER the recorded costs, never before them — and on the same reading as
            them, for the same reason. What the reader HAS is the fact; what the pack
            thinks it recognised is a suggestion, and a suggestion on a screen with no
            facts beside it reads as though the app were more confident than the
            reader. */}
        {view === "costs" && (
        <SeriesProposals
          propertyId={p.id}
          proposals={seriesProposals}
          onDone={(m) => { setFlash(m); refresh(); }}
        />
        )}

        {view === "costs" && (
        <CostProposals
          propertyId={p.id}
          currency={p.currency}
          proposals={proposals}
          dismissed={dismissedProposals}
          onDone={(m) => { setFlash(m); refresh(); }}
        />
        )}

        {view === "loans" && (
        <PropertyLoans
          propertyId={p.id}
          currency={p.currency}
          currencies={currencies}
          loans={p.loans}
          onFlash={(m) => { setFlash(m); refresh(); }}
        />
        )}

        {/* ABOVE THE PLAN, because it is a claim about the rows below it — which is
            also why it moved to the Instalments reading with them rather than staying
            with Costs, where a claim about instalments would be a claim about nothing
            on screen. */}
        {view === "instalments" && (
        <UnlinkedPayments rows={unlinked} onFlash={(m) => { setFlash(m); refresh(); }} />
        )}

        {view === "instalments" && (
        <PropertyInstalments
          propertyId={p.id}
          currency={p.currency}
          instalments={p.instalments}
          onFlash={(m) => { setFlash(m); refresh(); }}
        />
        )}

        {view === "valuations" && (
        <PropertyValuations
          propertyId={p.id}
          currency={p.currency}
          atCost={p.atCost}
          valuations={p.valuations}
          valueBasis={p.valueBasis}
          onFlash={(m) => { setFlash(m); refresh(); }}
        />
        )}

        {/* COMPUTED SINCE THE PROPERTY SPEC SHIPPED AND NEVER RENDERED, which is
            the whole of khipu-private#17: `holdingMilestone` was written, tested, and called
            by nothing outside its own tests. A figure the app derives and never
            shows is worse than one it does not derive — the work is done and the
            reader still cannot see the most consequential date on the purchase.

            A DATE AND A COUNTDOWN, AND NOTHING ELSE. Not a recommendation to
            sell, not a figure net of anything. Same rule as the coin lots, which
            is not a coincidence: both read the statute through
            `lib/holding-period`, so the two screens cannot disagree about it. */}
        {view === "purchase" && (holding.milestone || holding.withheld) && (
          <Section
            title={holding.milestone?.localName ?? "Holding period"}
            description={holding.milestone?.label ?? "Follows your tax residence"}
          >
            {holding.milestone ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-[15px] font-semibold tnum">
                    <Dt iso={holding.milestone.on} />
                  </span>
                  <span className="text-[12.5px] text-muted-foreground">
                    {holding.milestone.reached
                      ? `reached ${countdown(-holding.milestone.daysAway)} ago`
                      : `in ${countdown(holding.milestone.daysAway)}`}
                  </span>
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                  {holding.milestone.note} This app states the date; it computes no tax figure,
                  and none of this is advice.
                </p>
              </>
            ) : (
              <p className="text-[12.5px] text-muted-foreground">
                <span className="tnum">&mdash;</span> No date: {holding.withheld}.
              </p>
            )}
            {/* A PROPERTY ABROAD IS TWO COUNTRIES' BUSINESS and Khipu models one
                of them. Said beside the date it qualifies, not on a page of its own. */}
            {holding.treatyNotice && (
              <Callout className="mt-3">{holding.treatyNotice}</Callout>
            )}
          </Section>
        )}

        {/* --- #48 --- ONE ROW, A LINK AND NO FIGURE. The tax lines of this property
            live in the Tax section; a number here would be a second place for it
            to drift, and spec #43 allows this page exactly this door. */}
        {view === "purchase" && taxRow && (
          <Link
            href={taxRow.href} data-slot="tax-row"
            className="flex items-center justify-between rounded-md border px-4 py-3 text-[12.5px] hover:bg-muted/50"
          >
            <span>{taxRow.form} lines for this property, {taxRow.year}</span>
            <span className="text-muted-foreground">Open in Tax</span>
          </Link>
        )}
        {/* --- end #48 --- */}

        {/* ON THE PURCHASE READING, because it removes the RECORD rather than any of
            the four lists — and filing the one destructive control on this route under
            whichever list a reader happened to open is how it ends up pressed by
            someone who came to check a valuation. */}
        {view === "purchase" && (
        <Section
          title="Remove this property"
          description="Its costs, instalments and valuations go with it. A loan against it is kept and detached, because borrowed money is owed whether or not the purchase is still recorded here."
        >
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12.5px]">Remove {p.name}?</span>
              <Button variant="destructive" size="sm" onClick={destroy} disabled={pending}>
                {pending ? "Removing…" : "Yes, remove it"}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={pending}>
                Keep it
              </Button>
            </div>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
              <Trash2 className="size-3.5" />
              Remove
            </Button>
          )}
        </Section>
        )}

        <Link
          href="/property"
          className="flex items-center gap-1.5 self-start text-[12.5px] text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" />
          All properties
        </Link>
      </Page>

      {costEditing !== undefined && (
        <CostDialog
          propertyId={p.id}
          currency={p.currency}
          existing={costEditing}
          options={costOptions}
          onClose={() => setCostEditing(undefined)}
          onSaved={(m) => { setFlash(m); refresh(); }}
        />
      )}

      {editing && (
        <PropertyDialog
          existing={{
            id: p.id, name: p.name, countryCode: p.countryCode, region: p.region,
            currency: p.currency, purchasePrice: p.purchasePrice,
            contractDate: p.contractDate, completionDate: p.completionDate,
            handoverDate: p.handoverDate, address: p.address, areaSqm: p.areaSqm,
            use: p.use, note: p.note,
            landSharePct: p.landSharePct, landShareSource: p.landShareSource,
            ownershipShare: p.ownershipShare,
          }}
          options={options}
          currencies={currencies}
          onClose={() => setEditing(false)}
          onSaved={(m) => { setFlash(m); refresh(); }}
        />
      )}
    </>
  );
}

function Detail({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
      {hint && <dd className="text-[11px] leading-snug text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   THE JSX WHITESPACE RULE, WRITTEN DOWN because it cost an afternoon and the
   commit that hit it said "could not explain".

   JSX DELETES whitespace containing a newline when it sits at the EDGE of a text
   node — next to an expression or a tag — and COLLAPSES it to a single space when
   it is interior to the text. So:

     An unpaid {money(x)}          -> the newline is at the edge, deleted:
     is not in this currency,         renders "XQZ 3,000is not"

     ...this currency,             -> interior to one text node, collapsed:
     so it is excluded                renders "currency, so it is"

   Which is why the repo already sprinkles `{" "}` at line ends next to
   expressions, and why the browser sweep in tests/smoke.spec.ts now looks for a
   digit glued to a word.
--------------------------------------------------------------------------- */

/**
 * A cost kind at sentence length.
 *
 * The overdue notice named an amount and a date but not WHAT the bill was, so two
 * overdue costs read as the same sentence with different numbers.
 */
function COST_KIND_LABEL(kind: string): string {
  return kind.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/**
 * A number of days, in the units a reader thinks in.
 *
 * Ten years of a countdown is 3,653 days, which nobody can read. Days stay days
 * under a month, because "0 months" says less than "12 days" — the same rule
 * `elapsedLabel` follows, and deliberately not shared with it: that one takes
 * two dates and counts calendar months between them, which is the right answer
 * for an age and unavailable here, where all that survives the server is a
 * count. Two functions with one honest input each beats one that lies about half.
 */
function countdown(days: number): string {
  if (days < 31) return `${days} ${days === 1 ? "day" : "days"}`;
  const months = Math.round(days / 30.44);
  if (months < 12) return `${months} ${months === 1 ? "month" : "months"}`;
  const years = Math.floor(months / 12), rest = months % 12;
  return rest ? `${years}y ${rest}m` : `${years} ${years === 1 ? "year" : "years"}`;
}
