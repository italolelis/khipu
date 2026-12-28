"use client";

import { Fragment, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Callout, Empty, ExpandableRow, Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { DAY_COUNT_ASSUMED, METHOD_LABEL } from "@/lib/property/labels";
import type { LoanView } from "@/lib/property";
import type { CurrencyOption } from "@/lib/money/currency";
import { LoanDialog } from "@/components/property/LoanDialog";
import { LoanSchedule } from "@/components/property/LoanSchedule";
import { Dt } from "@/components/ui/date-text";
import {
  markLoanClosed, removeLoan, removeLoanEvent, saveLoanEvent,
} from "@/app/property/loan-actions";

/** The parts that are there, in order, with a middle dot between. A string join cannot hold a <Money>. */
function joinNodes(parts: ReadonlyArray<ReactNode>): ReactNode {
  return parts.filter(Boolean).map((part, i) => <Fragment key={i}>{i > 0 && " · "}{part}</Fragment>);
}

/* ---------------------------------------------------------------------------
   Every loan against one property.

   ITS OWN COMPONENT because the property page was doing four unrelated jobs in
   570 lines — the purchase, its costs, its loans and its valuations — and a file
   edited for four reasons is a file that changes for whichever reason you did not
   read. The costs and valuations sections stay on the page; this one had grown a
   dialog, a schedule, three mutations and an inline form.

   THE ROW IS `ExpandableRow`, not a hand-rolled card. The first version wrote its
   own and had already drifted from the primitive's padding by a step.

   EVENTS ARE LISTED AND REMOVABLE. They were recordable and invisible, which
   makes a mistyped overpayment permanent — and an overpayment moves every figure
   the loan reports, so a wrong one is not cosmetic.

   AN UNDRAWN FACILITY SAYS SO, in a badge and in a sentence. It reports a
   balance of zero, which is correct and is indistinguishable on sight from a
   loan that has been repaid or from a figure that failed to load — and the
   reader has to be able to tell a gap in the finances from a gap in the data.
   The engine no longer invents a drawdown where none is recorded (it reported a
   whole signed-but-uncalled principal as debt), so this is the state that
   replaced it and it must be legible.
--------------------------------------------------------------------------- */

export function PropertyLoans({ propertyId, currency, currencies, loans, onFlash }: {
  propertyId: number;
  currency: string;
  /** What the loan dialog's currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  loans: LoanView[];
  onFlash: (message: string) => void;
}) {
  const [editing, setEditing] = useState<LoanView | null | undefined>(undefined);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [adding, setAdding] = useState<number | null>(null);
  const [pending, setPending] = useState(false);

  const toggle = (id: number) => setOpen((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(true);
    const r = await fn();
    setPending(false);
    onFlash(r.message);
  };

  return (
    <>
      <Section
        title="Loans"
        description="One row per lender, because two fixed-rate periods do not expire together. The balance is worked out from the terms, never stored."
        actions={
          <Button variant="outline" size="sm" onClick={() => setEditing(null)}>
            <Plus className="size-3.5" />
            Add loan
          </Button>
        }
      >
        {loans.length === 0 ? (
          <Empty>No loan recorded against this property.</Empty>
        ) : (
          <div className="flex flex-col gap-2">
            {loans.map((l) => (
              <ExpandableRow
                key={l.id}
                testId={`loan-${l.id}`}
                open={open.has(l.id)}
                onToggle={() => toggle(l.id)}
                title={l.name}
                badges={
                  <>
                    <Badge variant="outline">{METHOD_LABEL[l.method] ?? l.method}</Badge>
                    {l.drawn === 0 && <Badge variant="secondary">not yet drawn</Badge>}
                    {l.fixedUntil && (
                      <span className="text-[11px] text-muted-foreground">
                        fixed to <Dt iso={l.fixedUntil} />
                      </span>
                    )}
                  </>
                }
                summary={joinNodes([
                  l.lender,
                  `${l.annualRate}% a year`,
                  <>facility <Money n={l.facility} currency={l.currency} /></>,
                  /* NAMED ONLY WHEN IT DIFFERS, AND ONLY WHEN SOMETHING HAS
                     ARRIVED. An undrawn facility is not owed, and on a staged
                     build the gap is the whole story — but "drawn €0" beside a
                     badge that already says "not yet drawn" is the same fact
                     twice. */
                  l.drawn > 0 && l.drawn !== l.facility
                    ? <>drawn <Money n={l.drawn} currency={l.currency} /></> : null,
                  l.nextPayment
                    ? <>next <Money n={l.nextPayment.amount} currency={l.currency} /> on {l.nextPayment.date}</>
                    : null,
                  // The forecast rests on a convention nobody declared; the schedule says more.
                  l.nextPayment && !l.dayCount ? DAY_COUNT_ASSUMED : null,
                ])}
                trailing={
                  <span className="flex flex-col items-end">
                    <span className="tnum text-[12.5px] font-medium">
                      <Money n={l.outstanding} currency={l.currency} />
                    </span>
                    <span className="text-[10.5px] text-muted-foreground">owed</span>
                  </span>
                }
              >
                <div className="flex flex-col gap-3">
                  {l.drawn === 0 && <Undrawn loan={l} />}
                  {/* KEYED ON THE WHOLE LOAN, events included, so a saved edit works the
                      schedule out again. See `LoanSchedule`. */}
                  <LoanSchedule key={JSON.stringify(l)} loanId={l.id} currency={l.currency} />

                  {l.events.length > 0 && (
                    <ul className="flex flex-col gap-1 text-[12px]">
                      {l.events.map((e) => (
                        <li key={e.id} className="flex items-baseline justify-between gap-2">
                          <span className="text-muted-foreground">
                            {e.kind} · <Dt iso={e.date} />
                          </span>
                          <span className="flex items-baseline gap-2">
                            <span className="tnum"><Money n={e.amount} currency={l.currency} /></span>
                            <button
                              type="button"
                              aria-label={`Remove ${e.kind} of ${e.date}`}
                              disabled={pending}
                              onClick={() => void run(() => removeLoanEvent(e.id))}
                              className="text-muted-foreground hover:text-destructive disabled:opacity-55"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {adding === l.id ? (
                    <EventForm
                      loan={l}
                      pending={pending}
                      onCancel={() => setAdding(null)}
                      onSave={async (input) => {
                        await run(() => saveLoanEvent({ loanId: l.id, ...input }));
                        setAdding(null);
                      }}
                    />
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="ghost" size="xs" disabled={pending}
                              onClick={() => setAdding(l.id)}>
                        Record a disbursement or overpayment
                      </Button>
                      <Button variant="ghost" size="xs" disabled={pending}
                              onClick={() => void run(() => markLoanClosed(l.id))}>
                        Mark repaid
                      </Button>
                      <Button variant="ghost" size="xs" disabled={pending}
                              onClick={() => setEditing(l)}>
                        Edit terms
                      </Button>
                      <Button variant="ghost" size="xs" disabled={pending}
                              onClick={() => void run(() => removeLoan(l.id))}>
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
              </ExpandableRow>
            ))}
          </div>
        )}
      </Section>

      {editing !== undefined && (
        <LoanDialog
          propertyId={propertyId}
          currency={currency}
          currencies={currencies}
          existing={editing}
          onClose={() => setEditing(undefined)}
          onSaved={onFlash}
        />
      )}
    </>
  );
}

/**
 * A facility that has been agreed and not yet handed over.
 *
 * SAID IN WORDS, because the figure alone cannot say it. A zero balance is the
 * right answer here and it looks exactly like a repaid loan, and the one thing
 * the reader must be able to do is tell "nothing has been drawn" from "nothing
 * was recorded". Both are possible and only one of them is a finance fact, so
 * the sentence names both and says what to do about the second.
 *
 * AND IT CARRIES THE ONE FIGURE THE WAITING DOES COST. The schedule underneath
 * withholds itself in the third case below, because an instalment cannot be
 * quoted before the drawdown — but Bereitstellungszinsen are charged monthly on
 * the undrawn facility and are a real, deductible cost that most models never
 * show at all. The next charge and its date is defensible; the whole-life total this
 * replaced was not.
 *
 * THREE REASONS NOTHING IS DRAWN, AND THEY ARE NOT THE SAME SENTENCE. A tranche
 * dated ahead, a loan whose first payment has not come round yet, and a facility
 * with nothing recorded against it at all. Only the last is in no forecast — the
 * other two have a plan and it starts on a date this says out loud, which the
 * one-sentence version got wrong by telling all three they were invisible.
 */
function Undrawn({ loan }: { loan: LoanView }) {
  const recorded = loan.events
    .filter((e) => e.kind === "disbursement").map((e) => e.date).sort()[0];
  /* THE VIEW SAYS WHAT THE ENGINE ASSUMED; this does not work it out again. The
     first version re-derived it here — "no tranche recorded and no commitment
     rate" — which put `drawdowns`' rule in a second file, and a rule in two
     files is the shape that produced the bug this whole change is about. */
  const assumed = loan.assumedDrawnOn;

  return (
    /* AMBER ONLY WHERE THERE IS SOMETHING TO DO, which is the case with nothing
       recorded at all: it may be a facility genuinely undrawn or a disbursement
       nobody entered, and the reader is the only one who can say which. A dated
       tranche and a loan that has not started yet are neither wrong nor waiting
       on anybody, so they are stated rather than flagged. */
    <Callout
      variant={recorded || assumed ? "info" : "warn"}
      title="Nothing has been drawn, so nothing is owed"
    >
      {recorded ? (
        <p>
          The first tranche is recorded for <Dt iso={recorded} />, and until it arrives the{" "}
          <Money n={loan.facility} currency={loan.currency} /> agreed is not money the borrower has. The schedule
          below starts from that date.
        </p>
      ) : assumed ? (
        <p>
          The <Money n={loan.facility} currency={loan.currency} /> agreed is treated as handed over on{" "}
          <Dt iso={assumed} />, the first payment date, because no staged drawdown is recorded
          against it. Nothing is owed before then, and the schedule below runs from that date. If
          the money in fact arrives in tranches, record each one — interest is charged on what has
          been drawn and not on the facility.
        </p>
      ) : (
        <>
          <p>
            No disbursement is recorded against this loan, so the{" "}
            <Money n={loan.facility} currency={loan.currency} /> agreed is in no balance and no forecast. If a
            tranche has in fact been paid out, record it below — the balance is worked out from
            what is recorded and nothing else.
          </p>
          {loan.commitmentRate && loan.nextPayment ? (
            <p>
              Waiting is not free: the next commitment charge on the undrawn facility is{" "}
              <Money n={loan.nextPayment.amount} currency={loan.currency} />, due{" "}
              <Dt iso={loan.nextPayment.date} />, at {loan.commitmentRate}% a year on what has not
              been handed over. Later charges can differ with the days in each period. They are the
              only payments this loan has until a tranche arrives.
            </p>
          ) : null}
        </>
      )}
    </Callout>
  );
}

/**
 * A disbursement or an overpayment.
 *
 * A REAL FORM RATHER THAN `window.prompt`, which the first version used. Two
 * fields did not seem to earn a dialog — but a prompt takes a free-text date
 * where every other date in this app is a `type="date"` input, so it accepted
 * "june" and handed it to the model to refuse. Inline is the right size: no
 * overlay, and the same controls as everywhere else.
 */
function EventForm({ loan, pending, onCancel, onSave }: {
  loan: LoanView;
  pending: boolean;
  onCancel: () => void;
  onSave: (input: { kind: "disbursement" | "overpayment"; date: string; amount: number }) => void;
}) {
  const [kind, setKind] = useState<"disbursement" | "overpayment">("overpayment");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="What happened">
          <select
            className={inputClass} value={kind} disabled={pending}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="overpayment">Overpayment — money off the balance</option>
            <option value="disbursement">Disbursement — a tranche arriving</option>
          </select>
        </Field>
        <Field label="Date">
          <DateInput value={date} disabled={pending}
                 onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label={`Amount (${loan.currency})`}>
          <NumberInput value={amount} disabled={pending}
            onValueChange={(v) => setAmount(v)}
          />
        </Field>
      </div>
      <div className="flex gap-2">
        <Button
          size="xs"
          disabled={pending || !date || amount.trim() === ""}
          onClick={() => onSave({ kind, date, amount: Number(amount) })}
        >
          {pending ? "Saving…" : "Record it"}
        </Button>
        <Button variant="ghost" size="xs" disabled={pending} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
