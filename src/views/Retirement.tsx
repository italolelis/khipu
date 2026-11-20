"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { PensionDialog } from "@/components/goals/PensionDialog";
import { ProjectedPot } from "@/components/goals/ProjectedPot";
import { StateProvisionDialog } from "@/components/goals/StateProvisionDialog";
import { NoData } from "@/views/NoData";
import { callAction } from "@/lib/call-action";
import { removePension, removeStateProvision } from "@/app/goals/actions";
import { Money } from "@/components/ui/money";
import { useRefresh } from "@/lib/use-refresh";
import type { CurrencyOption } from "@/lib/money/currency";
import type { Provision, ProjectionAssumptions, ProvisionItem, ShortfallAssumptions, StateIncome, StateIncomeItem } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   Goals' second reading: the provision there is, and what each part is worth
   today (khipu-private#60).

   IT SAYS, IN THE HERO, THAT THIS IS ALREADY INSIDE NET WORTH. `netWorth` counts
   pensions under their own total, and a retirement reading that shows a figure
   beside a net worth that contains it reads as a contradiction to anybody who
   adds the two up — or, worse, as the pension having been left out of the
   projection the section will one day make. The equity section had to say the
   same about what it has already paid out, as cash.

   TWO KINDS, NAMED, AND DATED WHERE A DATE EXISTS. A Reported pension is the
   provider's word and carries the day they gave it, beside the figure; a Funded
   pension is an account read live and has no date because it has no statement.
   Reported ones are listed first, as they are the ones a reader can change here.

   THE POTS ABOVE ARE NOT A PROJECTION. A projected pot (khipu-private#65) is conditional and
   is never summed with anything; it is its own panel, `ProjectedPot`, below the
   list, and the hero stays what is held today.

   STATE PROVISION IS A SECTION OF ITS OWN, AND IS NEVER SUMMED WITH THE POTS
   (khipu-private#63). It is income arriving from a date, with no pot behind it, so it has no
   place in "Provision today" or in the net worth that figure sits inside. It is
   drawn apart — different heading, a rate with its period instead of a value
   with its date — so the reader can see how much of retirement rests on
   something they do not control. The yearly figure is a stat beside the pots'
   counts, and it says in its own note that it is income and not a balance.

   THE MARKER IS `data-reading`, on a wrapper that takes no part in layout
   (`contents`), so the browser suite can tell which reading mounted without
   matching on copy.
--------------------------------------------------------------------------- */

function Row({ item, currency, onEdit, onRemove }: {
  item: ProvisionItem;
  currency: string;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  return (
    <div
      data-record
      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl bg-surface-2 px-4 py-3.5"
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-[13.5px] font-medium">{item.name}</span>
        <span className="text-[11.5px] text-muted-foreground">
          {item.basis === "reported"
            ? <>reported{item.provider ? ` · ${item.provider}` : ""}</>
            : "funded · held as an account"}
        </span>
      </div>
      <div className="flex items-center gap-3">
        {item.value === null
          ? <span className="text-[12.5px] text-muted-foreground">— {item.withheld}</span>
          : <span className="flex flex-col items-end text-[13.5px] tabular-nums">
              {/* A FUNDED PENSION LEADS WITH WHAT IT IS WORTH, labelled, because the
                  projection grows that figure; the cost net worth counts sits beside
                  it. Unpriced, it says so and names the holdings, never an invented worth. */}
              <strong>
                {item.basis === "funded" && item.marketValue !== null
                  ? <Money n={item.marketValue} currency={currency} /> : <Money n={item.value} currency={currency} />}
              </strong>
              {/* THE DATE BESIDE THE FIGURE, and the absence of one said aloud. A row
                  that predates the column has none; showing nothing would let an
                  old statement pass for today's. */}
              {item.basis === "reported" && (
                <span className="text-[11.5px] text-muted-foreground">
                  {item.valueDate ? <>as of <Dt iso={item.valueDate} /></> : "no date given"}
                </span>
              )}
              {item.basis === "funded" && item.marketValue !== null && (
                <span className="text-[11.5px] text-muted-foreground">
                  at market · <Money n={item.value} currency={currency} /> at cost, as net worth counts it
                </span>
              )}
              {item.basis === "funded" && item.marketValue === null && (
                <span className="text-[11.5px] text-muted-foreground">
                  at cost, not priced{item.unpriced.length > 0 ? `: ${item.unpriced.join(", ")}` : ""}
                </span>
              )}
            </span>}
        {onEdit && (
          <Button size="icon-sm" variant="ghost" aria-label={`Edit ${item.name}`} onClick={onEdit}>
            <Pencil />
          </Button>
        )}
        {onRemove && (
          <Button size="icon-sm" variant="ghost" aria-label={`Remove ${item.name}`} onClick={onRemove}>
            <Trash2 />
          </Button>
        )}
      </div>
    </div>
  );
}

const NO_STATE: StateIncome = { items: [], perYear: 0, excluded: [] };

function StateRow({ item, onEdit, onRemove }: {
  item: StateIncomeItem; onEdit: () => void; onRemove: () => void;
}) {
  return (
    <div
      data-record
      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl bg-surface-2 px-4 py-3.5"
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-[13.5px] font-medium">{item.name}</span>
        <span className="text-[11.5px] text-muted-foreground">from <Dt iso={item.startsOn} /></span>
      </div>
      <div className="flex items-center gap-3">
        <span className="flex flex-col items-end text-[13.5px] tabular-nums">
          <strong><Money n={item.amount} currency={item.currency} /> per {item.period}</strong>
          {item.period === "month" && (
            <span className="text-[11.5px] text-muted-foreground">
              <Money n={item.perYear} currency={item.currency} /> a year
            </span>
          )}
        </span>
        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${item.name}`} onClick={onEdit}>
          <Pencil />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Remove ${item.name}`} onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}

export function Retirement({ provision, currency, currencies, stateIncome = NO_STATE, assumptions, today, shortfallAssumptions }: {
  provision: Provision; currency: string; stateIncome?: StateIncome;
  /** What the state provision dialog's currency picker offers. From `getCurrencyOptions`. */
  currencies: CurrencyOption[];
  assumptions?: ProjectionAssumptions; today?: string; shortfallAssumptions?: ShortfallAssumptions;
}) {
  const [editingState, setEditingState] = useState<StateIncomeItem | "new" | null>(null);
  const [removingState, setRemovingState] = useState<StateIncomeItem | null>(null);
  const [editing, setEditing] = useState<ProvisionItem | "new" | null>(null);
  const [removing, setRemoving] = useState<ProvisionItem | null>(null);
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const refresh = useRefresh();

  const done = (message: string) => { setFlash(message); refresh(); };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    const r = await callAction(() => removePension(removing.id));
    setPending(false);
    setRemoving(null);
    done(r.kind === "done" && r.value.ok ? r.value.message : "Could not remove that pension.");
  };

  const removeState = async () => {
    if (!removingState) return;
    setPending(true);
    const r = await callAction(() => removeStateProvision(removingState.id));
    setPending(false);
    setRemovingState(null);
    done(r.kind === "done" && r.value.ok ? r.value.message : "Could not remove that state provision.");
  };

  const stateDialog = editingState && (
    <StateProvisionDialog
      existing={editingState === "new" ? null : editingState} currency={currency} currencies={currencies}
      onClose={() => setEditingState(null)} onSaved={done}
    />
  );

  /* THE SECTION IS BUILT ONCE AND DRAWN IN BOTH BRANCHES: a reader who has only
     state provision is not "nothing recorded". */
  const stateSection = (
    <Section
      title="Income from the state"
      description="Paid to you from a date, with no pot behind it — so it is income, not a balance, and not in any total above."
      actions={
        <Button size="sm" variant="outline" onClick={() => setEditingState("new")}>
          <Plus /> Record state provision
        </Button>
      }
    >
      {stateIncome.items.length === 0
        ? <p className="text-[12.5px] text-muted-foreground">None recorded.</p>
        : <div className="flex flex-col gap-3">
            {stateIncome.items.map((i) => (
              <StateRow
                key={i.id} item={i}
                onEdit={() => setEditingState(i)} onRemove={() => setRemovingState(i)}
              />
            ))}
          </div>}
      {stateIncome.excluded.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 text-[12px] text-muted-foreground">
          {stateIncome.excluded.map((e) => <li key={e.id}><strong>{e.name}</strong> — {e.reason}</li>)}
        </ul>
      )}
      {removingState && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-border pt-3">
          <span className="text-[12.5px]">Remove {removingState.name}?</span>
          <Button size="sm" variant="destructive" onClick={removeState} disabled={pending}>
            {pending ? "Removing…" : "Remove"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRemovingState(null)}>Cancel</Button>
        </div>
      )}
    </Section>
  );

  const dialog = editing && (
    <PensionDialog
      existing={editing === "new" ? null : editing} currency={currency}
      onClose={() => setEditing(null)} onSaved={done}
    />
  );

  /* THE ASSUMPTIONS ARE NOT THE PENSIONS' (khipu-private#434, review). The retirement date and the other
     four are saved from this panel and nowhere else, so a reader with no pension recorded
     still needs it: without it the date was unreachable, and About you pointed at a field
     that is not there. With nothing to grow the panel refuses its own projection and says
     why (`projectPot`), which is the honest part of showing it. */
  const plan = assumptions && today && (
    <ProjectedPot
      provision={provision.items} defaults={assumptions} today={today} currency={currency}
      stateItems={stateIncome.items} shortfallDefaults={shortfallAssumptions}
    />
  );

  if (!provision.items.length && !stateIncome.items.length) {
    return (
      <div data-reading="retirement" className="contents">
        <NoData label="Retirement" unit="pensions">
          <p>
            Record a pension your provider reports a single value for — an insurance wrapper,
            or a scheme that sends a statement once a year. Its value is kept with the date
            they gave it, because nothing can refresh it.
          </p>
          <p>
            A pension held as an account, with its funds as holdings, is listed here by itself.
          </p>
          <p>
            Income the state will pay — with no pot behind it — is recorded separately, as income
            from a date, and never counted as a balance.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" onClick={() => setEditing("new")}><Plus /> Record a pension</Button>
            <Button size="sm" variant="outline" onClick={() => setEditingState("new")}>
              <Plus /> Record state provision
            </Button>
          </div>
          {dialog}
          {stateDialog}
        </NoData>
        {plan}
      </div>
    );
  }

  const known = provision.items.filter((i) => i.value !== null).length;
  const reported = provision.items.filter((i) => i.basis === "reported");
  const funded = provision.items.filter((i) => i.basis === "funded");

  return (
    <div data-reading="retirement" className="contents">
      <Page
        hero={
          <Hero
            label="Provision today"
            {...(known
              ? { value: <Money n={provision.total} currency={currency} />,
                  note: "already inside your net worth, under pensions — not extra to it" }
              : { withheld: provision.items.length === 0
                    ? "no pension is recorded, so there is no pot to total. State income is listed below, apart."
                    : "no pension here can be valued yet, so there is no total to state. "
                      + "It is already counted in net worth wherever it can be." })}
          >
            <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
              <Plus /> Record a pension
            </Button>
          </Hero>
        }
        notices={(provision.excluded.length > 0 || provision.conflicts.length > 0) && <>
          {provision.conflicts.length > 0 && (
            <Callout variant="warn" title="The same plan is recorded twice, so it may be counted twice">
              <ul className="flex flex-col gap-1.5">
                {provision.conflicts.map((c) => (
                  <li key={`${c.reported.id}|${c.funded.id}`}>
                    <strong>{c.reported.name}</strong> is a reported pension and{" "}
                    <strong>{c.funded.name}</strong> is a funded one. Both are in the total above,
                    as net worth counts them, so the plan may be counted twice, and no pot is
                    projected until one of them is removed.
                  </li>
                ))}
              </ul>
            </Callout>
          )}
          {provision.excluded.length > 0 && <Callout
            variant="warn"
            title={<>
              {provision.excluded.length === 1 ? "One pension is" : `${provision.excluded.length} pensions are`}{" "}
              not in this figure
            </>}
          >
            <ul className="flex flex-col gap-1.5">
              {provision.excluded.map((e) => (
                <li key={e.id}><strong>{e.name}</strong> — {e.reason}</li>
              ))}
            </ul>
          </Callout>}
        </>}
        stats={<>
          <Stat label="Reported" value={String(reported.length)} note="a provider's own figure" />
          <Stat label="Funded" value={String(funded.length)} note="held as an account" />
          {stateIncome.items.length > 0 && (stateIncome.perYear > 0
            ? <Stat
                label="From the state" value={<><Money n={stateIncome.perYear} currency={currency} /> a year</>}
                note="income arriving, not a balance"
              />
            : <Stat
                label="From the state"
                withheld="no state income recorded can be stated in your reporting currency: no exchange rate is available for it"
              />)}
        </>}
      >
        {flash && <Callout variant="info">{flash}</Callout>}
        {dialog}
        {stateDialog}

        <Section
          title="Provision"
          description="Each part at its value today. A reported value is the provider's, as of the date beside it."
        >
          <div className="flex flex-col gap-3">
            {reported.map((i) => (
              <Row
                key={i.id} item={i} currency={currency}
                onEdit={() => setEditing(i)} onRemove={() => setRemoving(i)}
              />
            ))}
            {funded.map((i) => <Row key={i.id} item={i} currency={currency} />)}
          </div>
          {removing && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-border pt-3">
              <span className="text-[12.5px]">Remove {removing.name}?</span>
              <Button size="sm" variant="destructive" onClick={remove} disabled={pending}>
                {pending ? "Removing…" : "Remove"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
            </div>
          )}
        </Section>

        {/* BELOW THE POTS, APART FROM THE FIGURES ABOVE: conditional, never summed (khipu-private#65). */}
        {plan}

        {stateSection}
      </Page>
    </div>
  );
}
