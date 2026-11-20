"use client";

import { useMemo, useState, useTransition } from "react";
import { DateInput } from "@/components/ui/date-input";
import { Dt } from "@/components/ui/date-text";
import { inputClass } from "@/components/ui/field";
import { Callout, Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { saveRetirementPlanAction } from "@/app/profile/actions";
import { useRefresh } from "@/lib/use-refresh";
import {
  DEFAULT_WITHDRAWAL_RATE, projectPot, shortfallAgainstTarget,
  type ProjectionAssumptions, type ProvisionItem, type ShortfallAssumptions, type StateIncomeItem,
} from "@/lib/goals";

/* ---------------------------------------------------------------------------
   The projected pot (khipu-private#65), drawn with the assumptions that made it.

   THE FIGURE IS NEVER RENDERED WITHOUT ITS ASSUMPTIONS because they are the
   inputs of this very panel: the reader sees a return, a funding and a date as
   three fields, and the pot is a function of what those fields hold. A number
   with the rate behind a link is a number nobody checked.

   SENSITIVITY IS SHOWN, NOT ASSERTED. `projectPot` is pure and takes items
   already in the reporting currency, so this component re-runs it on every
   keystroke in the browser — no round trip, and no FX table serialised. Beneath
   the figure sit the same pot at a return two points either side, because the
   honest answer to "what will it be worth" is a range whose width is the
   reader's to see.

   THE FIELDS START AT THE SAVED PLAN, AND "SAVE AS MY PLAN" IS HOW THEY BECOME IT
   (khipu-private#434, ADR-0033). These five assumptions are read by this page alone, so they
   are edited beside the projection they move and no longer in Settings, where a
   form away from the figure could only explain them in words. The button exists
   only while what was tried differs from what is saved, and Reset goes back to
   the saved plan; both compare against the props, so after a save and a refresh
   the card is quiet again with no state to clear by hand.

   THE SHORTFALL (khipu-private#66) SITS UNDER THE POT IT IS MADE FROM, and re-runs on the same
   keystrokes: the target income and the withdrawal rate are two more fields of
   this panel, started at the reader's preferences. It reuses the `result` above
   rather than projecting again, so the pot and the gap cannot disagree, and it
   is withheld, with the pot's own reason, whenever the pot is.

   IT IS NOT A BALANCE. The panel says in words that the pot is conditional and
   in no net-worth figure; the arithmetic is in `lib/goals/projection.ts`.
--------------------------------------------------------------------------- */

const SENSITIVITY_STEP = 2;

const numberOf = (raw: string): number => (raw.trim() === "" ? Number.NaN : Number(raw));

const NO_TARGET: ShortfallAssumptions = { targetMonthlyIncome: 0, withdrawalRate: DEFAULT_WITHDRAWAL_RATE };

type Draft = { target: string; withdrawal: string; date: string; rate: string; funding: string };

/** The saved plan as the card's fields hold it; start and Reset both read it, so they cannot disagree. */
const savedDraft = (d: ProjectionAssumptions, s: ShortfallAssumptions): Draft => ({
  target: String(s.targetMonthlyIncome || ""), withdrawal: String(s.withdrawalRate),
  date: d.retirementDate ?? "", rate: String(d.realReturn), funding: String(d.monthlyFunding),
});

export function ProjectedPot({
  provision, defaults, today, currency, stateItems = [], shortfallDefaults = NO_TARGET, tried,
}: {
  provision: ProvisionItem[];
  defaults: ProjectionAssumptions;
  today: string;
  currency: string;
  /** Every recorded state entitlement; the shortfall does the dating. */
  stateItems?: StateIncomeItem[];
  shortfallDefaults?: ShortfallAssumptions;
  /** Fields already typed into, over the saved plan. Server markup has no keystrokes; this is how a test draws the changed card. */
  tried?: Partial<Draft>;
}) {
  const saved = savedDraft(defaults, shortfallDefaults);
  const start = { ...saved, ...tried };
  const [target, setTarget] = useState(start.target);
  const [withdrawal, setWithdrawal] = useState(start.withdrawal);
  const [date, setDate] = useState(start.date);
  const [rate, setRate] = useState(start.rate);
  const [funding, setFunding] = useState(start.funding);
  const [saving, startSaving] = useTransition();
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const refresh = useRefresh();

  const assumptions: ProjectionAssumptions = {
    realReturn: numberOf(rate), monthlyFunding: numberOf(funding), retirementDate: date || null,
  };
  const run = useMemo(
    () => (a: ProjectionAssumptions) => projectPot({ provision, assumptions: a, today }),
    [provision, today],
  );
  const result = run(assumptions);
  const shortfall = shortfallAgainstTarget({
    projection: result, stateItems, currency,
    assumptions: { targetMonthlyIncome: numberOf(target), withdrawalRate: numberOf(withdrawal) },
  });
  /* COMPARED AS NUMBERS: "4.50" typed over a saved 4.5 is the same plan, and as strings it
     stayed "changed" after a successful save. The date is a string; a blank target is zero. */
  const sameNumber = (typed: string, savedRaw: string) => {
    const a = numberOf(typed), b = numberOf(savedRaw);
    return Number.isNaN(a) || Number.isNaN(b) ? typed === savedRaw : a === b;
  };
  const changed = date !== saved.date || !sameNumber(rate, saved.rate) || !sameNumber(funding, saved.funding)
    || !sameNumber(target.trim() === "" ? "0" : target, saved.target.trim() === "" ? "0" : saved.target)
    || !sameNumber(withdrawal, saved.withdrawal);
  /* A blank or half-typed field is NaN, and JSON turns NaN into null: saving it
     would write "nothing" over a plan. The target may be blank (zero says none). */
  const savable = Number.isFinite(numberOf(rate)) && Number.isFinite(numberOf(funding))
    && Number.isFinite(numberOf(withdrawal)) && (target.trim() === "" || Number.isFinite(numberOf(target)));
  const reset = () => {
    setDate(saved.date); setRate(saved.rate); setFunding(saved.funding);
    setTarget(saved.target); setWithdrawal(saved.withdrawal); setSaveMessage(null);
  };
  const save = () => startSaving(async () => {
    const r = await saveRetirementPlanAction({
      retirementDate: date, expectedRealReturn: numberOf(rate), retirementMonthlyFunding: numberOf(funding),
      targetRetirementIncome: target.trim() === "" ? 0 : numberOf(target), withdrawalRate: numberOf(withdrawal),
    });
    setSaveMessage(r.ok ? null : r.message);
    if (r.ok) refresh();
  });

  return (
    <Section
      title="Projected pot"
      description={provision.length > 0
        ? "What the pensions above may be worth at retirement, if the assumptions below hold. Conditional, and in no net-worth figure."
        /* SHORT, because the refusal under the fields already says why there is no pot,
           and this route sits under the 160-word budget (`tests/smoke.spec.ts`), which
           the longer sentence pushed to 175 on an empty install. */
        : "The retirement date and assumptions Khipu plans from."}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Retirement date</span>
          <DateInput value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            Return after inflation (% a year)
          </span>
          <input
            type="number" step={0.5} className={inputClass} value={rate}
            onChange={(e) => setRate(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            Paid in each month ({currency})
          </span>
          <input
            type="number" step={50} min={0} className={inputClass} value={funding}
            onChange={(e) => setFunding(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            Target income each month ({currency}, today&apos;s money)
          </span>
          <input
            type="number" step={100} min={0} className={inputClass} value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">
            Withdrawal rate (% of the pot a year)
          </span>
          <input
            type="number" step={0.5} min={0} className={inputClass} value={withdrawal}
            onChange={(e) => setWithdrawal(e.target.value)}
          />
        </label>
      </div>
      {changed && (
        <div className="mt-2 flex items-center gap-3 text-[11.5px]">
          <button
            type="button" disabled={!savable || saving}
            className="rounded-md border px-2.5 py-1 font-medium disabled:opacity-50"
            onClick={save}
          >
            Save as my plan
          </button>
          <button type="button" className="text-muted-foreground underline" onClick={reset}>
            Reset to my saved plan
          </button>
          {saveMessage && <span role="alert" className="text-muted-foreground">{saveMessage}</span>}
        </div>
      )}

      {result.kind === "refused"
        ? <p data-projection="refused" className="mt-4 text-[12.5px] text-muted-foreground">
            — Not projected: {result.why}.
          </p>
        : <div data-projection="projected" className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <strong className="text-[22px] tabular-nums"><Money n={result.pot} currency={currency} /></strong>
              <span className="text-[12px] text-muted-foreground">
                in today&apos;s money, at <Dt iso={result.assumptions.retirementDate} />: {result.assumptions.realReturn}% a year
                after inflation, <Money n={result.assumptions.monthlyFunding} currency={currency} /> paid in each month.
                {" "}<Money n={result.fromHoldings} currency={currency} /> is what is held, grown; <Money n={result.fromFunding} currency={currency} /> is what is paid in.
              </span>
            </div>
            <div className="flex flex-col gap-1.5" data-sensitivity>
              {[-SENSITIVITY_STEP, 0, SENSITIVITY_STEP].map((d) => {
                const r = run({ ...assumptions, realReturn: assumptions.realReturn + d });
                return (
                  <div key={d} className="flex items-baseline justify-between text-[12.5px]">
                    <span className="text-muted-foreground">
                      at {assumptions.realReturn + d}% a year
                    </span>
                    <span className="tabular-nums">
                      {r.kind === "projected" ? <Money n={r.pot} currency={currency} /> : "—"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>}
      {shortfall.kind === "withheld"
        ? <p data-shortfall="withheld" className="mt-4 text-[12.5px] text-muted-foreground">
            — No shortfall: {shortfall.why}.
          </p>
        : <div data-shortfall={shortfall.kind} className="mt-4 flex flex-col gap-1">
            <strong className="text-[18px] tabular-nums">
              <Money n={shortfall.perMonth} currency={currency} /> a month {shortfall.kind === "shortfall" ? "short of" : "above"} your target
            </strong>
            <span className="text-[12px] text-muted-foreground">
              {shortfall.kind === "shortfall" ? "A shortfall" : "A surplus"} in today&apos;s money, at{" "}
              <Dt iso={shortfall.retirementDate} />: a target of <Money n={shortfall.targetPerYear / 12} currency={currency} /> a
              month, against <Money n={shortfall.fromPot / 12} currency={currency} /> from the pot at a {shortfall.assumptions.withdrawalRate}%
              withdrawal rate and <Money n={shortfall.fromState / 12} currency={currency} /> from the state.
              The withdrawal rate is a rule of thumb, not a forecast; no tax or annuity pricing is modelled.
            </span>
            {shortfall.notStarted.length > 0 && (
              <span className="text-[12px] text-muted-foreground">
                Not counted, because it starts after this date: {shortfall.notStarted.map((i) => i.name).join(", ")}.
              </span>
            )}
            {shortfall.converted.length > 0 && (
              <span className="text-[12px] text-muted-foreground">
                Paid in another currency and converted to {currency} at the latest rate, so it may move:{" "}
                {shortfall.converted.map((i) => `${i.name} (${i.currency})`).join(", ")}.
              </span>
            )}
          </div>}
      <Callout variant="info">
        A real return is net of inflation, so every figure here is in what today&apos;s money buys.
        State provision is income, not a pot, and is not in this figure.
      </Callout>
    </Section>
  );
}
