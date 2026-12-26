"use client";
import { useMemo, useState } from "react";
import { DateInput } from "@/components/ui/date-input";
import { Section } from "@/components/ui/section";
import { aboutYouPatch, taxLine } from "@/lib/profile-cards";
import { today } from "@/lib/subscriptions/cadence";
import { effectiveHorizon, type Preferences } from "@/lib/preferences";
import type { TaxAnswers } from "@/lib/tax/types";
import { AboutYouTax } from "./AboutYouTax";
import { TakeHomePayRow, TakeHomePaySummary } from "./TakeHomePayRow";
import { Num, SaveRow, type CardProps } from "./profile-card";
import { fieldClass, useCardSave } from "./profile-card-save";

/* ---------------------------------------------------------------------------
   ABOUT YOU (khipu-private#436, ADR-0033): the facts about the reader that several pages read.

   READ-FIRST. Shut, the card is two lines of what is saved: residence and tax status
   ending in the marginal rate they produce, then dependants, take-home pay, risk
   tolerance, horizon and retirement date. Open, it edits exactly those members and saves exactly those
   (`aboutYouPatch`), so the tax answers and the rate override are no longer a form
   the Targets have to wait behind.

   THE SUMMARY READS THE SAVED PROFILE, NOT THE FIELDS BELOW IT. An unsaved edit must
   not change a line that claims to be what is stored.

   THE HORIZON: when a retirement date is saved the horizon is worked out from it
   (`effectiveHorizon`) and shown, not typed, and the card does not send it. It
   uses the SAVED date, never an input, so an edit cannot flip it before the reader
   has committed to a date.

   THE RETIREMENT DATE IS EDITED HERE since Goals and its Retirement reading left
   core (#173). It was saved from the projected-pot card there; it is a profile
   field, and Settings is where every profile field stays editable.
--------------------------------------------------------------------------- */


export function AboutYouCard({ profile, jurisdictions, fieldsByCode, defaultOpen = false, inferredTakeHome }: CardProps) {
  const { pending, msg, save } = useCardSave();
  const p = profile.preferences;
  const [residence, setResidence] = useState(profile.residence ?? "XX");
  const [answers, setAnswers] = useState<TaxAnswers>(profile.taxAnswers);
  const [manualRate, setManualRate] = useState(profile.marginalRateSource === "manual");
  const [marginalRate, setMarginalRate] = useState(profile.marginalRate != null ? String(profile.marginalRate) : "");
  const [taxNotes, setTaxNotes] = useState(profile.taxNotes ?? "");
  const [occupation, setOccupation] = useState(profile.occupation ?? "");
  const [dependants, setDependants] = useState(p.dependants);
  const [netMonthlyIncome, setNetMonthlyIncome] = useState(p.netMonthlyIncome);
  const [riskTolerance, setRiskTolerance] = useState<Preferences["riskTolerance"]>(p.riskTolerance);
  const [horizonYears, setHorizonYears] = useState(p.horizonYears);
  const [retirementDate, setRetirementDate] = useState(p.retirementDate ?? "");
  const fields = useMemo(() => fieldsByCode[residence] ?? [], [fieldsByCode, residence]);

  const horizon = effectiveHorizon(
    { horizonYears: p.horizonYears, retirementDate: p.retirementDate }, today());
  const derived = horizon.basis === "retirement-date";

  const summary = (
    <>
      <span className="block">
        {taxLine(profile, jurisdictions, fieldsByCode)}
      </span>
      <span className="block text-[12.5px] text-muted-foreground">
        {profile.occupation ? <>{profile.occupation}{" · "}</> : null}
        {p.dependants} {p.dependants === 1 ? "dependant" : "dependants"}
        {" · "}<TakeHomePaySummary value={p.netMonthlyIncome} currency={profile.currency} inferred={inferredTakeHome} />
        {" · "}{p.riskTolerance} risk
        {" · "}{horizon.years}-year horizon{derived ? " (to your retirement date)" : ""}
      </span>
    </>
  );

  return (
    <Section
      title="About you" collapsible defaultOpen={defaultOpen} summary={summary}
      description="Facts about you that the analysis and the budgets read."
    >
      <AboutYouTax
        residence={residence} onResidence={setResidence}
        jurisdictions={jurisdictions} fields={fields}
        answers={answers} onAnswer={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))}
        /* THE SAVED ESTIMATE, AND ONLY FOR THE SAVED RESIDENCE: a country picked here and
           not yet saved has no estimate, and showing the old country's rate under it
           would be a figure for the wrong place. */
        estimate={residence === (profile.residence ?? "XX") ? profile.estimate : null}
        manualRate={manualRate} onManualRate={setManualRate}
        marginalRate={marginalRate} onMarginalRate={setMarginalRate}
        taxNotes={taxNotes} onTaxNotes={setTaxNotes}
        occupation={occupation} onOccupation={setOccupation}
      />

      <div className="grid gap-3.5 sm:grid-cols-2">
        <Num label="People who depend on your income" step={1} value={dependants}
          onChange={(v) => setDependants(Math.max(0, Math.round(v)))}
          help="A whole number." />
        <TakeHomePayRow value={netMonthlyIncome} currency={profile.currency} onChange={setNetMonthlyIncome}
          inferred={inferredTakeHome} />
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Risk tolerance</span>
          <select
            className={fieldClass} value={riskTolerance}
            onChange={(e) => setRiskTolerance(e.target.value as Preferences["riskTolerance"])}
          >
            <option value="conservative">Conservative: protect capital first</option>
            <option value="moderate">Moderate: balance growth and stability</option>
            <option value="aggressive">Aggressive: growth, accepting big swings</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Investment horizon (years)</span>
          <input
            type="number" step={1} className={fieldClass} disabled={derived}
            value={derived ? horizon.years : horizonYears}
            onChange={(e) => setHorizonYears(Number(e.target.value))}
          />
          <span className="text-[11px] text-muted-foreground">
            {derived ? "To your retirement date. Clear the date to type a horizon." : "As typed."}
          </span>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">Retirement date</span>
          <DateInput
            className={fieldClass} value={retirementDate}
            onChange={(e) => setRetirementDate(e.target.value)}
          />
          <span className="text-[11px] text-muted-foreground">
            Optional. When one is saved, your horizon runs to it.
          </span>
        </label>
      </div>

      <SaveRow pending={pending} msg={msg} onSave={() => save(aboutYouPatch({
        residence, answers, manualRate, marginalRate, taxNotes, occupation, dependants, netMonthlyIncome,
        riskTolerance, horizonYears, horizonDerived: derived, retirementDate,
      }))} />
    </Section>
  );
}
