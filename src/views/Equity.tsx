"use client";

import { useState, type ReactNode } from "react";
import { Banknote, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Empty, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { Dt } from "@/components/ui/date-text";
import { EmployerDialog } from "@/components/equity/EmployerDialog";
import { GrantDialog, type GrantDraft } from "@/components/equity/GrantDialog";
import { TrancheDialog } from "@/components/equity/TrancheDialog";
import { LiquidationDialog } from "@/components/equity/LiquidationDialog";
import { removeGrant } from "@/app/equity/actions";
import { unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import { EQUITY_VIEWS } from "@/lib/navigation";
import { GrantsTable, type GrantsView } from "@/components/equity/GrantsTable";
import { RowActions } from "@/components/equity/RowActions";
import { GrantSchedule } from "@/components/equity/GrantSchedule";
import { AllGrantsCurve } from "@/components/equity/AllGrantsCurve";
import {
  VESTING_LABELS, instrumentLabel, summariseVesting,
  type Grant,
} from "@/lib/equity";
import type { EquityPresentation } from "@/lib/equity-present";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   What an employer granted, and what it would be worth IF.

   THE HERO IS A SCENARIO VALUE, AND IT WAS A UNIT COUNT UNTIL khipu-private#50. That change is
   the argument of this section rather than a redesign: a private company has no
   market, no quote and no feed, so until the READER put a price on file the only
   figure here that could be defended was a count. One can be now — but only ever
   under the word "Scenario", only over VESTED units, and only with the guess it
   rests on printed beside it.

   AND THE HERO SAYS IT IS NOT IN NET WORTH, in the note, on the page, rather than
   only in a design document. A reader who screenshots a figure from this section
   is the failure mode the whole spec is written around, and the first defence is
   that the screen never let them think it was money they have.

   WITHHELD RATHER THAN ZEROED. "Nothing recorded yet", "no price on file" and "we
   cannot work this out" are three different facts and only the last is a failure
   — AGENTS.md § A FIGURE THAT IS NOT THERE names the middle one as the case that
   gets missed, and €0 for it would tell a reader their equity is worthless.

   TWO TABLES, BOTH CLIENT-PAGED. A row is a grant somebody was given or a company
   somebody worked for, so both are bounded by a career rather than by how long
   the reader has banked — the growth test in AGENTS.md, and the same answer
   Property and Holdings reached.
--------------------------------------------------------------------------- */

/**
 * Why the hero has no figure, in the words of whatever decided to withhold it.
 *
 * NOT RE-DERIVED FROM COUNTS, which is how the first version got it wrong in both
 * directions: priced grants with no vesting schedules were told to enter a price
 * they had already entered, and a set whose only problem was a missing FX rate
 * was told to go and look at its schedules. AGENTS.md puts it plainly — the
 * reason "comes from whatever decided to withhold it" — and the rows already
 * carry theirs.
 *
 * WHERE THE ROWS DISAGREE IT SAYS SO rather than picking one. One of several
 * reasons stated as THE reason is the same lie in a smaller font.
 */
function heroWithheld(reason: string | null): string {
  const why = reason ?? "no grant can be priced yet — the Scenario reading says why for each";

  /* AND THE STANDING CLAIM RIDES ALONG, in every branch. khipu-private#48 put "Nothing here is
     part of net worth" in the hero's NOTE, and khipu-private#50 turning the hero into a
     withheld figure silently dropped it — `Hero`'s type allows a note or a
     reason, never both, which is right and meant the sentence had nowhere to go.
     It belongs with the withheld reason rather than in a callout: the misreading
     forms hardest on an empty section, and a claim behind a second card is a
     claim the reader scrolls past. */
  return `${why}. Nothing here is part of net worth.`;
}

/**
 * The line under the hero: what it was computed over, and the guess it rests on.
 *
 * ONE ASSUMPTION OR SEVERAL. A reader with grants from three employers is looking
 * at three different guesses summed into one figure, and naming only the first
 * would describe whichever employer sorted earliest. Where they differ the hero
 * says how many and sends the reader to the reading that prints each one.
 */
function heroNote(vested: number, data: EquityPresentation): ReactNode {
  /* THE PRICES BEHIND THE FIGURE, and only the ones behind it. On a scoped page
     the hero is one company's, so counting every employer's price would describe
     inputs that are not in the number underneath the sentence. */
  const used = data.employers
    .filter((e) => data.only === null || e.id === data.only)
    .filter((e) => e.assumption);
  const one = used.length === 1 ? used[0]!.assumption! : null;

  /* THE DATE THROUGH `Dt`, which is why this returns markup and not a string.
     As a template literal it printed "your figure as at 2026-03-31" in the hero
     whatever date format the reader had chosen — found by the raw-date check
     `pageContract` now runs on every view. */
  const assumption = one
    ? <>IF a share were worth <Money n={one.sharePrice} currency={one.currency} decimals />, your
      figure as at <Dt iso={one.on} /></>
    : <>IF shares were worth the {used.length} prices you have on file</>;

  return <>{unitCount(vested)} vested units · {assumption}. Nothing here is part of net worth.</>;
}

export function Equity({ data, currencies }: {
  /**
   * `asOf` is TODAY, resolved once on the server.
   *
   * The arithmetic is pure and takes the day as an argument, so a client
   * component calling `new Date()` would be a second opinion about what day it
   * is — and the one place that matters is a cliff, where the two opinions differ
   * for exactly the reader whose anniversary is today.
   */
  data: EquityPresentation & { asOf: string };
  /** What the three dialogs' currency pickers offer. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
}) {
  const { grants, employers, asOf, baseCurrency } = data;
    /* ONLY ON THE READING THAT SHOWS IT. `summariseVesting` derives every grant's
     whole schedule — a four-year monthly plan is forty-eight objects — and the
     Grants reading uses none of it. */
  /* ONE SUMMARY, COMPUTED ON EVERY READING, AND THE LAZINESS WAS A BUG. There
     were two of these — one for the Vesting reading and one for the Scenario
     reading — each computed only on its own reading and each falling back to
     zeroes elsewhere. But the HERO renders on every reading and reads this, so
     on the Vesting reading it printed "0 vested units" directly above a tile
     saying 56. Two numbers for one fact, on one screen, which is the failure
     this section has now made three separate times.

     The saving it bought was deriving a schedule per grant, which is a handful
     of objects for a career's worth of awards. Correctness is not the thing to
     trade for that. */
  const vesting = summariseVesting(grants, asOf);

  const [addingGrant, setAddingGrant] = useState(false);
  const [editingGrant, setEditingGrant] = useState<GrantDraft | null>(null);
  const [removingGrant, setRemovingGrant] = useState<Grant | null>(null);
  const [typingSchedule, setTypingSchedule] = useState<Grant | null>(null);
  const [openSchedule, setOpenSchedule] = useState<number | null>(null);
  /* WHICH COLUMNS, NOT WHICH PAGE. It is component state rather than the URL
     because it selects a few columns of one table — the rail's `view` still picks
     which half of the section exists, and that stays shareable. */
  const [columns, setColumns] = useState<GrantsView>("award");
  const noGrants = grants.length === 0;
  const opened = grants.find((g) => g.id === openSchedule) ?? null;
  const [openVesting, setOpenVesting] = useState(false);
  const [payouts, setPayouts] = useState<Grant | null>(null);
  const [addingEmployer, setAddingEmployer] = useState(false);
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; message: string } | null>(null);
  const refresh = useRefresh();

  const announce = (message: string) => { setFlash({ ok: true, message }); refresh(); };

  async function run(action: () => Promise<{ ok: boolean; message: string }>) {
    setPending(true);
    const r = await action();
    setPending(false);
    setFlash(r);
    if (r.ok) refresh();
  }

  return (
    <>
      <Page
        hero={
          <Hero
            /* THE LABEL CARRIES THE CONDITION, because the figure beneath it is
               the only euro amount in this app that rests on a guess. khipu-private#48 shipped
               this hero as a unit count, which was right while nothing could be
               priced; the section still leads with a euro figure now that one can
               be, and the word "Scenario" is what stops it reading like the other
               ten pages. */
            label={data.total === null || noGrants ? "Equity" : "Scenario value"}
            /* WITHHELD WITH A REASON, NEVER A ZERO, WHEN A GRANT EXISTS BUT NONE CAN BE PRICED. €0 there
               would tell a reader their equity is worthless when what happened is that nobody has said
               what the company is worth — and `Hero`'s type refuses a withheld figure that carries no
               reason, which is the machinery khipu-private#37 built.

               NO GRANTS IS A FIGURE THE APP KNOWS: the value of nothing is 0, and Employers prints the
               same state as "0". A dash there would read as a figure that is missing. */
            {...(data.total === null && !noGrants
              ? { withheld: heroWithheld(data.withheldReason) }
              : {
                value: <Money n={data.total ?? 0} currency={baseCurrency} />,
                /* THE ASSUMPTION IS PRINTED BESIDE THE FIGURE, and the hero is
                   the figure that most needs it — it is the biggest thing on the
                   screen and the one a reader would screenshot. The first version
                   said "IF a share were worth what you say" without saying WHAT
                   they had said or WHEN, which is the qualification without the
                   fact that makes it checkable.

                   AND THE UNIT COUNT IS THE VESTED ONE. Putting the granted total
                   beside a vested-only euro figure invites the obvious division
                   and gives a per-unit number that is wrong by the unvested half. */
                                /* `held`, NOT `vested`. The euro figure above is computed over
                   units still held — anything already bought out became money —
                   so the count beside it has to be the same one or a reader
                   dividing the two gets a per-unit price that reconciles with
                   nothing. */
                note: noGrants
                  ? "none recorded yet · nothing here is part of net worth"
                  : heroNote(vesting.held, data),
              })}
          >
            {/* NEVER A DEAD BUTTON. A grant needs an employer to sit under, and
                the first version disabled "Record grant" until one existed — a
                control that does nothing, explains nothing, and leaves the reader
                to work out that the answer is in a section further down the page.
                The action becomes the one that IS available instead. */}
            {employers.length === 0 ? (
              <Button size="sm" onClick={() => setAddingEmployer(true)}>
                <Plus className="size-3.5" />
                Add employer
              </Button>
            ) : (
              <Button size="sm" onClick={() => setAddingGrant(true)}>
                <Plus className="size-3.5" />
                Record grant
              </Button>
            )}
          </Hero>
        }
        /* A REFUSAL IS NOT AN `info`. One `flash` carries both "Grant recorded."
           and "No such grant.", and rendering the second in the neutral blue of
           the first is a failure that looks like a success — the defect commit
           32336f8 fixed on two other surfaces, which is close enough to be worth
           naming here. So the outcome travels with the message. */
        /* THE CAVEATS GO HERE, NOT IN THE BODY. docs/concepts/design.md's page contract puts a
           qualification directly under the figure it qualifies; rendering them
           inside the Scenario reading put them BELOW the stat row, so the first
           thing under a withheld hero was a pair of tiles rather than the sentence
           explaining it. */
        notices={
          <>
            {flash && (
              <Callout variant={flash.ok ? "info" : "warn"}>{flash.message}</Callout>
            )}
            {data.onlyName && (
              /* THE PAGE SAYS WHAT IT IS SHOWING. Every figure above and below is
                 now one company's, and a hero that silently narrowed would be the
                 most misleading thing on the screen — a reader arriving on a
                 shared link has no memory of clicking anything. */
              <Callout variant="info">
                Showing {data.onlyName} only — the hero, the chart and the table are
                all this company. The cards below switch, and “All of it” goes back.
              </Callout>
            )}
          </>
        }
        /* THE CHART SITS WITH THE FIGURE IT DRAWS. It was a card below the table,
           which meant scrolling away from the number to see its shape and a
           second title restating what the hero had already said. */
        figure={grants.length > 0
          ? <AllGrantsCurve data={data} />
          : undefined}
        stats={
          /* ---------------------------------------------------------------
             FOUR FIGURES, AND THEY ARE FOUR DIFFERENT KINDS OF CLAIM.

             The tiles used to change with the reading, because there were three
             readings of the same rows and each wanted its own two. With one
             reading the row can say the thing the section is actually about:
             what has vested is arithmetic; what it comes to by the end assumes
             the reader stays; what has been paid is in a bank account; what is
             owed is a promise with a date. The hero above is the fourth kind —
             a price somebody guessed — and says so in its own label.

             NONE OF THEM ARE ADDED, and the labels are what keep them apart.
             This is what a reader needs from the old hero: one that does not
             mix money already made and in the bank with potential money from
             newer grants.

             AT MOST FOUR, WHICH THE PAGE CONTRACT ENFORCES. The last two appear
             only when there is something to say — a nought tile for a reader who
             has never had a payout spends a quarter of the row on nothing.
          --------------------------------------------------------------- */
          grants.length === 0 ? undefined : (
            <>
              {vesting.withSchedule === 0 ? (
                /* AN INVENTED ZERO IS THE BUG THIS SECTION IS BUILT AROUND. A
                   vested count is unknown without a schedule, and 0 says the
                   reader has vested nothing. */
                <Stat label={VESTING_LABELS.vested} withheld="needs a vesting schedule on a grant" />
              ) : (
                <Stat
                  label={VESTING_LABELS.vested}
                  value={`${unitCount(vesting.held)} units`}
                  note={vesting.withoutSchedule > 0
                    ? `across ${vesting.withSchedule} of ${grants.length} grants — the rest have no schedule`
                    : "what the figure above was computed over"}
                />
              )}

              {data.totalIfYouStay === null ? (
                <Stat
                  label="By the end of vesting"
                  withheld="no price on file for any employer"
                />
              ) : (
                <Stat
                  label="By the end of vesting"
                  value={<Money n={data.totalIfYouStay} currency={baseCurrency} />}
                  note="every unit, at the prices on file — a second assumption, on top of the price"
                />
              )}

              {data.realised.total !== null && (
                <Stat
                  label="Paid out, already yours"
                  value={<Money n={data.realised.total} currency={baseCurrency} />}
                  note={`${data.realised.count} payout${data.realised.count === 1 ? "" : "s"}`
                    + " · already in your accounts, so it is not added above"}
                />
              )}

              {data.owed.total !== null && (
                <Stat
                  label="Agreed, not yet paid"
                  value={<Money n={data.owed.total} currency={baseCurrency} />}
                  note={data.owed.nextOn
                    ? <>next due <Dt iso={data.owed.nextOn} /> · gross, before tax</>
                    : "gross, before tax"}
                />
              )}
            </>
          )
        }
      >
        {/* ONE HERO OVER TWO READINGS, which is Portfolio's arrangement over
            seven. The reading swaps the body and the tiles; the figure the page
            exists to state does not move, because a reader switching readings
            should not have to re-find it. */}
        {/* THE READING'S OWN BLURB, from `SUB_NAVS` rather than typed here. It was
            missing on the first pass, which made those blurbs dead data: the rail
            carried them and no screen said them. Portfolio and the property detail
            both render this, with the same `data-slot`, and a page that quietly
            differed would be the drift the shared nav list exists to prevent. */}
        <p data-slot="view-blurb" className="text-[12.5px] leading-relaxed text-muted-foreground">
          {EQUITY_VIEWS.find((i) => i.key === "grants")!.blurb}
        </p>
        {grants.length === 0 ? (
          /* ONE "NOTHING HERE" BLOCK, NOT THREE. On a first visit there is
             exactly one thing to do, and with no employer there is nothing to
             record a grant against — so the invitation lives on the Employers
             reading and this says only what it is for.

             IT SAID IT TO NOBODY. `employers.length > 0 &&` renders FALSE on a
             fresh install, so the reading a first-time reader actually lands on
             was a hero, a blurb, and then nothing — a heading over an empty
             space, which is the one state this section exists to make
             impossible. The argument above survives: the invitation still lives
             on Employers, and this points at it rather than repeating it. */
          <Section
            title="Record a grant"
            description="Five fields record one — the employer, the instrument, how many units, the date and the currency. Vesting, a share price and any payout are added afterwards."
          >
            <Empty>
              {employers.length === 0 ? (
                <>
                  Nothing here yet. A grant is recorded under an employer, so naming one
                  on <a href="/equity/employers" className="underline">Employers</a>{" "}
                  is the first step.
                </>
              ) : (
                <>
                  No grants yet. Recording one changes no other figure in Khipu — equity is
                  reported beside net worth, never inside it.
                </>
              )}
            </Empty>
          </Section>
        ) : (
          <>
            {/* ---------------------------------------------------------------
                ONE TABLE, THREE SETS OF COLUMNS, AND THE ROWS NEVER MOVE.

                It was three readings of the same six rows: Grants, Vesting and
                Scenario each drew one row per grant with a different four columns
                beside it, so a reader comparing what had vested against what it
                was worth had to navigate — and the identity column was written
                three times and drifted, headed "Employer" on one and "Grant" on
                the other two.

                Sorting, filtering and paging now survive the toggle, because it
                is the same table. Switching from Vesting to Scenario keeps the
                reader on the grant they were looking at.
            --------------------------------------------------------------- */}
            <Section
              title="Grants"
              description="One row per award. Units, never shares — an RSU becomes a share and a VSOP never does."
            >
              <GrantsTable
                data={data}
                asOf={asOf}
                view={columns}
                onView={setColumns}
                actions={(r) => (
                  <span className="flex items-center justify-end gap-1.5">
                    {/* THE CONTROLS FOLLOW THE COLUMNS. A reader looking at
                        vesting wants the schedule; one looking at the scenario
                        wants the price behind it. Showing all five on every row
                        was what made the old tables feel like a control panel. */}
                    {columns === "vesting" ? (
                      <>
                        <Button
                          variant="ghost" size="xs" disabled={pending}
                          onClick={() => setOpenSchedule(
                            openSchedule === r.grant.id ? null : r.grant.id,
                          )}
                        >
                          {openSchedule === r.grant.id ? "Hide" : "Schedule"}
                        </Button>
                        <Button
                          variant="ghost" size="xs" disabled={pending}
                          onClick={() => { setEditingGrant(r.grant); setOpenVesting(true); }}
                        >
                          Terms
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost" size="xs" disabled={pending}
                        onClick={() => setPayouts(r.grant)}
                      >
                        {r.grant.liquidations.length
                          ? `${r.grant.liquidations.length} paid`
                          : "Payouts"}
                      </Button>
                    )}
                    <RowActions
                      describe={`the ${instrumentLabel(r.grant.kind)} grant from ${r.grant.employer}`}
                      disabled={pending}
                      onEdit={() => setEditingGrant(r.grant)}
                      onRemove={() => setRemovingGrant(r.grant)}
                    />
                  </span>
                )}
              />
            </Section>

            {/* THE SCHEDULE THE TABLE CANNOT HOLD, opened from a row. Forty
                tranches do not fit in a cell, and the counts above are only
                checkable against the rows they were added up from. */}
            {opened && (
              <GrantSchedule
                grant={opened}
                asOf={asOf}
                onClose={() => setOpenSchedule(null)}
                onTypeSchedule={() => setTypingSchedule(opened)}
              />
            )}

          </>
        )}

        {data.realised.count > 0 && (
          /* ITS OWN CARD, AND NOT A TILE UNDER THE HERO. khipu-private#46 asks for the realised
             total to be kept visually apart from any Scenario figure, and a stat
             row directly beneath a Scenario hero is the opposite of apart: two
             euro amounts at the same weight, one conditional and one historical,
             with nothing but a label between them. This is the only fully
             defensible euro figure in the section and it earns a card that says
             what it is. */
          <Section
            title="What employer equity has actually paid"
            icon={Banknote}
            description="Money that arrived, not a scenario. Converted at the rate on the day each payout landed."
          >
            {/* A `Stat`, NOT HAND-ROLLED MARKUP. The first version drew the figure
                with its own `font-serif text-[32px]` and a literal em dash, which
                put the section's one fully defensible number outside the primitive
                that carries the withheld state — and outside `figure-audit`, whose
                whole job is finding a dash where a figure goes. */}
            <div className="grid gap-3 sm:grid-cols-2">
              {data.realised.total === null ? (
                <Stat
                  label="Received"
                  withheld="no rate is available for any of these payouts on the day it arrived"
                />
              ) : (
                <Stat
                  label="Received"
                  value={<Money n={data.realised.total} currency={baseCurrency} />}
                  note={`${data.realised.count} ${data.realised.count === 1 ? "payout" : "payouts"}`}
                />
              )}
              {/* HOW MUCH OF IT IS TRACED, because that is what makes the figure
                  worth more than a note in a spreadsheet. An untraced payout is the
                  reader's word; a traced one is a deposit the app can show. */}
              <Stat
                label="Traced to a deposit"
                value={`${data.realised.traced} of ${data.realised.count}`}
                note="the rest rests on your word rather than an import"
              />
            </div>
            {data.realised.unconvertible.length > 0 && (
              <Callout variant="warn">
                {data.realised.unconvertible.map((u) => (
                  <p key={u.id}>
                    {u.employer} paid <Money n={u.amount} currency={u.currency} /> and no rate for {u.currency}
                    {" "}is available on the day it arrived, so it is not in the figure above.
                  </p>
                ))}
              </Callout>
            )}
            {data.realised.traced < data.realised.count && (
              <Callout variant="info">
                {data.realised.count - data.realised.traced} of these are not linked to an
                imported deposit, so that part rests on your word rather than on money the
                app can show arriving. Nothing here is added to your net worth either way —
                a payout is already in your bank balance.
              </Callout>
            )}
          </Section>
        )}
      </Page>

      {(addingGrant || editingGrant) && (
        <GrantDialog
          existing={editingGrant}
          employers={employers}
          currencies={currencies}
          openVesting={openVesting}
          onClose={() => {
            setAddingGrant(false); setEditingGrant(null); setOpenVesting(false);
          }}
          onSaved={announce}
        />
      )}

      {payouts && (
        <LiquidationDialog
          /* READ BACK OUT OF THE LIST, like the other two: recording a payout
             refreshes the page, and a dialog holding the grant it opened with
             would go on drawing the schedule as it was before. */
          grant={grants.find((g) => g.id === payouts.id) ?? payouts}
          /* THE EMPLOYER'S PRICE, which is what lets the form work out the gross
             instead of asking. Looked up rather than carried, because a grant
             does not know its company's valuation — that is the whole reason the
             price lives on the employer. */
          assumption={employers.find((e) => e.id === payouts.employerId)?.assumption ?? null}
          candidates={data.candidates}
          asOf={asOf}
          currencies={currencies}
          onClose={() => setPayouts(null)}
          onSaved={announce}
        />
      )}

      {typingSchedule && (
        <TrancheDialog
          /* READ BACK OUT OF THE LIST EACH RENDER, not held in state. Adding a
             tranche refreshes the page, and a dialog holding the grant it opened
             with would go on drawing the schedule as it was before the row landed. */
          grant={grants.find((g) => g.id === typingSchedule.id) ?? typingSchedule}
          onClose={() => setTypingSchedule(null)}
          onSaved={announce}
        />
      )}

      {addingEmployer && (
        <EmployerDialog
          existing={null}
          onClose={() => setAddingEmployer(false)}
          onSaved={announce}
        />
      )}

      {removingGrant && (
        <Dialog
          label={`Remove the ${instrumentLabel(removingGrant.kind)} grant from ${removingGrant.employer}`}
          title={`Remove this ${instrumentLabel(removingGrant.kind)} grant?`}
          /* WHAT GOES WITH IT, SAID BEFORE IT GOES. Today a grant is a leaf, and
             saying so is the point — a reader deleting a record in a finance app
             deserves to know whether a total elsewhere is about to move. When khipu-private#49
             gives a grant its Tranches and khipu-private#51 its Liquidations, this sentence is
             where they have to be named. */
          description={`${unitCount(removingGrant.units)} units granted by ${removingGrant.employer}. Nothing else goes with it, and no other figure in Khipu changes.`}
          busy={pending}
          submitLabel="Remove grant"
          onCancel={() => setRemovingGrant(null)}
          /* AWAITED BEFORE THE DIALOG CLOSES, which the first version had round
             the other way — it cleared the state first, so the dialog unmounted
             immediately and `busy={pending}` could never render. A destructive
             action that gives no sign it is running invites a second press. */
          onSubmit={async () => {
            await run(() => removeGrant(removingGrant.id));
            setRemovingGrant(null);
          }}
        >
          <p className="text-[13px] text-muted-foreground">
            A grant that came to nothing is still part of your history. From khipu-private#51 you will be
            able to mark one cancelled instead of removing it.
          </p>
        </Dialog>
      )}
    </>
  );
}
